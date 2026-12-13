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
	db, err := database(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}
func testRun(t *testing.T, db *pgxpool.Pool, stock int) string {
	id := fmt.Sprint(time.Now().UnixNano())
	if err := create(t.Context(), db, id, map[string]int{"Stock": stock}, stock); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, table := range []string{"reservations", "outbox", "snapshots", "ticket_inventory", "experiments"} {
			if _, err := db.Exec(context.Background(), "delete from "+table+" where id=$1", id); err != nil {
				t.Error(err)
			}
		}
	})
	return id
}
func TestConcurrent(t *testing.T) {
	for _, method := range []string{"atomic", "pessimistic", "optimistic", "queue"} {
		t.Run(method, func(t *testing.T) {
			db := testDB(t)
			id := testRun(t, db, 10)
			var wg sync.WaitGroup
			for i := range 100 {
				wg.Go(func() {
					_, err := reserve(t.Context(), db, id, fmt.Sprint(i%25), method, nil)
					if err != nil {
						t.Error(err)
					}
				})
			}
			wg.Wait()
			counts, err := audit(t.Context(), db, id)
			if err != nil || counts.Remaining < 0 || counts.Confirmed != 10 || counts.Duplicates != 0 || counts.Remaining+counts.Confirmed != 10 {
				t.Fatal(counts, err)
			}
		})
	}
}
func TestBarrier(t *testing.T) {
	db := testDB(t)
	id := testRun(t, db, 1)
	var events []string
	if err := demonstrate(t.Context(), db, id, func(s string) { events = append(events, s) }); err != nil || len(events) != 5 {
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
	db := testDB(t)
	id := testRun(t, db, 2)
	if _, err := reserve(t.Context(), db, id, "one", "invalid", nil); err == nil {
		t.Fatal("expected rollback")
	}
	for range 2 {
		if _, err := reserve(t.Context(), db, id, "one", "atomic", nil); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := audit(t.Context(), db, id)
	if err != nil || counts.Confirmed != 1 || counts.Remaining != 1 {
		t.Fatal(counts, err)
	}
}
