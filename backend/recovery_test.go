package main

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// History maintenance tests must never operate on a developer's existing runs.
func sandboxDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	baseDB := testDB(t)
	schema := pgx.Identifier{"lab_" + uuid.NewString()}.Sanitize()
	if _, err := baseDB.Exec(t.Context(), "create schema "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := baseDB.Exec(context.Background(), "drop schema "+schema+" cascade"); err != nil {
			t.Error(err)
		}
	})
	cfg := baseDB.Config()
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	db, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, err := migrations.ReadDir("migrations")
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		sql, err := migrations.ReadFile("migrations/" + file.Name())
		if err != nil {
			t.Fatal(err)
		}
		if _, err = db.Exec(t.Context(), string(sql)); err != nil {
			t.Fatal(err)
		}
	}
	return db
}
func mustExec(t *testing.T, db *pgxpool.Pool, query string, args ...any) {
	t.Helper()
	if _, err := db.Exec(t.Context(), query, args...); err != nil {
		t.Fatal(err)
	}
}

func TestGatewayOwnership(t *testing.T) {
	db := sandboxDB(t)
	conn, err := claimController(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(context.Background())
	if other, err := claimController(t.Context(), db); err == nil {
		other.Close(context.Background())
		t.Fatal("second controller acquired a live lab")
	}
	if err := conn.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	next, err := claimController(t.Context(), db)
	if err != nil {
		t.Fatal(err)
	}
	next.Close(context.Background())
}
func TestRecoveryAndLateSettlement(t *testing.T) {
	db := sandboxDB(t)
	ctx := t.Context()
	cfg := defaults()
	cfg.Method = "queue"
	for _, id := range []string{"early", "late", "ready"} {
		if err := create(ctx, db, id, cfg, cfg.Stock); err != nil {
			t.Fatal(err)
		}
	}
	mustExec(t, db, "update experiments set state='running',pause_until=now()+interval '1 minute' where id<>'ready'")
	mustExec(t, db, "insert into outbox(id,token) values('late','order')")
	mustExec(t, db, "insert into snapshots values ('late',8,$1)", Frame{ID: "late", Seq: 8, Started: time.Now(), Completed: 31, Nodes: []Node{{Name: "app-01", Active: 1}}, Fault: "pause"})
	if _, err := reserve(ctx, db, "late", "order", "atomic", nil); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := recoverRuns(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	var readyCount int
	if err := db.QueryRow(ctx, "select count(*) from experiments where state='ready'").Scan(&readyCount); err != nil || readyCount != 1 {
		t.Fatal(readyCount, err)
	}
	load := func(id string) Frame {
		var frame Frame
		err := db.QueryRow(ctx, `select result from experiments e where id=$1 and pause_until is null
           and state='interrupted' and result=(select frame from snapshots where id=e.id order by seq desc limit 1)`, id).Scan(&frame)
		if err != nil {
			t.Fatal(err)
		}
		return frame
	}
	if frame := load("early"); frame.Seq != 1 || len(frame.Nodes) != 3 || frame.Remaining != 10 || frame.Completed != 0 {
		t.Fatal(frame)
	}
	if frame := load("late"); frame.Seq != 9 || frame.Completed != 31 || frame.Pending != 1 || frame.Confirmed != 1 || frame.Remaining != 9 || frame.Nodes[0].Active != 0 || frame.Fault != "" {
		t.Fatal(frame)
	}
	mustExec(t, db, "update outbox set outcome='confirmed',finished=now(),sent=true where id='late'")
	for range 2 {
		if err := (&gateway{db: db}).settlePending(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if frame := load("late"); frame.Seq != 10 || frame.Pending != 0 || frame.Processed != 1 || frame.Completed != 31 || frame.Confirmed != 1 {
		t.Fatal(frame)
	}
}
