package main

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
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
	FaultCleared            *time.Time `json:",omitempty"`
	RecoveryStarted         *time.Time `json:",omitempty"`
	RecoveryCode            int        `json:",omitempty"`
	RecoveryNode            string     `json:",omitempty"`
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

// A run only appends latencies, so the length identifies the exact sample set.
type distributionCache struct {
	count int
	value Distribution
}

func (c *distributionCache) get(samples []float64) Distribution {
	if c.count != len(samples) {
		c.value = summarize(samples)
		c.count = len(samples)
	}
	return c.value
}

type run struct {
	sync.Mutex
	Frame
	snapshotMu          sync.Mutex
	totalStats          distributionCache
	nodeStats           [3]distributionCache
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
	final               *Frame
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

// Expose terminal results only after their replay transaction has committed.
func (x *run) publish(f *Frame) {
	x.Lock()
	defer x.Unlock()
	if x.final == nil || x.final.Seq < f.Seq {
		x.final = f
		x.State = f.State
	}
}
func (x *run) frame() Frame {
	// Readers share computed percentiles. Dispatch never needs snapshotMu.
	x.snapshotMu.Lock()
	defer x.snapshotMu.Unlock()
	x.Lock()
	if x.final != nil {
		f := *x.final
		x.Unlock()
		return f
	}
	f := x.Frame
	f.Events = append([]Event{}, x.Events...)
	f.Nodes = make([]Node, len(x.b.nodes))
	for i, n := range x.b.nodes {
		n.Healthy = n.available(time.Now())
		f.Nodes[i] = n
	}
	f.Issued = int(x.issued.Load())
	samples := x.samples
	x.Unlock()
	// Existing slice prefixes are immutable. summarize clones them before sorting.
	f.Distribution = x.totalStats.get(samples)
	for i := range f.Nodes {
		f.Nodes[i].Distribution = x.nodeStats[i].get(f.Nodes[i].samples)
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

func (g *gateway) record(ctx context.Context, x *run, terminal string) error {
	final := terminal != ""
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
	if final {
		f.State = terminal
	}
	if len(f.Events) > 12 && !final {
		f.Events = f.Events[len(f.Events)-12:]
	}
	err = pgx.BeginFunc(ctx, g.db, func(tx pgx.Tx) error {
		return saveFrame(ctx, tx, f, final)
	})
	if err == nil && final {
		x.publish(&f)
	}
	return err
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
