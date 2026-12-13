package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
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
	monitor     *processMonitor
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
				req, e := http.NewRequestWithContext(ctx, "GET", u+"/health?resources=1", nil)
				var usage *Usage
				ok := false
				if e == nil {
					resp, err := g.client.Do(req)
					if err == nil {
						ok = resp.StatusCode == 200
						if ok && json.NewDecoder(resp.Body).Decode(&usage) != nil {
							usage = nil
						}
						resp.Body.Close()
					}
				}
				g.Lock()
				g.probes[i].update(ok)
				g.probes[i].usage = usage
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
			g.sampleServices(x)
			x.Lock()
			live := x.State == "running" || x.State == "draining"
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
	g.sampleServices(x)
	x.State = "idle"
	x.Remaining = 0
	x.health(g.health())
	x.Events = nil
	return x.frame()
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
	defer func() { conn.Close(); <-done }()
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
