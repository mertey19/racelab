package main

import (
	"encoding/json"
	"math/rand/v2"
	"slices"
	"sync"
	"testing"
)

func frameWorkload() *run {
	cfg := defaults()
	cfg.Instances = 3
	experiment := newRun("benchmark", cfg, "local")
	rng := rand.New(rand.NewPCG(42, 7))
	for i := 0; i < 100000; i++ {
		latency := rng.Float64() * 100
		experiment.samples = append(experiment.samples, latency)
		node := &experiment.balancer.nodes[i%3]
		node.samples = append(node.samples, latency)
	}
	experiment.Completed = len(experiment.samples)
	for i := 0; i < 64; i++ {
		experiment.log(Event{Node: "app-01", Kind: "http", Code: 200, Duration: experiment.samples[i], Message: "sold out", RequestID: "01234567-89ab-cdef-0123-456789abcdef"})
	}
	return experiment
}

func BenchmarkFrame(b *testing.B) {
	for _, kind := range []string{"unchanged", "fresh", "json"} {
		b.Run(kind, func(b *testing.B) {
			experiment := frameWorkload()
			frame := experiment.frame()
			b.ReportAllocs()
			for i := 0; b.Loop(); i++ {
				if kind == "json" {
					data, err := json.Marshal(frame)
					if err != nil {
						b.Fatal(err)
					}
					if i == 0 {
						b.ReportMetric(float64(len(data)), "bytes/frame")
					}
					continue
				}
				if kind == "fresh" {
					for j := 0; j < 3; j++ {
						latency := float64(i + j)
						experiment.samples = append(experiment.samples, latency)
						node := &experiment.balancer.nodes[j]
						node.samples = append(node.samples, latency)
					}
					experiment.Completed += 3
				}
				frame = experiment.frame()
			}
		})
	}
}

func TestExactFrame(t *testing.T) {
	experiment := frameWorkload()
	original := slices.Clone(experiment.samples)
	reference := slices.Clone(original)
	slices.Sort(reference)
	var sum float64
	for _, latency := range reference {
		sum += latency
	}
	want := Distribution{sum / 100000, reference[49999], reference[94999], reference[98999]}
	first := experiment.frame()
	if first.Distribution != want || !slices.Equal(original, experiment.samples) {
		t.Fatal("inexact or mutated samples")
	}
	experiment.balancer.nodes[0].Healthy = true
	experiment.Completed++
	experiment.samples = append(experiment.samples, 1e8)
	experiment.balancer.nodes[0].samples = append(experiment.balancer.nodes[0].samples, 1e8)
	next := experiment.frame()
	if !next.Nodes[0].Healthy || next.Distribution != summarize(experiment.samples) || next.Nodes[0].Distribution != summarize(experiment.balancer.nodes[0].samples) || first.Nodes[0].Healthy {
		t.Fatal("stale or shared data")
	}
	experiment.balancer.nodes[0].Healthy = false
	if experiment.frame().Nodes[0].Healthy {
		t.Fatal("stale health with unchanged samples")
	}
}

func TestConcurrentFrames(t *testing.T) {
	experiment := newRun("concurrent", defaults(), "local")
	var readers sync.WaitGroup
	for range 4 {
		readers.Go(func() {
			for range 100 {
				frame := experiment.frame()
				if frame.Completed > 0 && frame.Mean != float64(frame.Completed+1)/2 {
					t.Errorf("inconsistent frame at %d", frame.Completed)
					return
				}
			}
		})
	}
	for i := 1; i <= 500; i++ {
		experiment.Lock()
		experiment.samples = append(experiment.samples, float64(i))
		experiment.balancer.nodes[0].samples = append(experiment.balancer.nodes[0].samples, float64(i))
		experiment.Completed++
		experiment.Unlock()
	}
	readers.Wait()
}
