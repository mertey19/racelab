package main

import (
	"context"
	"fmt"
	"github.com/jackc/pgx/v5/pgxpool"
	"os"
	"sync"
	"testing"
	"time"
)

func testDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set TEST_DATABASE_URL for PostgreSQL tests")
	}
	p, err := database(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}
func testRun(t *testing.T, p *pgxpool.Pool, n int) string {
	id := fmt.Sprint(time.Now().UnixNano())
	if err := create(t.Context(), p, id, map[string]int{"Stock": n}, n); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"reservations", "outbox", "snapshots", "ticket_inventory", "experiments"} {
			if _, e := p.Exec(context.Background(), "delete from "+table+" where id=$1", id); e != nil {
				t.Error(e)
			}
		}
	})
	return id
}
func TestConcurrent(t *testing.T) {
	for _, method := range []string{"atomic", "pessimistic", "optimistic", "queue"} {
		t.Run(method, func(t *testing.T) {
			p := testDB(t)
			id := testRun(t, p, 10)
			var wg sync.WaitGroup
			for i := range 100 {
				wg.Go(func() {
					_, err := reserve(t.Context(), p, id, fmt.Sprint(i%25), method, nil)
					if err != nil {
						t.Error(err)
					}
				})
			}
			wg.Wait()
			a, err := audit(t.Context(), p, id)
			if err != nil || a.Remaining < 0 || a.Confirmed != 10 || a.Duplicates != 0 || a.Remaining+a.Confirmed != 10 {
				t.Fatal(a, err)
			}
		})
	}
}
func TestBarrier(t *testing.T) {
	p := testDB(t)
	id := testRun(t, p, 1)
	var events []string
	if err := demonstrate(t.Context(), p, id, func(s string) { events = append(events, s) }); err != nil || len(events) != 5 {
		t.Fatal(err, events)
	}
	t.Log(events)
}
func TestCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if wait(ctx, time.Hour) == nil {
		t.Fatal("ignored cancellation")
	}
	if _, err := reserve(ctx, nil, "x", "", "atomic", nil); err == nil {
		t.Fatal("empty key")
	}
}
func TestRollback(t *testing.T) {
	p := testDB(t)
	id := testRun(t, p, 2)
	if _, e := reserve(t.Context(), p, id, "one", "invalid", nil); e == nil {
		t.Fatal("expected rollback")
	}
	for range 2 {
		if _, e := reserve(t.Context(), p, id, "one", "atomic", nil); e != nil {
			t.Fatal(e)
		}
	}
	a, e := audit(t.Context(), p, id)
	if e != nil || a.Confirmed != 1 || a.Remaining != 1 {
		t.Fatal(a, e)
	}
}
