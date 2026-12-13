package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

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
		order := list
		if r.URL.Query().Get("order") == "balanced" && i%2 == 1 {
			order = slices.Clone(list)
			slices.Reverse(order)
		}
		for _, c := range order {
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
		g.liveResources(w)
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
