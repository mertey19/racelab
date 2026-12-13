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
	snapshotMu       sync.Mutex
	totalStats       distributionCache
	nodeStats        [3]distributionCache
	balancer         balancer
	samples          []float64
	lastSampleAt     time.Time
	lastCompleted    int
	faultUntil       time.Time
	faultNode        int
	faultDelayMS     int
	faultProbability int
	recoveredAt      time.Time
	recoveryTarget   int
	healthy          [3]bool
	cancel           context.CancelFunc
	issued           atomic.Int64
	final            *Frame
	closed           bool
	inFlight         int
	pending          sync.WaitGroup
}

func newRun(id string, cfg Config, version string) *run {
	return &run{
		Frame: Frame{
			ID: id, State: "running", Config: cfg, Meta: metadata(version),
			Started: time.Now(), Audit: Audit{Remaining: cfg.Stock},
		},
		balancer: newBalancer(cfg.Instances, cfg.Seed, cfg.Weights),
	}
}
func (r *run) log(event Event) {
	if event.At.IsZero() {
		event.At = time.Now()
	}
	if len(r.Events) == 64 {
		copy(r.Events, r.Events[1:])
		r.Events = r.Events[:63]
	}
	r.Events = append(r.Events, event)
}
func (r *run) note(kind, message string) {
	r.Lock()
	defer r.Unlock()
	r.log(Event{Kind: kind, Message: message})
}

// Expose terminal results only after their replay transaction has committed.
func (r *run) publish(frame *Frame) {
	r.Lock()
	defer r.Unlock()
	if r.final == nil || r.final.Seq < frame.Seq {
		r.final = frame
		r.State = frame.State
	}
}
func (r *run) frame() Frame {
	// Readers share computed percentiles. Dispatch never needs snapshotMu.
	r.snapshotMu.Lock()
	defer r.snapshotMu.Unlock()
	r.Lock()
	if r.final != nil {
		frame := *r.final
		r.Unlock()
		return frame
	}
	frame := r.Frame
	frame.Events = append([]Event{}, r.Events...)
	frame.Nodes = make([]Node, len(r.balancer.nodes))
	for i, node := range r.balancer.nodes {
		node.Healthy = node.available(time.Now())
		frame.Nodes[i] = node
	}
	frame.Issued = int(r.issued.Load())
	samples := r.samples
	r.Unlock()
	// Existing slice prefixes are immutable. summarize clones them before sorting.
	frame.Distribution = r.totalStats.get(samples)
	for i := range frame.Nodes {
		frame.Nodes[i].Distribution = r.nodeStats[i].get(frame.Nodes[i].samples)
		frame.Nodes[i].samples = nil
	}
	frame.Rejected += frame.Refused
	frame.Oversold = max(0, frame.Confirmed-frame.Config.Stock)
	if frame.Elapsed > 0 {
		frame.RPS = float64(frame.Completed) / frame.Elapsed
	}
	return frame
}
func (r *run) health(up [3]bool) {
	r.Lock()
	defer r.Unlock()
	r.healthy = up
	for i := range r.balancer.nodes {
		node := &r.balancer.nodes[i]
		healthy := up[i] && !(r.Fault == "offline" && r.faultNode == i)
		if healthy != node.Healthy {
			kind := "failure"
			if healthy {
				kind = "healthy"
			}
			r.log(Event{Kind: kind, Message: node.Name + " · " + kind, Node: node.Name})
		}
		node.Healthy = healthy
	}
}

func (g *gateway) record(ctx context.Context, experiment *run, finalState string) error {
	final := finalState != ""
	counts, err := audit(ctx, g.db, experiment.ID)
	if err != nil {
		return err
	}
	experiment.Lock()
	experiment.Audit = counts
	experiment.Seq++
	now := time.Now()
	if experiment.lastSampleAt.IsZero() {
		experiment.lastSampleAt = experiment.Started
	}
	experiment.Current = float64(experiment.Completed-experiment.lastCompleted) / now.Sub(experiment.lastSampleAt).Seconds()
	experiment.lastSampleAt = now
	experiment.lastCompleted = experiment.Completed
	experiment.Elapsed = now.Sub(experiment.Started).Seconds()
	experiment.Unlock()
	if experiment.Config.Method == "queue" {
		if err := g.enrich(ctx, experiment); err != nil {
			return err
		}
	}
	frame := experiment.frame()
	if final {
		frame.State = finalState
	}
	if len(frame.Events) > 12 && !final {
		frame.Events = frame.Events[len(frame.Events)-12:]
	}
	err = pgx.BeginFunc(ctx, g.db, func(tx pgx.Tx) error {
		return saveFrame(ctx, tx, frame, final)
	})
	if err == nil && final {
		experiment.publish(&frame)
	}
	return err
}

// Keep the final replay frame and report in a single commit.
func saveFrame(ctx context.Context, tx pgx.Tx, frame Frame, final bool) error {
	if _, err := tx.Exec(ctx, "insert into snapshots(id,seq,frame) values($1,$2,$3)", frame.ID, frame.Seq, frame); err != nil {
		return err
	}
	if frame.Seq > 600 {
		if _, err := tx.Exec(ctx, "delete from snapshots where id=$1 and seq<=$2", frame.ID, frame.Seq-600); err != nil {
			return err
		}
	}
	if final {
		_, err := tx.Exec(ctx, "update experiments set result=$2,state=$3,pause_until=null,reduced_until=null where id=$1", frame.ID, frame, frame.State)
		return err
	}
	return nil
}

// Resolve only the bounded live sample. Older rows stay in PostgreSQL.
func (g *gateway) enrich(ctx context.Context, experiment *run) error {
	experiment.Lock()
	var keys []string
	for _, event := range experiment.Events {
		if event.Kind == "queue" && event.WorkerStart == nil {
			keys = append(keys, event.Key)
		}
	}
	experiment.Unlock()
	if len(keys) == 0 {
		return nil
	}
	rows, err := g.db.Query(ctx, "select token,worker_ms,finished from outbox where id=$1 and token=any($2) and finished is not null", experiment.ID, keys)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var key string
		var workerMS float64
		var finishedAt time.Time
		if err := rows.Scan(&key, &workerMS, &finishedAt); err != nil {
			return err
		}
		workerStart := finishedAt.Add(-time.Duration(workerMS * 1e6))
		experiment.Lock()
		for i, event := range experiment.Events {
			if event.Key == key && event.Kind == "queue" {
				experiment.Events[i].WorkerStart = &workerStart
				experiment.Events[i].WorkerMS = workerMS
			}
		}
		experiment.Unlock()
	}
	return rows.Err()
}
