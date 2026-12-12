package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"go.opentelemetry.io/otel/attribute"
	"math/rand"
	"net/http"
	"sync"
	"sync/atomic"
	"time"
)

type Event struct {
	Key                                             string
	WorkerMS                                        float64
	WorkerStart                                     *time.Time
	Sampled                                         bool
	At                                              time.Time
	Kind, Message, Node, RequestID, TraceID, Method string
	Code                                            int
	Duration                                        float64
	Outcome
}
type Frame struct {
	Gateway                 *Usage       `json:",omitempty"`
	Workers                 *WorkerStats `json:",omitempty"`
	RecoveryMS              *float64
	FaultTarget             int
	ID, State, Fault, Error string
	Config                  Config
	Meta                    Metadata
	Audit
	Distribution
	Nodes                                                                                                    []Node
	Events                                                                                                   []Event
	Started                                                                                                  time.Time
	Elapsed, RPS, Current, Recovery                                                                          float64
	Completed, Errors, Rejected, Repeated, Oversold, Hits, Lookups, Queries, Conflicts, Retries, Issued, Seq int
}
type run struct {
	sync.Mutex
	Frame
	b                   balancer
	samples             []float64
	prev                time.Time
	prevCount           int
	until               time.Time
	target, delay, prob int
	recoveredAt         time.Time
	recovering          int
	healthy             [3]bool
	cancel              context.CancelFunc
	issued              atomic.Int64
	closed              bool
	inFlight            int
	pending             sync.WaitGroup
}

func newRun(id string, c Config, version string) *run {
	return &run{Frame: Frame{ID: id, State: "running", Config: c, Meta: metadata(version), Started: time.Now(), Audit: Audit{Remaining: c.Stock}}, b: newBalancer(c.Instances, c.Seed, c.Weights)}
}
func (x *run) log(e Event) {
	if e.At.IsZero() {
		e.At = time.Now()
	}
	if len(x.Events) == 64 {
		copy(x.Events, x.Events[1:])
		x.Events = x.Events[:63]
	}
	x.Events = append(x.Events, e)
}
func (x *run) note(kind, message string) {
	x.Lock()
	defer x.Unlock()
	x.log(Event{Kind: kind, Message: message})
}
func (x *run) frame() Frame {
	x.Lock()
	f := x.Frame
	f.Events = append([]Event{}, x.Events...)
	f.Nodes = make([]Node, len(x.b.nodes))
	for i, n := range x.b.nodes {
		n.samples = append([]float64(nil), n.samples...)
		n.Healthy = n.available(time.Now())
		f.Nodes[i] = n
	}
	f.Issued = int(x.issued.Load())
	samples := append([]float64(nil), x.samples...)
	x.Unlock()
	// Percentile sorting must never block admission to a hot instance.
	f.Distribution = summarize(samples)
	for i := range f.Nodes {
		f.Nodes[i].Distribution = summarize(f.Nodes[i].samples)
		f.Nodes[i].samples = nil
	}
	f.Rejected += f.Refused
	f.Oversold = max(0, f.Confirmed-f.Config.Stock)
	if f.Elapsed > 0 {
		f.RPS = float64(f.Completed) / f.Elapsed
	}
	return f
}
func (x *run) health(up [3]bool) {
	x.Lock()
	defer x.Unlock()
	x.healthy = up
	for i := range x.b.nodes {
		n := &x.b.nodes[i]
		healthy := up[i] && !(x.Fault == "offline" && x.target == i)
		if healthy != n.Healthy {
			kind := "failure"
			if healthy {
				kind = "healthy"
			}
			x.log(Event{Kind: kind, Message: n.Name + " · " + kind, Node: n.Name})
		}
		n.Healthy = healthy
	}
}

func (g *gateway) fault(ctx context.Context, x *run, kind string, target, delay, prob, seconds int) error {
	x.Lock()
	defer x.Unlock()
	if x.State != "running" {
		return errors.New("experiment isn't running")
	}
	var pause, reduced any
	until := time.Now().Add(time.Duration(seconds) * time.Second)
	if kind == "pause" {
		pause = until
	}
	if kind == "capacity" {
		reduced = until
	}
	if _, err := g.db.Exec(ctx, "update experiments set pause_until=$2,reduced_until=$3 where id=$1", x.ID, pause, reduced); err != nil {
		return err
	}
	if kind == "" && x.Fault != "" {
		x.Recovery = max(0, ms(x.until))
		if x.Fault == "offline" || x.Fault == "latency" || x.Fault == "downstream" || x.Fault == "network" || x.Fault == "failure" {
			x.recoveredAt = time.Now()
			x.recovering = x.target
		}
		x.log(Event{Kind: "recovery", Message: "Injection removed · " + x.Fault})
	} else if kind != "" {
		x.log(Event{Kind: "failure", Message: fmt.Sprintf("Injected %s · app-0%d · %ds", kind, target+1, seconds)})
	}
	x.FaultTarget = target
	x.Fault = kind
	x.target = target
	x.delay = delay
	x.prob = prob
	x.until = until
	for i := range x.b.nodes {
		x.b.nodes[i].Healthy = x.healthy[i] && !(kind == "offline" && target == i)
	}
	return nil
}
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
		if code >= 400 {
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

func (g *gateway) record(ctx context.Context, x *run, final bool) error {
	a, err := audit(ctx, g.db, x.ID)
	if err != nil {
		return err
	}
	x.Lock()
	x.Audit = a
	x.Seq++
	now := time.Now()
	if x.prev.IsZero() {
		x.prev = x.Started
	}
	x.Current = float64(x.Completed-x.prevCount) / now.Sub(x.prev).Seconds()
	x.prev = now
	x.prevCount = x.Completed
	x.Elapsed = now.Sub(x.Started).Seconds()
	x.Unlock()
	if x.Config.Method == "queue" {
		if e := g.enrich(ctx, x); e != nil {
			return e
		}
	}
	f := x.frame()
	if len(f.Events) > 12 && !final {
		f.Events = f.Events[len(f.Events)-12:]
	}
	return pgx.BeginFunc(ctx, g.db, func(tx pgx.Tx) error {
		return saveFrame(ctx, tx, f, final)
	})
}

// Keep the final replay frame and report in a single commit.
func saveFrame(ctx context.Context, tx pgx.Tx, f Frame, final bool) error {
	if _, err := tx.Exec(ctx, "insert into snapshots(id,seq,frame) values($1,$2,$3)", f.ID, f.Seq, f); err != nil {
		return err
	}
	if f.Seq > 600 {
		if _, err := tx.Exec(ctx, "delete from snapshots where id=$1 and seq<=$2", f.ID, f.Seq-600); err != nil {
			return err
		}
	}
	if final {
		_, err := tx.Exec(ctx, "update experiments set result=$2,state=$3,pause_until=null,reduced_until=null where id=$1", f.ID, f, f.State)
		return err
	}
	return nil
}

// Resolve only the bounded live sample. Older rows stay in PostgreSQL.
func (g *gateway) enrich(ctx context.Context, x *run) error {
	x.Lock()
	var keys []string
	for _, e := range x.Events {
		if e.Kind == "queue" && e.WorkerStart == nil {
			keys = append(keys, e.Key)
		}
	}
	x.Unlock()
	if len(keys) == 0 {
		return nil
	}
	rows, err := g.db.Query(ctx, "select token,worker_ms,finished from outbox where id=$1 and token=any($2) and finished is not null", x.ID, keys)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var d float64
		var at time.Time
		if e := rows.Scan(&key, &d, &at); e != nil {
			return e
		}
		start := at.Add(-time.Duration(d * 1e6))
		x.Lock()
		for i, e := range x.Events {
			if e.Key == key && e.Kind == "queue" {
				x.Events[i].WorkerStart = &start
				x.Events[i].WorkerMS = d
			}
		}
		x.Unlock()
	}
	return rows.Err()
}
func (g *gateway) execute(ctx context.Context, x *run) {
	c := x.Config
	x.health(g.health())
	x.note("start", c.Name+" · "+c.Method)
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	if c.Fault != "" && c.FaultAt == 0 {
		report(g.fault(ctx, x, c.Fault, c.Target, c.Delay, c.Probability, c.FaultFor))
	}
	done := make(chan error, 1)
	go func() { done <- g.generate(ctx, x) }()
	injected := c.FaultAt == 0
	var err error
loop:
	for {
		select {
		case err = <-done:
			break loop
		case <-tick.C:
			x.Lock()
			expired := x.Fault != "" && time.Now().After(x.until)
			x.Unlock()
			if expired {
				report(g.fault(ctx, x, "", 0, 0, 0, 0))
			}
			if !injected && c.Fault != "" && time.Since(x.Started).Seconds() >= float64(c.FaultAt) {
				injected = true
				report(g.fault(ctx, x, c.Fault, c.Target, c.Delay, c.Probability, c.FaultFor))
			}
			report(g.record(ctx, x, false))
		}
	}
	x.Lock()
	x.closed = true
	x.Unlock()
	x.pending.Wait()
	finish, stop := context.WithTimeout(context.Background(), 35*time.Second)
	defer stop()
	report(g.fault(finish, x, "", 0, 0, 0, 0))
	if c.Method == "queue" {
		x.Lock()
		x.State = "draining"
		x.Unlock()
		for {
			a, e := audit(finish, g.db, x.ID)
			if e != nil {
				err = e
				break
			}
			if a.Pending == 0 {
				break
			}
			if ctx.Err() != nil || finish.Err() != nil || time.Since(x.Started) > time.Duration(c.Seconds+30)*time.Second {
				err = errors.New("outbox still pending")
				break
			}
			report(g.record(finish, x, false))
			if e = wait(finish, 500*time.Millisecond); e != nil {
				err = e
				break
			}
		}
	}
	x.Lock()
	x.State = "finished"
	if !c.Barrier && !c.Demo && c.Variant != "warmup" && x.Completed < c.Total && err == nil && ctx.Err() == nil {
		x.State = "partial"
	}
	if err != nil {
		x.State = "failed"
		x.Error = err.Error()
	}
	if ctx.Err() != nil {
		x.State = "stopped"
	}
	x.log(Event{Kind: "end", Message: x.State})
	x.Unlock()
	save, closeSave := context.WithTimeout(context.Background(), 5*time.Second)
	defer closeSave()
	if e := g.record(save, x, true); e != nil {
		report(e)
		x.Lock()
		x.State = "failed"
		x.Error = "result persistence failed: " + e.Error()
		x.Unlock()
	}
}
