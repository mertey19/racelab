package main

import (
	"context"
	"errors"
	"github.com/redis/go-redis/v9"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	if len(os.Args) > 1 && os.Args[1] == "probe" {
		client := http.Client{Timeout: 2 * time.Second}
		resp, err := client.Get("http://127.0.0.1:8080/" + os.Args[2])
		if err != nil || resp.StatusCode != 200 {
			os.Exit(1)
		}
		resp.Body.Close()
		return
	}
	if err := serve(); err != nil {
		report(err)
		os.Exit(1)
	}
}
func serve() error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	role := os.Getenv("ROLE")
	if role == "" {
		role = "local"
	}
	tracerProvider, err := provider(ctx, role)
	if err != nil {
		return err
	}
	defer func() { report(tracerProvider.Shutdown(context.Background())) }()
	db, err := database(ctx, os.Getenv("DATABASE_URL"))
	if err != nil {
		return err
	}
	defer db.Close()
	var version string
	if err = db.QueryRow(ctx, "show server_version").Scan(&version); err != nil {
		return err
	}
	var cache *redis.Client
	if addr := os.Getenv("REDIS_ADDR"); addr != "" {
		cache = redis.NewClient(&redis.Options{Addr: addr, DialTimeout: 300 * time.Millisecond, ReadTimeout: 300 * time.Millisecond, MaxRetries: -1})
		defer cache.Close()
	}
	keep, limitErr := historyLimit(os.Getenv("RACELAB_HISTORY_LIMIT"))
	if limitErr != nil {
		return limitErr
	}
	var wg sync.WaitGroup
	if role == "local" || role == "gateway" {
		owner, err := claimController(ctx, db)
		if err != nil {
			return err
		}
		defer owner.Close(context.Background())
		if err := recoverRuns(ctx, db); err != nil {
			return err
		}
		wg.Go(func() { guardController(ctx, owner, stop) })
	}
	defer wg.Wait()
	defer stop()
	monitor := &processMonitor{}
	wg.Go(func() { monitor.run(ctx, role == "local") })
	brokerURL := os.Getenv("AMQP_URL")
	if (role == "worker" || role == "local") && brokerURL != "" {
		maxWorkers, err := workerLimit(os.Getenv("RACELAB_MAX_CONSUMERS"))
		if err != nil {
			return err
		}
		pool := &consumerPool{limit: maxWorkers, monitor: monitor}
		wg.Go(func() { broker(ctx, brokerURL, db, publish) })
		wg.Go(func() { pool.run(ctx, brokerURL, db) })
	}
	if role == "worker" {
		if brokerURL == "" {
			return errors.New("missing AMQP_URL")
		}
		<-ctx.Done()
		return nil
	}
	var servers []*http.Server
	serverErrors := make(chan error, 4)
	listen := func(addr string, handler http.Handler) {
		srv := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 35 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second}
		servers = append(servers, srv)
		wg.Go(func() {
			slog.Info("listening", "role", role, "address", addr)
			if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
				serverErrors <- err
			}
		})
	}
	startApp := func(name, bind string) {
		appServer := application{db, cache, name}
		mux := http.NewServeMux()
		mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
			if err := db.Ping(r.Context()); err != nil {
				fail(w, 503, err)
				return
			}
			if r.URL.Query().Get("resources") == "1" {
				respond(w, 200, monitor.latest.Load())
				return
			}
			respond(w, 200, name)
		})
		mux.HandleFunc("POST /handle", appServer.serve)
		listen(bind, headers(mux))
	}
	var gw *gateway
	loopback := os.Getenv("LOCAL_CLUSTER") == "1"
	if role == "local" || role == "gateway" {
		bind := ":8080"
		webURL := "http://web:3000"
		appURLs := []string{"http://app1:8080", "http://app2:8080", "http://app3:8080"}
		if role == "local" || loopback {
			bind = "127.0.0.1:8080"
			webURL = "http://127.0.0.1:3000"
			for i := range 3 {
				addr := "127.0.0.1:" + strconv.Itoa(8181+i)
				appURLs[i] = "http://" + addr
				if role == "local" {
					startApp("app-0"+strconv.Itoa(i+1), addr)
				}
			}
		}
		gw = &gateway{ctx: ctx, db: db, cache: cache, queue: brokerURL != "", version: version, urls: appURLs, client: &http.Client{Transport: &http.Transport{MaxIdleConns: 512, MaxIdleConnsPerHost: 256, MaxConnsPerHost: 256}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
		gw.monitor = monitor
		gw.keep = keep
		gw.prune()
		wg.Go(gw.check)
		wg.Go(func() {
			for ctx.Err() == nil {
				if err := gw.settlePending(ctx); err != nil && ctx.Err() == nil {
					report(err)
				}
				if wait(ctx, 2*time.Second) != nil {
					return
				}
			}
		})
		target, _ := url.Parse(webURL)
		proxy := httputil.NewSingleHostReverseProxy(target)
		router := gw.routes()
		listen(bind, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/api/") || strings.HasPrefix(r.URL.Path, "/ws/") || r.URL.Path == "/metrics" {
				router.ServeHTTP(w, r)
				return
			}
			proxy.ServeHTTP(w, r)
		}))
	} else if strings.HasPrefix(role, "app") {
		addr := ":8080"
		if loopback {
			index, err := strconv.Atoi(strings.TrimPrefix(role, "app-"))
			if err != nil || index < 1 || index > 3 {
				return errors.New("invalid local app role")
			}
			addr = "127.0.0.1:" + strconv.Itoa(8180+index)
		}
		startApp(role, addr)
	} else {
		return errors.New("invalid ROLE")
	}
	select {
	case <-ctx.Done():
	case err = <-serverErrors:
		stop()
	}
	closeCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, server := range servers {
		report(server.Shutdown(closeCtx))
	}
	if gw != nil {
		gw.wg.Wait()
		gw.client.CloseIdleConnections()
	}
	return err
}
