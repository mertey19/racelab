package main

import (
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"testing"
)

func TestLateSettlement(t *testing.T) {
	for _, state := range []string{"stopped", "failed", "interrupted"} {
		t.Run(state, func(t *testing.T) {
			db := sandboxDB(t)
			ctx := t.Context()
			c := defaults()
			c.Method = "queue"
			c.Stock = 1
			id := "late-" + state
			if err := create(ctx, db, id, c, c.Stock); err != nil {
				t.Fatal(err)
			}
			mustExec(t, db, "insert into outbox(id,token,sent) values($1,'one',true),($1,'two',true)", id)
			x := newRun(id, c, "test")
			x.State = state
			x.Error = "original reason"
			x.closed = true
			x.Completed = 2
			g := gateway{db: db, ctx: ctx, active: x}
			if err := g.record(ctx, x, state); err != nil {
				t.Fatal(err)
			}
			// Simulate a worker crash after the reservation commits, before its ACK.
			if _, err := reserve(ctx, db, id, "one", "atomic", nil); err != nil {
				t.Fatal(err)
			}
			for _, token := range []string{"one", "one", "two"} {
				if err := process(ctx, db, order{ID: id, Key: token}); err != nil {
					t.Fatal(err)
				}
			}
			for range 2 {
				if err := g.settlePending(ctx); err != nil {
					t.Fatal(err)
				}
			}
			var stored Frame
			if err := db.QueryRow(ctx, "select result from experiments where id=$1", id).Scan(&stored); err != nil {
				t.Fatal(err)
			}
			if stored.State != state || stored.Error != "original reason" || stored.Pending != 0 || stored.Processed != 2 || stored.Confirmed != 1 || stored.Rejected != 1 || stored.Duplicates != 0 || stored.Seq != 2 {
				t.Fatalf("stale report: state %s, pending %d, processed %d, confirmed %d, rejected %d, seq %d", stored.State, stored.Pending, stored.Processed, stored.Confirmed, stored.Rejected, stored.Seq)
			}
			checkReports(t, &g, stored)
		})
	}
}

func checkReports(t *testing.T, g *gateway, want Frame) {
	t.Helper()
	read := func(path string, to any) {
		t.Helper()
		w := httptest.NewRecorder()
		g.routes().ServeHTTP(w, httptest.NewRequest("GET", "/api/v1/"+path, nil))
		if err := json.Unmarshal(w.Body.Bytes(), to); err != nil || w.Code != 200 {
			t.Fatal(path, w.Code, err)
		}
	}
	var replay []Frame
	var details, live Frame
	var history []struct{ Result Frame }
	read("experiments/"+want.ID+"/replay", &replay)
	read("experiments/"+want.ID, &details)
	read("metrics", &live)
	read("experiments", &history)
	if len(replay) == 0 || len(history) == 0 {
		t.Fatal("missing final report")
	}
	for name, f := range map[string]Frame{"replay": replay[len(replay)-1], "live": live, "details": details, "history": history[0].Result} {
		if f.Seq != want.Seq || f.State != want.State || f.Completed != want.Completed || !reflect.DeepEqual(f.Audit, want.Audit) || f.Rejected != want.Rejected {
			t.Fatalf("stale %s: %+v", name, f.Audit)
		}
	}
}

func TestRetentionProtectsUnreportedOrders(t *testing.T) {
	db := sandboxDB(t)
	for _, id := range []string{"pending", "new"} {
		c := defaults()
		c.Method = "queue"
		if err := create(t.Context(), db, id, c, 10); err != nil {
			t.Fatal(err)
		}
		mustExec(t, db, "update experiments set state='stopped',result=jsonb_build_object('Pending', case when id='pending' then 1 else 0 end) where id=$1", id)
	}
	mustExec(t, db, "update experiments set created=now()-interval '2 hours' where id='pending'")
	mustExec(t, db, "insert into outbox(id,token,sent,outcome) values('pending','a',true,'confirmed')")
	if err := pruneHistory(t.Context(), db, 1); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := db.QueryRow(t.Context(), "select count(*) from experiments").Scan(&n); err != nil || n != 2 {
		t.Fatal("pruned unreported order", n, err)
	}
}
