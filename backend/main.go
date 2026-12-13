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
		c := http.Client{Timeout: 2 * time.Second}
		r, e := c.Get("http://127.0.0.1:8080/" + os.Args[2])
		if e != nil || r.StatusCode != 200 {
			os.Exit(1)
		}
		r.Body.Close()
		return
	}
	if e := serve(); e != nil {
		report(e)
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
	tp, e := provider(ctx, role)
	if e != nil {
		return e
	}
	defer func() { report(tp.Shutdown(context.Background())) }()
	p, e := database(ctx, os.Getenv("DATABASE_URL"))
	if e != nil {
		return e
	}
	defer p.Close()
	var version string
	if e = p.QueryRow(ctx, "show server_version").Scan(&version); e != nil {
		return e
	}
	var cache *redis.Client
	if addr := os.Getenv("REDIS_ADDR"); addr != "" {
		cache = redis.NewClient(&redis.Options{Addr: addr, DialTimeout: 300 * time.Millisecond, ReadTimeout: 300 * time.Millisecond, MaxRetries: -1})
		defer cache.Close()
	}
	keep, err := historyLimit(os.Getenv("RACELAB_HISTORY_LIMIT"))
	if err != nil {
		return err
	}
	var wg sync.WaitGroup
	if role == "local" || role == "gateway" {
		owner, err := claimController(ctx, p)
		if err != nil {
			return err
		}
		defer owner.Close(context.Background())
		if err := recoverRuns(ctx, p); err != nil {
			return err
		}
		wg.Go(func() { guardController(ctx, owner, stop) })
	}
	defer wg.Wait()
	defer stop()
	monitor := &processMonitor{}
	wg.Go(func() { monitor.run(ctx, role == "local") })
	mq := os.Getenv("AMQP_URL")
	if (role == "worker" || role == "local") && mq != "" {
		maxWorkers, err := workerLimit(os.Getenv("RACELAB_MAX_CONSUMERS"))
		if err != nil {
			return err
		}
		pool := &consumerPool{limit: maxWorkers, monitor: monitor}
		wg.Go(func() { broker(ctx, mq, p, publish) })
		wg.Go(func() { pool.run(ctx, mq, p) })
	}
	if role == "worker" {
		if mq == "" {
			return errors.New("missing AMQP_URL")
		}
		<-ctx.Done()
		return nil
	}
	var servers []*http.Server
	errs := make(chan error, 4)
	listen := func(addr string, h http.Handler) {
		srv := &http.Server{Addr: addr, Handler: h, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 35 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second}
		servers = append(servers, srv)
		wg.Go(func() {
			slog.Info("listening", "role", role, "address", addr)
			if e := srv.ListenAndServe(); e != nil && !errors.Is(e, http.ErrServerClosed) {
				errs <- e
			}
		})
	}
	app := func(name, bind string) {
		a := application{p, cache, name}
		mux := http.NewServeMux()
		mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
			if err := p.Ping(r.Context()); err != nil {
				fail(w, 503, err)
				return
			}
			if r.URL.Query().Get("resources") == "1" {
				respond(w, 200, monitor.latest.Load())
				return
			}
			respond(w, 200, name)
		})
		mux.HandleFunc("POST /handle", a.serve)
		listen(bind, headers(mux))
	}
	var g *gateway
	loopback := os.Getenv("LOCAL_CLUSTER") == "1"
	if role == "local" || role == "gateway" {
		bind := ":8080"
		web := "http://web:3000"
		urls := []string{"http://app1:8080", "http://app2:8080", "http://app3:8080"}
		if role == "local" || loopback {
			bind = "127.0.0.1:8080"
			web = "http://127.0.0.1:3000"
			for i := range 3 {
				addr := "127.0.0.1:" + strconv.Itoa(8181+i)
				urls[i] = "http://" + addr
				if role == "local" {
					app("app-0"+strconv.Itoa(i+1), addr)
				}
			}
		}
		g = &gateway{ctx: ctx, db: p, cache: cache, queue: mq != "", version: version, urls: urls, client: &http.Client{Transport: &http.Transport{MaxIdleConns: 512, MaxIdleConnsPerHost: 256, MaxConnsPerHost: 256}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
		g.monitor = monitor
		g.keep = keep
		g.prune()
		wg.Go(g.check)
		wg.Go(func() {
			for ctx.Err() == nil {
				if err := g.settlePending(ctx); err != nil && ctx.Err() == nil {
					report(err)
				}
				if wait(ctx, 2*time.Second) != nil {
					return
				}
			}
		})
		target, _ := url.Parse(web)
		proxy := httputil.NewSingleHostReverseProxy(target)
		router := g.routes()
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
		app(role, addr)
	} else {
		return errors.New("invalid ROLE")
	}
	select {
	case <-ctx.Done():
	case e = <-errs:
		stop()
	}
	closeCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for _, s := range servers {
		report(s.Shutdown(closeCtx))
	}
	if g != nil {
		g.wg.Wait()
		g.client.CloseIdleConnections()
	}
	return e
}
