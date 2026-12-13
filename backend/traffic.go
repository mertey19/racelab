package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/attribute"
)

func (g *gateway) dispatch(ctx context.Context, x *run, key, rid string, read bool) (int, Event) {
	start := time.Now()
	ctx, s := span(ctx, "gateway.route")
	defer s.End()
	s.SetAttributes(attribute.String("experiment", x.ID), attribute.String("request.id", rid))
	e := Event{Key: key, Sampled: s.IsRecording(), At: start, RequestID: rid, TraceID: s.SpanContext().TraceID().String(), Method: "POST", Kind: "http"}
	x.Lock()
	idx := x.b.pick(x.Config.Policy, key)
	fault, delay, prob := x.Fault, x.delay, x.prob
	if idx != x.target && (fault != "redis" && fault != "database") {
		fault = ""
	}
	if idx >= 0 {
		e.Node = x.b.nodes[idx].Name
	}
	x.Unlock()
	code := 503
	var err error
	switch {
	case idx < 0:
		err = errors.New("no healthy instance")
	case fault == "network" || fault == "failure" && hash(key)%100 < uint64(prob):
		err = errors.New("simulated " + fault)
	default:
		q := request{x.ID, key, x.Config.Method, fault, delay, x.Config.Cache, read}
		data, _ := json.Marshal(q)
		req, er := http.NewRequestWithContext(ctx, "POST", g.urls[idx]+"/handle", bytes.NewReader(data))
		if er != nil {
			err = er
			break
		}
		inject(ctx, req.Header)
		req.Header.Set("X-Request-ID", rid)
		resp, er := g.client.Do(req)
		if er != nil {
			err = er
			code = 504
			break
		}
		defer resp.Body.Close()
		code = resp.StatusCode
		if code < 200 || code >= 300 {
			err = fmt.Errorf("application returned %d", code)
		} else if er = json.NewDecoder(resp.Body).Decode(&e.Outcome); er != nil {
			err = er
			code = 502
		}
	}
	e.Code = code
	e.Duration = ms(start)
	e.Message = e.Status
	if err != nil {
		e.Kind = "error"
		e.Message = err.Error()
		s.RecordError(err)
	} else if e.Status == "accepted" {
		e.Kind = "queue"
	}
	x.Lock()
	defer x.Unlock()
	if idx >= 0 {
		x.b.nodes[idx].finish(e.Duration, err != nil)
		if err == nil && idx == x.recovering && !x.recoveredAt.IsZero() && start.After(x.recoveredAt) {
			elapsed := ms(x.recoveredAt)
			x.RecoveryMS = &elapsed
			x.RecoveryStarted = &start
			x.RecoveryCode = code
			x.RecoveryNode = e.Node
			x.recoveredAt = time.Time{}
			x.log(Event{Kind: "recovery", Node: e.Node, Message: "First successful post-fault response"})
		}
	}
	x.samples = append(x.samples, e.Duration)
	x.Completed++
	if err != nil {
		x.Errors++
	}
	if e.Status == "sold out" || e.Status == "contended" {
		x.Rejected++
	}
	if e.Status == "duplicate" {
		x.Repeated++
	}
	if e.Lookup {
		x.Lookups++
	}
	if e.Hit {
		x.Hits++
	}
	x.Queries += e.Queries
	x.Conflicts += e.Conflicts
	x.Retries += e.Retries
	x.log(e)
	return code, e
}

func (g *gateway) generate(ctx context.Context, x *run) error {
	c := x.Config
	if c.External {
		deadline := time.Now().Add(time.Duration(c.Seconds) * time.Second)
		for x.issued.Load() < int64(c.Total) && time.Now().Before(deadline) {
			if err := wait(ctx, 20*time.Millisecond); err != nil {
				return err
			}
		}
		return nil
	}
	if c.Barrier {
		return demonstrate(ctx, g.db, x.ID, func(s string) {
			x.note("sql", s)
			// Leave one snapshot interval between steps, outside all transactions.
			if e := wait(ctx, 650*time.Millisecond); e != nil {
				return
			}
		})
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	rng := rand.New(rand.NewSource(c.Seed))
	slots := make(chan struct{}, c.Users)
	var wg sync.WaitGroup
	defer wg.Wait()
	start := time.Now()
	next := start
	for i := 0; i < c.Total; i++ {
		if d := time.Until(next); d > 0 && wait(ctx, d) != nil {
			return ctx.Err()
		}
		elapsed := time.Since(start).Seconds()
		if elapsed >= float64(c.Seconds) {
			break
		}
		factor := c.factor(elapsed)
		capacity := c.Users
		if c.Pattern == "ramp" {
			capacity = max(1, int(float64(c.Users)*factor))
		}
		for len(slots) >= capacity {
			if wait(ctx, time.Millisecond) != nil {
				return ctx.Err()
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		slots <- struct{}{}
		interval := time.Duration(float64(time.Second) / (float64(c.Rate) * factor))
		// Compensate for scheduler granularity without allowing unbounded catch-up.
		next = next.Add(interval)
		if time.Since(next) > interval*time.Duration(capacity) {
			next = time.Now()
		}
		key := fmt.Sprintf("ticket-%d", i)
		if c.Duplicate {
			key = "payment-1"
		}
		read := rng.Intn(100) < c.Reads
		wg.Go(func() {
			defer func() { <-slots }()
			t, stop := context.WithTimeout(ctx, time.Duration(c.Timeout+500)*time.Millisecond)
			defer stop()
			data, _ := json.Marshal(input{x.ID, key, read})
			base := g.loopback
			if base == "" {
				base = "http://127.0.0.1:8080"
			}
			req, err := http.NewRequestWithContext(t, "POST", base+"/api/v1/reservations", bytes.NewReader(data))
			if err == nil {
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("X-Request-ID", uuid.NewString())
				var resp *http.Response
				resp, err = g.client.Do(req)
				if err == nil {
					defer resp.Body.Close()
					var body json.RawMessage
					err = json.NewDecoder(resp.Body).Decode(&body)
					if resp.StatusCode >= 400 && resp.StatusCode < 500 {
						err = fmt.Errorf("generator HTTP %d", resp.StatusCode)
					}
				}
			}
			if err != nil && ctx.Err() == nil {
				x.note("error", err.Error())
			}
		})
	}
	return nil
}
