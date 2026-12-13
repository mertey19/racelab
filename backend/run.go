package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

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
func (g *gateway) activate(ctx context.Context, id string, cfg Config, cancel context.CancelFunc) (*run, error) {
	// Do not expose a run to external callers until PostgreSQL grants the claim.
	claim, done := context.WithTimeout(ctx, 5*time.Second)
	defer done()
	tag, err := g.db.Exec(claim, "update experiments set state='running' where id=$1 and state='ready'", id)
	if err != nil {
		return nil, fmt.Errorf("claim experiment: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return nil, errors.New("experiment is no longer ready")
	}
	x := newRun(id, cfg, g.version)
	x.cancel = cancel
	x.health(g.health())
	g.Lock()
	g.sampleLocked(x)
	g.active = x
	g.Unlock()
	return x, nil
}

func (g *gateway) launch(ids []string, configs []Config) error {
	if len(ids) == 0 || len(ids) != len(configs) {
		return errors.New("invalid workload batch")
	}
	g.Lock()
	if g.busy || g.ctx.Err() != nil {
		g.Unlock()
		return errors.New("gateway is busy or shutting down")
	}
	g.busy = true
	g.wg.Add(1)
	g.Unlock()

	ctx, cancel := context.WithCancel(g.ctx)
	release := func() {
		cancel()
		g.Lock()
		g.busy = false
		g.Unlock()
		g.wg.Done()
	}
	first, err := g.activate(ctx, ids[0], configs[0], cancel)
	if err != nil {
		release()
		return err
	}
	go func() {
		defer release()
		defer g.prune()
		x := first
		for i, id := range ids {
			if i > 0 {
				if ctx.Err() != nil {
					return
				}
				next, err := g.activate(ctx, id, configs[i], cancel)
				if err != nil {
					report(err)
					return
				}
				x = next
			}
			g.execute(ctx, x)
			x.Lock()
			failed := x.State == "failed"
			x.Unlock()
			if failed {
				return
			}
		}
	}()
	return nil
}

func (g *gateway) fault(ctx context.Context, x *run, kind string, target, delay, prob, seconds int) error {
	x.Lock()
	defer x.Unlock()
	if x.State != "running" || (kind != "" && x.closed) {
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
		cleared := time.Now()
		x.FaultCleared = &cleared
		x.Recovery = max(0, ms(x.until))
		if x.Fault == "offline" || x.Fault == "latency" || x.Fault == "downstream" || x.Fault == "network" || x.Fault == "failure" {
			x.recoveredAt = cleared
			x.recovering = x.target
		}
		x.log(Event{Kind: "recovery", Message: "Injection removed · " + x.Fault})
	} else if kind != "" {
		x.recoveredAt = time.Time{}
		x.RecoveryMS, x.RecoveryStarted, x.FaultCleared = nil, nil, nil
		x.Recovery, x.RecoveryNode, x.RecoveryCode = 0, "", 0
		x.log(Event{Kind: "failure", Message: fmt.Sprintf("Injected %s · app-0%d · %ds", kind, target+1, seconds)})
	}
	if kind != "" {
		x.FaultTarget = target
	}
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
			report(g.record(ctx, x, ""))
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
			report(g.record(finish, x, ""))
			if e = wait(finish, 500*time.Millisecond); e != nil {
				err = e
				break
			}
		}
	}
	x.Lock()
	state := "finished"
	if !c.Barrier && !c.Demo && c.Variant != "warmup" && x.Completed < c.Total {
		state = "partial"
	}
	if err != nil {
		state = "failed"
		x.Error = err.Error()
	}
	if ctx.Err() != nil {
		state = "stopped"
	}
	x.log(Event{Kind: "end", Message: state})
	x.Unlock()
	save, closeSave := context.WithTimeout(context.Background(), 5*time.Second)
	defer closeSave()
	if e := g.record(save, x, state); e != nil {
		report(e)
		x.Lock()
		x.State = "failed"
		x.Error = "result persistence failed: " + e.Error()
		x.Unlock()
	}
}
