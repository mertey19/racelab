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
	for i, probe := range g.probes {
		up[i] = probe.up
	}
	return
}
func (g *gateway) check() {
	for g.ctx.Err() == nil {
		var wg sync.WaitGroup
		for i, appURL := range g.urls {
			wg.Go(func() {
				ctx, cancel := context.WithTimeout(g.ctx, 700*time.Millisecond)
				defer cancel()
				req, requestErr := http.NewRequestWithContext(ctx, "GET", appURL+"/health?resources=1", nil)
				var usage *Usage
				healthy := false
				if requestErr == nil {
					resp, err := g.client.Do(req)
					if err == nil {
						healthy = resp.StatusCode == 200
						if healthy && json.NewDecoder(resp.Body).Decode(&usage) != nil {
							usage = nil
						}
						resp.Body.Close()
					}
				}
				g.Lock()
				g.probes[i].update(healthy)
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
		if active := g.current(); active != nil {
			g.sampleServices(active)
			active.Lock()
			live := active.State == "running" || active.State == "draining"
			active.Unlock()
			if live {
				active.health(g.health())
			}
		}
		if wait(g.ctx, time.Second) != nil {
			return
		}
	}
}
func (g *gateway) snapshot() Frame {
	if active := g.current(); active != nil {
		return active.frame()
	}
	idle := newRun("", defaults(), g.version)
	g.sampleServices(idle)
	idle.State = "idle"
	idle.Remaining = 0
	idle.health(g.health())
	idle.Events = nil
	return idle.frame()
}

func (g *gateway) stream(w http.ResponseWriter, r *http.Request) {
	if !slices.Contains([]string{"events", "metrics"}, chi.URLParam(r, "stream")) {
		fail(w, 404, errors.New("unknown stream"))
		return
	}
	upgrader := websocket.Upgrader{HandshakeTimeout: 3 * time.Second}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(512)
	conn.SetReadDeadline(time.Now().Add(25 * time.Second))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(25 * time.Second)) })
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
	defer func() { conn.Close(); <-readerDone }()
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()

	for i := 0; ; i++ {
		select {
		case <-g.ctx.Done():
			return
		case <-readerDone:
			return
		case <-tick.C:
			conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
			if i%20 == 0 && conn.WriteMessage(websocket.PingMessage, nil) != nil {
				return
			}
			frame := g.snapshot()
			if chi.URLParam(r, "stream") == "events" {
				err = conn.WriteJSON(frame.Events)
			} else {
				err = conn.WriteJSON(frame)
			}
			if err != nil {
				return
			}
		}
	}
}
