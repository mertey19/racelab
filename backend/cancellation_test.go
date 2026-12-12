package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"go.uber.org/goleak"
)

func TestGeneratorStopsInflight(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreCurrent())
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	entered := make(chan struct{}, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case entered <- struct{}{}:
		default:
		}
		select {
		case <-ctx.Done():
		case <-r.Context().Done():
		}
	}))
	defer server.Close()
	g := gateway{loopback: server.URL, client: server.Client()}
	c := defaults()
	c.Seconds = 300
	c.Total = 100000
	finish := make(chan error, 1)
	go func() { finish <- g.generate(ctx, newRun("cancel", c, "test")) }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		cancel()
		t.Fatal("no traffic")
	}
	cancel()
	select {
	case err := <-finish:
		if err != context.Canceled {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("goroutines failed to stop")
	}
}
func TestConcurrentCounters(t *testing.T) {
	x := newRun("counters", defaults(), "test")
	x.health([3]bool{true, true, true})
	for range 100 {
		x.pending.Go(func() {
			x.Lock()
			id := x.b.pick("least", "key")
			x.Unlock()
			x.Lock()
			x.b.nodes[id].finish(10, false)
			x.Unlock()
		})
	}
	x.pending.Wait()
	count := 0
	for _, n := range x.frame().Nodes {
		if n.Active != 0 || n.Success != n.Total {
			t.Fatal(n)
		}
		count += n.Total
	}
	if count != 100 {
		t.Fatal(count)
	}
}
