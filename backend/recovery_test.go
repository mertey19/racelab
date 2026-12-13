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
	p := testDB(t)
	schema := pgx.Identifier{"lab_" + uuid.NewString()}.Sanitize()
	if _, err := p.Exec(t.Context(), "create schema "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, err := p.Exec(context.Background(), "drop schema "+schema+" cascade"); err != nil {
			t.Error(err)
		}
	})
	cfg := p.Config()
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
func mustExec(t *testing.T, p *pgxpool.Pool, q string, args ...any) {
	t.Helper()
	if _, err := p.Exec(t.Context(), q, args...); err != nil {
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
	var n int
	if err := db.QueryRow(ctx, "select count(*) from experiments where state='ready'").Scan(&n); err != nil || n != 1 {
		t.Fatal(n, err)
	}
	load := func(id string) Frame {
		var f Frame
		err := db.QueryRow(ctx, `select result from experiments e where id=$1 and pause_until is null
           and state='interrupted' and result=(select frame from snapshots where id=e.id order by seq desc limit 1)`, id).Scan(&f)
		if err != nil {
			t.Fatal(err)
		}
		return f
	}
	if f := load("early"); f.Seq != 1 || len(f.Nodes) != 3 || f.Remaining != 10 || f.Completed != 0 {
		t.Fatal(f)
	}
	if f := load("late"); f.Seq != 9 || f.Completed != 31 || f.Pending != 1 || f.Confirmed != 1 || f.Remaining != 9 || f.Nodes[0].Active != 0 || f.Fault != "" {
		t.Fatal(f)
	}
	mustExec(t, db, "update outbox set outcome='confirmed',finished=now(),sent=true where id='late'")
	for range 2 {
		if err := (&gateway{db: db}).settlePending(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if f := load("late"); f.Seq != 10 || f.Pending != 0 || f.Processed != 1 || f.Completed != 31 || f.Confirmed != 1 {
		t.Fatal(f)
	}
}
