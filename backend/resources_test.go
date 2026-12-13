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
	usage := utilization(start, end, true)
	if usage == nil || usage.CPUPercent != 150 || usage.RSSBytes != 2048 || !usage.Shared {
		t.Fatal(usage)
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
	usage := &Usage{CPUPercent: 52, RSSBytes: 1024, Shared: true}
	monitor.latest.Store(usage)
	g := gateway{monitor: monitor, workers: &WorkerStats{Connected: 3, Target: 3, Usage: usage}}
	g.probes[0].usage = usage
	experiment := newRun("capture", defaults(), "")
	g.sampleServices(experiment)
	var metrics strings.Builder
	g.liveResources(&metrics)
	if output := metrics.String(); strings.Count(output, "racelab_process_cpu_percent") != 1 || !strings.Contains(output, "local") || !strings.Contains(output, "racelab_consumers_connected 3") {
		t.Fatal(output)
	}
	experiment.State = "finished"
	monitor.latest.Store(&Usage{CPUPercent: 1, RSSBytes: 128})
	g.probes[0].usage = nil
	g.sampleServices(experiment)
	frame := experiment.frame()
	if frame.Gateway != usage || frame.Workers.Usage != usage || frame.Nodes[0].Usage != usage {
		t.Fatal("lost final sample")
	}
}

func TestWorkerResources(t *testing.T) {
	db := sandboxDB(t)
	usage := Usage{CPUPercent: 23.75, RSSBytes: 32768}
	mustExec(t, db, `insert into worker_status (id,connected,target,max_consumers,resources)
        values('a',2,3,4,$1),('b',1,2,4,$1)`, usage)
	workers, err := workerSnapshot(t.Context(), db)
	if err != nil || workers == nil || workers.Usage == nil || workers.Usage.RSSBytes != 2*usage.RSSBytes || workers.Usage.CPUPercent != 47.5 {
		t.Fatal(workers, err)
	}
}
