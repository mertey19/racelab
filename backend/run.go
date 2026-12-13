package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
)

func (g *gateway) prepare(ctx context.Context, cfg Config) (string, error) {
	if err := cfg.validate(); err != nil {
		return "", err
	}
	if cfg.Method == "queue" && !g.queue {
		return "", errors.New("RabbitMQ integration disabled")
	}
	if cfg.Cache && g.cache == nil {
		return "", errors.New("Redis integration disabled")
	}
	id := uuid.NewString()
	return id, create(ctx, g.db, id, cfg, cfg.Stock)
}
func (g *gateway) activate(ctx context.Context, id string, cfg Config, cancel context.CancelFunc) (*run, error) {
	// Do not expose a run to external callers until PostgreSQL grants the claim.
	claimCtx, cancelClaim := context.WithTimeout(ctx, 5*time.Second)
	defer cancelClaim()
	tag, err := g.db.Exec(claimCtx, "update experiments set state='running' where id=$1 and state='ready'", id)
	if err != nil {
		return nil, fmt.Errorf("claim experiment: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return nil, errors.New("experiment is no longer ready")
	}
	experiment := newRun(id, cfg, g.version)
	experiment.cancel = cancel
	experiment.health(g.health())
	g.Lock()
	g.sampleLocked(experiment)
	g.active = experiment
	g.Unlock()
	return experiment, nil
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
	firstRun, err := g.activate(ctx, ids[0], configs[0], cancel)
	if err != nil {
		release()
		return err
	}
	go func() {
		defer release()
		defer g.prune()
		experiment := firstRun
		for i, id := range ids {
			if i > 0 {
				if ctx.Err() != nil {
					return
				}
				nextRun, err := g.activate(ctx, id, configs[i], cancel)
				if err != nil {
					report(err)
					return
				}
				experiment = nextRun
			}
			g.execute(ctx, experiment)
			experiment.Lock()
			failed := experiment.State == "failed"
			experiment.Unlock()
			if failed {
				return
			}
		}
	}()
	return nil
}

func (g *gateway) fault(ctx context.Context, experiment *run, kind string, target, delayMS, probability, seconds int) error {
	experiment.Lock()
	defer experiment.Unlock()
	if experiment.State != "running" || (kind != "" && experiment.closed) {
		return errors.New("experiment isn't running")
	}
	var pauseUntil, reducedUntil any
	until := time.Now().Add(time.Duration(seconds) * time.Second)
	if kind == "pause" {
		pauseUntil = until
	}
	if kind == "capacity" {
		reducedUntil = until
	}
	if _, err := g.db.Exec(ctx, "update experiments set pause_until=$2,reduced_until=$3 where id=$1", experiment.ID, pauseUntil, reducedUntil); err != nil {
		return err
	}
	if kind == "" && experiment.Fault != "" {
		clearedAt := time.Now()
		experiment.FaultCleared = &clearedAt
		experiment.Recovery = max(0, ms(experiment.faultUntil))
		if experiment.Fault == "offline" || experiment.Fault == "latency" || experiment.Fault == "downstream" || experiment.Fault == "network" || experiment.Fault == "failure" {
			experiment.recoveredAt = clearedAt
			experiment.recoveryTarget = experiment.faultNode
		}
		experiment.log(Event{Kind: "recovery", Message: "Injection removed · " + experiment.Fault})
	} else if kind != "" {
		experiment.recoveredAt = time.Time{}
		experiment.RecoveryMS, experiment.RecoveryStarted, experiment.FaultCleared = nil, nil, nil
		experiment.Recovery, experiment.RecoveryNode, experiment.RecoveryCode = 0, "", 0
		experiment.log(Event{Kind: "failure", Message: fmt.Sprintf("Injected %s · app-0%d · %ds", kind, target+1, seconds)})
	}
	if kind != "" {
		experiment.FaultTarget = target
	}
	experiment.Fault = kind
	experiment.faultNode = target
	experiment.faultDelayMS = delayMS
	experiment.faultProbability = probability
	experiment.faultUntil = until
	for i := range experiment.balancer.nodes {
		experiment.balancer.nodes[i].Healthy = experiment.healthy[i] && !(kind == "offline" && target == i)
	}
	return nil
}

func (g *gateway) execute(ctx context.Context, experiment *run) {
	cfg := experiment.Config
	experiment.health(g.health())
	experiment.note("start", cfg.Name+" · "+cfg.Method)
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	if cfg.Fault != "" && cfg.FaultAt == 0 {
		report(g.fault(ctx, experiment, cfg.Fault, cfg.Target, cfg.Delay, cfg.Probability, cfg.FaultFor))
	}
	trafficDone := make(chan error, 1)
	go func() { trafficDone <- g.generate(ctx, experiment) }()
	faultInjected := cfg.FaultAt == 0
	var err error
loop:
	for {
		select {
		case err = <-trafficDone:
			break loop
		case <-tick.C:
			experiment.Lock()
			faultExpired := experiment.Fault != "" && time.Now().After(experiment.faultUntil)
			experiment.Unlock()
			if faultExpired {
				report(g.fault(ctx, experiment, "", 0, 0, 0, 0))
			}
			if !faultInjected && cfg.Fault != "" && time.Since(experiment.Started).Seconds() >= float64(cfg.FaultAt) {
				faultInjected = true
				report(g.fault(ctx, experiment, cfg.Fault, cfg.Target, cfg.Delay, cfg.Probability, cfg.FaultFor))
			}
			report(g.record(ctx, experiment, ""))
		}
	}
	experiment.Lock()
	experiment.closed = true
	experiment.Unlock()
	experiment.pending.Wait()
	finishCtx, cancelFinish := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancelFinish()
	report(g.fault(finishCtx, experiment, "", 0, 0, 0, 0))
	if cfg.Method == "queue" {
		experiment.Lock()
		experiment.State = "draining"
		experiment.Unlock()
		for {
			counts, drainErr := audit(finishCtx, g.db, experiment.ID)
			if drainErr != nil {
				err = drainErr
				break
			}
			if counts.Pending == 0 {
				break
			}
			if ctx.Err() != nil || finishCtx.Err() != nil || time.Since(experiment.Started) > time.Duration(cfg.Seconds+30)*time.Second {
				err = errors.New("outbox still pending")
				break
			}
			report(g.record(finishCtx, experiment, ""))
			if drainErr = wait(finishCtx, 500*time.Millisecond); drainErr != nil {
				err = drainErr
				break
			}
		}
	}
	experiment.Lock()
	state := "finished"
	if !cfg.Barrier && !cfg.Demo && cfg.Variant != "warmup" && experiment.Completed < cfg.Total {
		state = "partial"
	}
	if err != nil {
		state = "failed"
		experiment.Error = err.Error()
	}
	if ctx.Err() != nil {
		state = "stopped"
	}
	experiment.log(Event{Kind: "end", Message: state})
	experiment.Unlock()
	saveCtx, cancelSave := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelSave()
	if saveErr := g.record(saveCtx, experiment, state); saveErr != nil {
		report(saveErr)
		experiment.Lock()
		experiment.State = "failed"
		experiment.Error = "result persistence failed: " + saveErr.Error()
		experiment.Unlock()
	}
}
