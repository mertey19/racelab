package main

import (
	"crypto/sha256"
	"encoding/binary"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
	"time"
)

type Distribution struct{ Mean, P50, P95, P99 float64 }

func summarize(samples []float64) Distribution {
	if len(samples) == 0 {
		return Distribution{}
	}
	sorted := slices.Clone(samples)
	sort.Float64s(sorted)
	var sum float64
	for _, v := range sorted {
		sum += v
	}
	at := func(p float64) float64 { return sorted[int(math.Ceil(float64(len(sorted))*p))-1] }
	return Distribution{sum / float64(len(sorted)), at(.5), at(.95), at(.99)}
}

type Node struct {
	Usage                                  *Usage `json:",omitempty"`
	Name                                   string
	Active, Total, Success, Failed, Weight int
	Healthy                                bool
	Distribution
	scores  int
	streak  int
	until   time.Time
	samples []float64
}

func (n *Node) available(now time.Time) bool { return n.Healthy && !now.Before(n.until) }
func (n *Node) finish(latency float64, failed bool) {
	n.Active--
	n.samples = append(n.samples, latency)
	if failed {
		n.Failed++
		n.streak++
		if n.streak >= 3 {
			n.until = time.Now().Add(2 * time.Second)
			n.streak = 0
		}
	} else {
		n.Success++
		n.streak = 0
	}
}

type probe struct {
	usage   *Usage
	up      bool
	pass    int
	checked time.Time
}

func (p *probe) update(ok bool) {
	p.checked = time.Now()
	if !ok {
		p.pass = 0
		p.up = false
		return
	}
	p.pass++
	p.up = p.pass >= 2
}

type balancer struct {
	nodes []Node
	next  int
	rng   *rand.Rand
}

func newBalancer(n int, seed int64, weights [3]int) balancer {
	b := balancer{rng: rand.New(rand.NewPCG(uint64(seed), 42))}
	for i := 0; i < n; i++ {
		b.nodes = append(b.nodes, Node{Name: "app-0" + string(rune('1'+i)), Weight: weights[i]})
	}
	return b
}
func hash(key string) uint64 { h := sha256.Sum256([]byte(key)); return binary.BigEndian.Uint64(h[:8]) }

// Caller holds the experiment lock until Active has been incremented.
func (b *balancer) pick(algorithm, key string) int {
	var ids []int
	now := time.Now()
	for i := range b.nodes {
		idx := (i + b.next) % len(b.nodes)
		if b.nodes[idx].available(now) {
			ids = append(ids, idx)
		}
	}
	if len(ids) == 0 {
		return -1
	}
	choice := ids[0]
	switch algorithm {
	case "random":
		choice = ids[b.rng.IntN(len(ids))]
	case "hash":
		// Rendezvous hashing gives each key a stable ranking across membership changes.
		for _, i := range ids[1:] {
			if hash(key+b.nodes[i].Name) > hash(key+b.nodes[choice].Name) {
				choice = i
			}
		}
	case "least":
		for _, i := range ids[1:] {
			if b.nodes[i].Active < b.nodes[choice].Active {
				choice = i
			}
		}
	case "weighted":
		total := 0
		for _, i := range ids {
			n := &b.nodes[i]
			total += n.Weight
			n.scores += n.Weight
			if n.scores > b.nodes[choice].scores {
				choice = i
			}
		}
		b.nodes[choice].scores -= total
	case "round":
	default:
		return -1
	}
	b.next = (choice + 1) % len(b.nodes)
	b.nodes[choice].Active++
	b.nodes[choice].Total++
	return choice
}
