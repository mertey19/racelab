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
	var variants []Config
	if err := decode(w, r, &variants); err != nil || len(variants) < 1 || len(variants) > 2 {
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
	for _, cfg := range variants {
		if err := cfg.validate(); err != nil {
			fail(w, 400, err)
			return
		}
	}
	group := uuid.NewString()
	var runIDs []string
	var runConfigs []Config
	for repetition := -1; repetition < variants[0].Repeat; repetition++ {
		order := variants
		if r.URL.Query().Get("order") == "balanced" && repetition%2 == 1 {
			order = slices.Clone(variants)
			slices.Reverse(order)
		}
		for _, cfg := range order {
			cfg.Group = group
			if err := cfg.validate(); err != nil {
				fail(w, 400, err)
				return
			}
			if repetition < 0 {
				if cfg.Warmup == 0 || cfg.Barrier {
					continue
				}
				warmup := cfg
				warmup.Seconds = cfg.Warmup
				warmup.Variant = "warmup"
				warmup.Total = 100000
				id, err := g.prepare(r.Context(), warmup)
				if err != nil {
					fail(w, 400, err)
					return
				}
				runIDs = append(runIDs, id)
				runConfigs = append(runConfigs, warmup)
				continue
			}
			id, err := g.prepare(r.Context(), cfg)
			if err != nil {
				fail(w, 400, err)
				return
			}
			runIDs = append(runIDs, id)
			runConfigs = append(runConfigs, cfg)
		}
	}
	if len(runIDs) == 0 {
		fail(w, 400, errors.New("empty batch"))
		return
	}
	if err := g.launch(runIDs, runConfigs); err != nil {
		fail(w, 409, err)
		return
	}
	respond(w, 202, map[string]any{"Group": group, "IDs": runIDs})
}
func (g *gateway) action(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	action := chi.URLParam(r, "action")
	var cfg Config
	var state string
	if err := g.db.QueryRow(r.Context(), "select config,state from experiments where id=$1", id).Scan(&cfg, &state); err != nil {
		fail(w, 404, err)
		return
	}
	switch action {
	case "start":
		if state != "ready" {
			fail(w, 409, errors.New("reset to a new ID before restarting"))
			return
		}
		if err := g.launch([]string{id}, []Config{cfg}); err != nil {
			fail(w, 409, err)
			return
		}
	case "stop":
		active := g.current()
		if active == nil || active.ID != id {
			fail(w, 409, errors.New("no matching workload"))
			return
		}
		active.cancel()
	case "reset":
		cfg.Group = ""
		var err error
		id, err = g.prepare(r.Context(), cfg)
		if err != nil {
			fail(w, 400, err)
			return
		}
	default:
		fail(w, 404, errors.New("unknown action"))
		return
	}
	respond(w, 202, map[string]string{"ID": id})
}
func (g *gateway) reservation(w http.ResponseWriter, r *http.Request) {
	var reservation input
	if err := decode(w, r, &reservation); err != nil || len(reservation.Key) == 0 || len(reservation.Key) > 128 {
		fail(w, 400, errors.New("supply ID and Key (1–128 bytes)"))
		return
	}
	active := g.current()
	if active == nil || active.ID != reservation.ID || active.Config.Barrier {
		fail(w, 409, errors.New("inactive experiment"))
		return
	}
	active.Lock()
	if active.closed || active.State != "running" || active.issued.Load() >= int64(active.Config.Total) || active.inFlight >= active.Config.Users {
		active.Unlock()
		fail(w, 429, errors.New("workload cap reached"))
		return
	}
	active.issued.Add(1)
	active.inFlight++
	active.pending.Add(1)
	defer func() { active.Lock(); active.inFlight--; active.Unlock(); active.pending.Done() }()
	active.Unlock()
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(active.Config.Timeout)*time.Millisecond)
	defer cancel()
	status, event := g.dispatch(ctx, active, reservation.Key, r.Header.Get("X-Request-ID"), reservation.Read)
	respond(w, status, event)
}
func (g *gateway) chaos(w http.ResponseWriter, r *http.Request) {
	active := g.current()
	if active == nil {
		fail(w, 409, errors.New("no experiment"))
		return
	}
	cfg := active.Config
	cfg.Fault = ""
	if chi.URLParam(r, "action") == "inject" {
		if err := decode(w, r, &cfg); err != nil || cfg.Fault == "" || cfg.Target >= active.Config.Instances || cfg.validate() != nil {
			fail(w, 400, errors.New("invalid fault"))
			return
		}
	} else if chi.URLParam(r, "action") != "recover" {
		fail(w, 404, errors.New("unknown action"))
		return
	}
	if err := g.fault(r.Context(), active, cfg.Fault, cfg.Target, cfg.Delay, cfg.Probability, cfg.FaultFor); err != nil {
		fail(w, 409, err)
		return
	}
	respond(w, 200, g.snapshot())
}

func (g *gateway) list(w http.ResponseWriter, r *http.Request, query string, args ...any) {
	rows, err := g.db.Query(r.Context(), query, args...)
	if err != nil {
		fail(w, 500, err)
		return
	}
	data, err := pgx.CollectRows(rows, pgx.RowTo[json.RawMessage])
	if err != nil {
		fail(w, 500, err)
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
	if active := g.current(); active != nil && active.ID == id {
		frame := active.frame()
		if chi.URLParam(r, "section") == "events" {
			respond(w, 200, frame.Events)
		} else {
			respond(w, 200, frame)
		}
		return
	}
	var data json.RawMessage
	if err := g.db.QueryRow(r.Context(), "select coalesce(result,jsonb_build_object('ID',id,'Config',config,'State',state)) from experiments where id=$1", id).Scan(&data); err != nil {
		fail(w, 404, err)
		return
	}
	if chi.URLParam(r, "section") == "events" {
		var frame Frame
		if err := json.Unmarshal(data, &frame); err != nil {
			fail(w, 500, err)
			return
		}
		respond(w, 200, frame.Events)
		return
	}
	respond(w, 200, data)
}
func (g *gateway) routes() http.Handler {
	router := chi.NewRouter()
	router.Use(headers)
	router.Get("/ws/v1/{stream}", g.stream)
	router.Get("/metrics", func(w http.ResponseWriter, r *http.Request) {
		frame := g.snapshot()
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintf(w, "racelab_requests %d\nracelab_rps %f\nracelab_p95_ms %f\nracelab_errors %d\nracelab_queue_pending %d\nracelab_confirmed %d\nracelab_oversold %d\n", frame.Completed, frame.Current, frame.P95, frame.Errors, frame.Pending, frame.Confirmed, frame.Oversold)
		g.liveResources(w)
	})
	router.Route("/api/v1", func(api chi.Router) {
		api.Get("/health", func(w http.ResponseWriter, r *http.Request) {
			if err := g.db.Ping(r.Context()); err != nil {
				fail(w, 503, err)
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
			api.Get(path, func(w http.ResponseWriter, r *http.Request) {
				frame := g.snapshot()
				switch path {
				case "/services":
					respond(w, 200, frame.Nodes)
				case "/traces":
					respond(w, 200, frame.Events)
				default:
					respond(w, 200, frame)
				}
			})
		}
		for _, path := range []string{"/experiments", "/comparisons", "/benchmarks"} {
			api.Get(path, g.history)
		}
		api.Post("/benchmarks", g.batch)
		api.Post("/experiments", func(w http.ResponseWriter, r *http.Request) {
			cfg := defaults()
			if err := decode(w, r, &cfg); err != nil {
				fail(w, 400, err)
				return
			}
			id, err := g.prepare(r.Context(), cfg)
			if err != nil {
				fail(w, 400, err)
				return
			}
			respond(w, 201, map[string]string{"ID": id})
		})
		api.Get("/experiments/{id}", g.details)
		api.Get("/experiments/{id}/{section:events|results|replay}", g.details)
		api.Post("/experiments/{id}/{action}", g.action)
		api.Post("/reservations", g.reservation)
		api.Get("/workers", func(w http.ResponseWriter, r *http.Request) {
			g.list(w, r, "select jsonb_build_object('token',token,'outcome',outcome,'created',created,'finished',finished,'worker_ms',worker_ms,'traceparent',traceparent) from outbox where id=$1 order by created desc limit 50 offset $2", r.URL.Query().Get("id"), offset(r))
		})
		api.Get("/reservations", func(w http.ResponseWriter, r *http.Request) {
			g.list(w, r, "select to_jsonb(r) from reservations r where id=$1 order by booked limit 50 offset $2", r.URL.Query().Get("id"), offset(r))
		})
		api.Post("/chaos/{action}", g.chaos)
	})
	return router
}
func headers(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if origin := r.Header.Get("Origin"); origin != "" {
			originURL, err := url.Parse(origin)
			if err != nil || originURL.Host != r.Host {
				fail(w, 403, errors.New("origin mismatch"))
				return
			}
		}
		requestID := r.Header.Get("X-Request-ID")
		if requestID == "" || len(requestID) > 128 {
			requestID = uuid.NewString()
			r.Header.Set("X-Request-ID", requestID)
		}
		w.Header().Set("X-Request-ID", requestID)
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}
