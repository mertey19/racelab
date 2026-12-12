package main

import (
	"context"
	"fmt"
	"io"
	"sync/atomic"
	"time"
)

// One fully occupied core is 100%. RSS is resident memory, not the Go heap.
type Usage struct {
	CPUPercent float64
	RSSBytes   uint64
	Shared     bool
}

type processSample struct {
	at  time.Time
	cpu time.Duration
	rss uint64
}

func utilization(before, after processSample, shared bool) *Usage {
	elapsed := after.at.Sub(before.at)
	if before.at.IsZero() || elapsed <= 0 || after.cpu < before.cpu || after.rss == 0 {
		return nil
	}
	return &Usage{CPUPercent: 100 * float64(after.cpu-before.cpu) / float64(elapsed), RSSBytes: after.rss, Shared: shared}
}

type processMonitor struct {
	latest atomic.Pointer[Usage]
}

func (m *processMonitor) run(ctx context.Context, shared bool) {
	prev := readProcess()
	for wait(ctx, time.Second) == nil {
		current := readProcess()
		m.latest.Store(utilization(prev, current, shared))
		prev = current
	}
}

// Resource readings follow the playhead. A completed run retains its last
// observation even as the live Prometheus endpoint continues to change.
func (g *gateway) sampleServices(x *run) {
	g.RLock()
	defer g.RUnlock()
	g.sampleLocked(x)
}

func (g *gateway) sampleLocked(x *run) {
	x.Lock()
	defer x.Unlock()
	if x.State != "idle" && x.State != "running" && x.State != "draining" {
		return
	}
	x.Workers = g.workers
	if g.monitor != nil {
		x.Gateway = g.monitor.latest.Load()
	}
	for i := range x.b.nodes {
		x.b.nodes[i].Usage = g.probes[i].usage
	}
}

func writeUsage(w io.Writer, name string, u *Usage) {
	if u == nil {
		return
	}
	fmt.Fprintf(w, "racelab_process_cpu_percent{service=%q} %.4f\nracelab_process_resident_bytes{service=%q} %d\n", name, u.CPUPercent, name, u.RSSBytes)
}
func (g *gateway) liveResources(w io.Writer) {
	g.RLock()
	workers, probes := g.workers, g.probes
	g.RUnlock()
	if workers != nil {
		fmt.Fprintf(w, "racelab_consumers_connected %d\nracelab_consumers_target %d\n", workers.Connected, workers.Target)
		if workers.Usage != nil && !workers.Usage.Shared {
			writeUsage(w, "worker", workers.Usage)
		}
	}
	if g.monitor != nil {
		current := g.monitor.latest.Load()
		if current != nil && current.Shared {
			writeUsage(w, "local", current)
		} else {
			writeUsage(w, "gateway", current)
		}
	}
	for i, p := range probes {
		if p.usage != nil && !p.usage.Shared {
			writeUsage(w, fmt.Sprintf("app-%02d", i+1), p.usage)
		}
	}
}
