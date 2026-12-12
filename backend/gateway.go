package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"sync"
	"time"
)

type gateway struct {
	sync.RWMutex
	ctx         context.Context
	db          *pgxpool.Pool
	cache       *redis.Client
	client      *http.Client
	urls        []string
	loopback    string
	probes      [3]probe
	workers     *WorkerStats
	active      *run
	busy, queue bool
	keep        int
	version     string
	wg          sync.WaitGroup
}
type input struct {
	ID, Key string
	Read    bool
}

func (g *gateway) current() *run { g.RLock(); defer g.RUnlock(); return g.active }
func (g *gateway) health() (up [3]bool) {
	g.RLock()
	defer g.RUnlock()
	for i, v := range g.probes {
		up[i] = v.up
	}
	return
}
func (g *gateway) check() {
	for g.ctx.Err() == nil {
		var wg sync.WaitGroup
		for i, u := range g.urls {
			wg.Go(func() {
				ctx, cancel := context.WithTimeout(g.ctx, 700*time.Millisecond)
				defer cancel()
				req, e := http.NewRequestWithContext(ctx, "GET", u+"/health", nil)
				ok := false
				if e == nil {
					resp, err := g.client.Do(req)
					if err == nil {
						resp.Body.Close()
						ok = resp.StatusCode == 200
					}
				}
				g.Lock()
				g.probes[i].update(ok)
				g.Unlock()
			})
		}
		wg.Wait()
		if g.queue {
			ctx, cancel := context.WithTimeout(g.ctx, 500*time.Millisecond)
			workers, err := workerSnapshot(ctx, g.db)
			cancel()
			if err != nil && g.ctx.Err() == nil {
				report(err)
			}
			g.Lock()
			g.workers = workers
			g.Unlock()
		}
		if x := g.current(); x != nil {
			g.RLock()
			workers := g.workers
			g.RUnlock()
			x.Lock()
			live := x.State == "running" || x.State == "draining"
			if live {
				x.Workers = workers
			}
			x.Unlock()
			if live {
				x.health(g.health())
			}
		}
		if wait(g.ctx, time.Second) != nil {
			return
		}
	}
}
func (g *gateway) snapshot() Frame {
	if x := g.current(); x != nil {
		return x.frame()
	}
	x := newRun("", defaults(), g.version)
	g.RLock()
	x.Workers = g.workers
	g.RUnlock()
	x.State = "idle"
	x.Remaining = 0
	x.health(g.health())
	x.Events = nil
	return x.frame()
}
func (g *gateway) prepare(ctx context.Context, c Config) (string, error) {
	if err := c.validate(); err != nil {
		return "", err
	}
	if c.Method == "queue" && !g.queue {
		return "", errors.New("RabbitMQ integration disabled")
	}
	if c.Cache && g.cache == nil {
		return "", errors.New("Redis integration disabled")
	}
	id := uuid.NewString()
	return id, create(ctx, g.db, id, c, c.Stock)
}
func (g *gateway) launch(ids []string, configs []Config) error {
	g.Lock()
	defer g.Unlock()
	if g.busy {
		return errors.New("stop the active workload first")
	}
	ctx, cancel := context.WithCancel(g.ctx)
	first := newRun(ids[0], configs[0], g.version)
	first.cancel = cancel
	first.Workers = g.workers
	// The external driver may send its full first wave before the controller goroutine runs.
	var ready [3]bool
	for i, h := range g.probes {
		ready[i] = h.up
	}
	first.health(ready)
	g.active = first
	g.busy = true
	g.wg.Go(func() {
		defer cancel()
		defer func() { g.Lock(); g.busy = false; g.Unlock() }()
		defer g.prune()
		for i, id := range ids {
			if ctx.Err() != nil {
				return
			}
			x := first
			if i > 0 {
				x = newRun(id, configs[i], g.version)
				x.cancel = cancel
				x.health(g.health())
				g.Lock()
				x.Workers = g.workers
				g.active = x
				g.Unlock()
			}
			tag, err := g.db.Exec(ctx, "update experiments set state='running' where id=$1 and state='ready'", id)
			if err != nil || tag.RowsAffected() != 1 {
				x.Lock()
				x.State = "failed"
				x.Error = "could not claim experiment"
				x.Unlock()
				report(err)
				return
			}
			g.execute(ctx, x)
		}
	})
	return nil
}

func (g *gateway) batch(w http.ResponseWriter, r *http.Request) {
	var list []Config
	if e := decode(w, r, &list); e != nil || len(list) < 1 || len(list) > 2 {
		fail(w, 400, errors.New("supply one or two configurations"))
		return
	}
	g.RLock()
	busy := g.busy
	g.RUnlock()
	if busy {
		fail(w, 409, errors.New("another batch is running"))
		return
	}
	for _, c := range list {
		if e := c.validate(); e != nil {
			fail(w, 400, e)
			return
		}
	}
	group := uuid.NewString()
	var ids []string
	var configs []Config
	for i := -1; i < list[0].Repeat; i++ {
		for _, c := range list {
			c.Group = group
			if e := c.validate(); e != nil {
				fail(w, 400, e)
				return
			}
			if i < 0 {
				if c.Warmup == 0 || c.Barrier {
					continue
				}
				warm := c
				warm.Seconds = c.Warmup
				warm.Variant = "warmup"
				warm.Total = 100000
				id, e := g.prepare(r.Context(), warm)
				if e != nil {
					fail(w, 400, e)
					return
				}
				ids = append(ids, id)
				configs = append(configs, warm)
				continue
			}
			id, e := g.prepare(r.Context(), c)
			if e != nil {
				fail(w, 400, e)
				return
			}
			ids = append(ids, id)
			configs = append(configs, c)
		}
	}
	if len(ids) == 0 {
		fail(w, 400, errors.New("empty batch"))
		return
	}
	if err := g.launch(ids, configs); err != nil {
		fail(w, 409, err)
		return
	}
	respond(w, 202, map[string]any{"Group": group, "IDs": ids})
}
func (g *gateway) action(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	action := chi.URLParam(r, "action")
	var c Config
	var state string
	if e := g.db.QueryRow(r.Context(), "select config,state from experiments where id=$1", id).Scan(&c, &state); e != nil {
		fail(w, 404, e)
		return
	}
	switch action {
	case "start":
		if state != "ready" {
			fail(w, 409, errors.New("reset to a new ID before restarting"))
			return
		}
		if e := g.launch([]string{id}, []Config{c}); e != nil {
			fail(w, 409, e)
			return
		}
	case "stop":
		x := g.current()
		if x == nil || x.ID != id {
			fail(w, 409, errors.New("no matching workload"))
			return
		}
		x.cancel()
	case "reset":
		c.Group = ""
		var e error
		id, e = g.prepare(r.Context(), c)
		if e != nil {
			fail(w, 400, e)
			return
		}
	default:
		fail(w, 404, errors.New("unknown action"))
		return
	}
	respond(w, 202, map[string]string{"ID": id})
}
func (g *gateway) reservation(w http.ResponseWriter, r *http.Request) {
	var in input
	if e := decode(w, r, &in); e != nil || len(in.Key) == 0 || len(in.Key) > 128 {
		fail(w, 400, errors.New("supply ID and Key (1–128 bytes)"))
		return
	}
	x := g.current()
	if x == nil || x.ID != in.ID || x.Config.Barrier {
		fail(w, 409, errors.New("inactive experiment"))
		return
	}
	x.Lock()
	if x.closed || x.State != "running" || x.issued.Load() >= int64(x.Config.Total) || x.inFlight >= x.Config.Users {
		x.Unlock()
		fail(w, 429, errors.New("workload cap reached"))
		return
	}
	x.issued.Add(1)
	x.inFlight++
	x.pending.Add(1)
	defer func() { x.Lock(); x.inFlight--; x.Unlock(); x.pending.Done() }()
	x.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(x.Config.Timeout)*time.Millisecond)
	defer cancel()
	status, out := g.dispatch(ctx, x, in.Key, r.Header.Get("X-Request-ID"), in.Read)
	respond(w, status, out)
}
func (g *gateway) chaos(w http.ResponseWriter, r *http.Request) {
	x := g.current()
	if x == nil {
		fail(w, 409, errors.New("no experiment"))
		return
	}
	c := x.Config
	c.Fault = ""
	if chi.URLParam(r, "action") == "inject" {
		if err := decode(w, r, &c); err != nil || c.Fault == "" || c.Target >= x.Config.Instances || c.validate() != nil {
			fail(w, 400, errors.New("invalid fault"))
			return
		}
	} else if chi.URLParam(r, "action") != "recover" {
		fail(w, 404, errors.New("unknown action"))
		return
	}
	if e := g.fault(r.Context(), x, c.Fault, c.Target, c.Delay, c.Probability, c.FaultFor); e != nil {
		fail(w, 409, e)
		return
	}
	respond(w, 200, g.snapshot())
}
func (g *gateway) stream(w http.ResponseWriter, r *http.Request) {
	if !slices.Contains([]string{"events", "metrics"}, chi.URLParam(r, "stream")) {
		fail(w, 404, errors.New("unknown stream"))
		return
	}
	up := websocket.Upgrader{HandshakeTimeout: 3 * time.Second}
	conn, e := up.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	defer conn.Close()
	conn.SetReadLimit(512)
	conn.SetReadDeadline(time.Now().Add(25 * time.Second))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(25 * time.Second)) })
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, e := conn.ReadMessage(); e != nil {
				return
			}
		}
	}()
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()

	for i := 0; ; i++ {
		select {
		case <-g.ctx.Done():
			return
		case <-done:
			return
		case <-tick.C:
			conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
			if i%20 == 0 && conn.WriteMessage(websocket.PingMessage, nil) != nil {
				return
			}
			f := g.snapshot()
			if chi.URLParam(r, "stream") == "events" {
				e = conn.WriteJSON(f.Events)
			} else {
				e = conn.WriteJSON(f)
			}
			if e != nil {
				return
			}
		}
	}
}
func (g *gateway) list(w http.ResponseWriter, r *http.Request, query string, args ...any) {
	rows, e := g.db.Query(r.Context(), query, args...)
	if e != nil {
		fail(w, 500, e)
		return
	}
	data, e := pgx.CollectRows(rows, pgx.RowTo[json.RawMessage])
	if e != nil {
		fail(w, 500, e)
		return
	}
	respond(w, 200, data)
}
func offset(r *http.Request) int { n, _ := strconv.Atoi(r.URL.Query().Get("offset")); return max(0, n) }
func (g *gateway) history(w http.ResponseWriter, r *http.Request) {
	query := "select jsonb_build_object('ID',id,'Created',created,'Config',config,'State',state,'Result',result-'Events') from experiments "
	if r.URL.Path != "/api/v1/experiments" {
		query += "where config->>'Group'<>'' "
	}
	g.list(w, r, query+"order by created desc limit 50 offset $1", offset(r))
}
func (g *gateway) details(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if chi.URLParam(r, "section") == "replay" {
		g.list(w, r, "select frame from snapshots where id=$1 order by seq limit 600", id)
		return
	}
	if x := g.current(); x != nil && x.ID == id {
		f := x.frame()
		if chi.URLParam(r, "section") == "events" {
			respond(w, 200, f.Events)
		} else {
			respond(w, 200, f)
		}
		return
	}
	var data json.RawMessage
	if e := g.db.QueryRow(r.Context(), "select coalesce(result,jsonb_build_object('ID',id,'Config',config,'State',state)) from experiments where id=$1", id).Scan(&data); e != nil {
		fail(w, 404, e)
		return
	}
	if chi.URLParam(r, "section") == "events" {
		var f Frame
		if e := json.Unmarshal(data, &f); e != nil {
			fail(w, 500, e)
			return
		}
		respond(w, 200, f.Events)
		return
	}
	respond(w, 200, data)
}
func (g *gateway) routes() http.Handler {
	r := chi.NewRouter()
	r.Use(headers)
	r.Get("/ws/v1/{stream}", g.stream)
	r.Get("/metrics", func(w http.ResponseWriter, r *http.Request) {
		f := g.snapshot()
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintf(w, "racelab_requests %d\nracelab_rps %f\nracelab_p95_ms %f\nracelab_errors %d\nracelab_queue_pending %d\nracelab_confirmed %d\nracelab_oversold %d\n", f.Completed, f.Current, f.P95, f.Errors, f.Pending, f.Confirmed, f.Oversold)
		if f.Workers != nil {
			fmt.Fprintf(w, "racelab_consumers_connected %d\nracelab_consumers_target %d\n", f.Workers.Connected, f.Workers.Target)
		}
	})
	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/health", func(w http.ResponseWriter, r *http.Request) {
			if e := g.db.Ping(r.Context()); e != nil {
				fail(w, 503, e)
				return
			}
			status := 200
			up := g.health()
			if !slices.Contains(up[:], true) {
				status = 503
			}
			respond(w, status, map[string]any{"Apps": up, "Limit": limit(), "Defaults": defaults(), "Queue": g.queue, "Redis": g.cache != nil})
		})
		for _, path := range []string{"/metrics", "/topology", "/services", "/traces"} {
			r.Get(path, func(w http.ResponseWriter, r *http.Request) {
				f := g.snapshot()
				switch path {
				case "/services":
					respond(w, 200, f.Nodes)
				case "/traces":
					respond(w, 200, f.Events)
				default:
					respond(w, 200, f)
				}
			})
		}
		for _, p := range []string{"/experiments", "/comparisons", "/benchmarks"} {
			r.Get(p, g.history)
		}
		r.Post("/benchmarks", g.batch)
		r.Post("/experiments", func(w http.ResponseWriter, r *http.Request) {
			c := defaults()
			if e := decode(w, r, &c); e != nil {
				fail(w, 400, e)
				return
			}
			id, e := g.prepare(r.Context(), c)
			if e != nil {
				fail(w, 400, e)
				return
			}
			respond(w, 201, map[string]string{"ID": id})
		})
		r.Get("/experiments/{id}", g.details)
		r.Get("/experiments/{id}/{section:events|results|replay}", g.details)
		r.Post("/experiments/{id}/{action}", g.action)
		r.Post("/reservations", g.reservation)
		r.Get("/workers", func(w http.ResponseWriter, r *http.Request) {
			g.list(w, r, "select jsonb_build_object('token',token,'outcome',outcome,'created',created,'finished',finished,'worker_ms',worker_ms,'traceparent',traceparent) from outbox where id=$1 order by created desc limit 50 offset $2", r.URL.Query().Get("id"), offset(r))
		})
		r.Get("/reservations", func(w http.ResponseWriter, r *http.Request) {
			g.list(w, r, "select to_jsonb(r) from reservations r where id=$1 order by booked limit 50 offset $2", r.URL.Query().Get("id"), offset(r))
		})
		r.Post("/chaos/{action}", g.chaos)
	})
	return r
}
func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" {
			u, e := url.Parse(origin)
			if e != nil || u.Host != r.Host {
				fail(w, 403, errors.New("origin mismatch"))
				return
			}
		}
		id := r.Header.Get("X-Request-ID")
		if id == "" || len(id) > 128 {
			id = uuid.NewString()
			r.Header.Set("X-Request-ID", id)
		}
		w.Header().Set("X-Request-ID", id)
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
