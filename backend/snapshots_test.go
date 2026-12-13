package main

import (
	"encoding/json"
	"math/rand/v2"
	"slices"
	"sync"
	"testing"
)

func frameWorkload() *run {
	c := defaults()
	c.Instances = 3
	x := newRun("benchmark", c, "local")
	rng := rand.New(rand.NewPCG(42, 7))
	for i := 0; i < 100000; i++ {
		v := rng.Float64() * 100
		x.samples = append(x.samples, v)
		n := &x.b.nodes[i%3]
		n.samples = append(n.samples, v)
	}
	x.Completed = len(x.samples)
	for i := 0; i < 64; i++ {
		x.log(Event{Node: "app-01", Kind: "http", Code: 200, Duration: x.samples[i], Message: "sold out", RequestID: "01234567-89ab-cdef-0123-456789abcdef"})
	}
	return x
}

func BenchmarkFrame(b *testing.B) {
	for _, kind := range []string{"unchanged", "fresh", "json"} {
		b.Run(kind, func(b *testing.B) {
			x := frameWorkload()
			f := x.frame()
			b.ReportAllocs()
			for i := 0; b.Loop(); i++ {
				if kind == "json" {
					data, err := json.Marshal(f)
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
						v := float64(i + j)
						x.samples = append(x.samples, v)
						n := &x.b.nodes[j]
						n.samples = append(n.samples, v)
					}
					x.Completed += 3
				}
				f = x.frame()
			}
		})
	}
}

func TestExactFrame(t *testing.T) {
	x := frameWorkload()
	original := slices.Clone(x.samples)
	reference := slices.Clone(original)
	slices.Sort(reference)
	var sum float64
	for _, v := range reference {
		sum += v
	}
	want := Distribution{sum / 100000, reference[49999], reference[94999], reference[98999]}
	first := x.frame()
	if first.Distribution != want || !slices.Equal(original, x.samples) {
		t.Fatal("inexact or mutated samples")
	}
	x.b.nodes[0].Healthy = true
	x.Completed++
	x.samples = append(x.samples, 1e8)
	x.b.nodes[0].samples = append(x.b.nodes[0].samples, 1e8)
	next := x.frame()
	if !next.Nodes[0].Healthy || next.Distribution != summarize(x.samples) || next.Nodes[0].Distribution != summarize(x.b.nodes[0].samples) || first.Nodes[0].Healthy {
		t.Fatal("stale or shared data")
	}
	x.b.nodes[0].Healthy = false
	if x.frame().Nodes[0].Healthy {
		t.Fatal("stale health with unchanged samples")
	}
}

func TestConcurrentFrames(t *testing.T) {
	x := newRun("concurrent", defaults(), "local")
	var readers sync.WaitGroup
	for range 4 {
		readers.Go(func() {
			for range 100 {
				f := x.frame()
				if f.Completed > 0 && f.Mean != float64(f.Completed+1)/2 {
					t.Errorf("inconsistent frame at %d", f.Completed)
					return
				}
			}
		})
	}
	for i := 1; i <= 500; i++ {
		x.Lock()
		x.samples = append(x.samples, float64(i))
		x.b.nodes[0].samples = append(x.b.nodes[0].samples, float64(i))
		x.Completed++
		x.Unlock()
	}
	readers.Wait()
}
