package main

import (
	"reflect"
	"testing"
	"time"
)

func TestPolicies(t *testing.T) {
	for _, policy := range []string{"round", "least", "random", "weighted", "hash"} {
		t.Run(policy, func(t *testing.T) {
			b := newBalancer(3, 123, [3]int{3, 2, 1})
			for i := range b.nodes {
				b.nodes[i].Healthy = true
			}
			counts := []int{0, 0, 0}
			for i := range 60 {
				j := b.pick(policy, "key")
				counts[j]++
				if policy == "least" && i == 0 {
					b.nodes[j].Active = 100
				}
			}
			switch policy {
			case "round":
				if !reflect.DeepEqual(counts, []int{20, 20, 20}) {
					t.Fatal(counts)
				}
			case "least":
				if counts[0] != 1 {
					t.Fatal(counts)
				}
			case "random":
				if counts[0]*counts[1]*counts[2] == 0 {
					t.Fatal(counts)
				}
			case "weighted":
				if !reflect.DeepEqual(counts, []int{30, 20, 10}) {
					t.Fatal(counts)
				}
			case "hash":
				if counts[0] != 60 && counts[1] != 60 && counts[2] != 60 {
					t.Fatal(counts)
				}
			}
			b.nodes[0].Healthy = false
			for range 100 {
				if b.pick(policy, "key") == 0 {
					t.Fatal("down node selected")
				}
			}
		})
	}
}
func TestProbeAndBreaker(t *testing.T) {
	var h probe
	h.update(true)
	if h.up {
		t.Fatal()
	}
	h.update(true)
	if !h.up {
		t.Fatal()
	}
	h.update(false)
	if h.up {
		t.Fatal()
	}
	n := Node{Active: 3, Healthy: true}
	for range 3 {
		n.finish(12, true)
	}
	if n.available(time.Now()) || !n.available(time.Now().Add(3*time.Second)) {
		t.Fatal(n)
	}
}
func TestQuantiles(t *testing.T) {
	if s := summarize([]float64{4, 1, 3, 2}); s.P50 != 2 || s.P99 != 4 || s.Mean != 2.5 {
		t.Fatal(s)
	}
}
