package main

import (
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestProcessReadings(t *testing.T) {
	start := processSample{at: time.Now(), rss: 1024}
	end := processSample{at: start.at.Add(time.Second), cpu: 1500 * time.Millisecond, rss: 2048}
	u := utilization(start, end, true)
	if u == nil || u.CPUPercent != 150 || u.RSSBytes != 2048 || !u.Shared {
		t.Fatal(u)
	}
	if utilization(start, start, false) != nil || utilization(end, start, false) != nil || utilization(processSample{}, end, false) != nil {
		t.Fatal("invented usage")
	}
	if runtime.GOOS == "windows" || runtime.GOOS == "linux" {
		if sample := readProcess(); sample.rss == 0 || sample.at.IsZero() {
			t.Fatal(sample)
		}
	}
}

func TestMetricsAndReplay(t *testing.T) {
	monitor := &processMonitor{}
	u := &Usage{CPUPercent: 52, RSSBytes: 1024, Shared: true}
	monitor.latest.Store(u)
	g := gateway{monitor: monitor, workers: &WorkerStats{Connected: 3, Target: 3, Usage: u}}
	g.probes[0].usage = u
	x := newRun("capture", defaults(), "")
	g.sampleServices(x)
	var metrics strings.Builder
	g.liveResources(&metrics)
	if s := metrics.String(); strings.Count(s, "racelab_process_cpu_percent") != 1 || !strings.Contains(s, "local") || !strings.Contains(s, "racelab_consumers_connected 3") {
		t.Fatal(s)
	}
	x.State = "finished"
	monitor.latest.Store(&Usage{CPUPercent: 1, RSSBytes: 128})
	g.probes[0].usage = nil
	g.sampleServices(x)
	f := x.frame()
	if f.Gateway != u || f.Workers.Usage != u || f.Nodes[0].Usage != u {
		t.Fatal("lost final sample")
	}
}

func TestWorkerResources(t *testing.T) {
	db := sandboxDB(t)
	u := Usage{CPUPercent: 23.75, RSSBytes: 32768}
	mustExec(t, db, `insert into worker_status (id,connected,target,max_consumers,resources)
        values('a',2,3,4,$1),('b',1,2,4,$1)`, u)
	w, err := workerSnapshot(t.Context(), db)
	if err != nil || w == nil || w.Usage == nil || w.Usage.RSSBytes != 2*u.RSSBytes || w.Usage.CPUPercent != 47.5 {
		t.Fatal(w, err)
	}
}
