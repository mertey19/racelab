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
	cfg := defaults()
	cfg.Seconds = 300
	cfg.Total = 100000
	finish := make(chan error, 1)
	go func() { finish <- g.generate(ctx, newRun("cancel", cfg, "test")) }()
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
	experiment := newRun("counters", defaults(), "test")
	experiment.health([3]bool{true, true, true})
	for range 100 {
		experiment.pending.Go(func() {
			experiment.Lock()
			nodeIndex := experiment.balancer.pick("least", "key")
			experiment.Unlock()
			experiment.Lock()
			experiment.balancer.nodes[nodeIndex].finish(10, false)
			experiment.Unlock()
		})
	}
	experiment.pending.Wait()
	count := 0
	for _, node := range experiment.frame().Nodes {
		if node.Active != 0 || node.Success != node.Total {
			t.Fatal(node)
		}
		count += node.Total
	}
	if count != 100 {
		t.Fatal(count)
	}
}
