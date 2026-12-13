package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"go.uber.org/goleak"
)

func TestStopDuringDrain(t *testing.T) {
	db := sandboxDB(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	c := defaults()
	c.Method = "queue"
	c.Total, c.Stock, c.Instances, c.Target = 1, 1, 1, 0
	c.External = true
	if err := create(ctx, db, "drain", c, c.Stock); err != nil {
		t.Fatal(err)
	}
	app := application{db: db, name: "app-01"}
	srv := httptest.NewServer(http.HandlerFunc(app.serve))
	defer srv.Close()
	g := gateway{db: db, ctx: ctx, urls: []string{srv.URL}, client: srv.Client(), queue: true}
	g.probes[0].up = true
	var wins atomic.Int32
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			if g.launch([]string{"drain"}, []Config{c}) == nil {
				wins.Add(1)
			}
		})
	}
	group.Wait()
	if wins.Load() != 1 {
		t.Fatal(wins.Load(), "starts accepted")
	}
	route := g.routes()
	send := func(path, body string, status int) {
		t.Helper()
		res := httptest.NewRecorder()
		route.ServeHTTP(res, httptest.NewRequest("POST", "/api/v1/"+path, strings.NewReader(body)))
		if res.Code != status {
			t.Fatal(res.Code, res.Body.String())
		}
	}
	send("reservations", `{"ID":"drain","Key":"accepted"}`, 202)
	deadline := time.Now().Add(3 * time.Second)
	for g.snapshot().State != "draining" {
		if time.Now().After(deadline) {
			t.Fatal("no drain phase")
		}
		time.Sleep(10 * time.Millisecond)
	}
	send("experiments/drain/stop", "", 202)
	g.wg.Wait()
	before := g.snapshot()
	if before.State != "stopped" || before.Pending != 1 || before.Confirmed != 0 {
		t.Fatal(before.State, before.Audit)
	}
	if err := process(ctx, db, order{ID: "drain", Key: "accepted"}); err != nil {
		t.Fatal(err)
	}
	if err := g.settlePending(ctx); err != nil {
		t.Fatal(err)
	}
	after := g.snapshot()
	if after.State != "stopped" || after.Pending != 0 || after.Confirmed != 1 || after.Completed != before.Completed || after.Elapsed != before.Elapsed {
		t.Fatal(after.State, after.Audit)
	}
	checkReports(t, &g, after)
	if g.launch([]string{"drain"}, []Config{c}) == nil {
		g.wg.Wait()
		t.Fatal("reclaimed a terminal experiment")
	}
}

func TestCancelledReservationReleasesPool(t *testing.T) {
	db := sandboxDB(t)
	ctx := t.Context()
	id := testRun(t, db, 2)
	tx, err := db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	if _, err := tx.Exec(ctx, "select stock from ticket_inventory where id=$1 for update", id); err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"atomic", "optimistic", "pessimistic", "queue"} {
		deadline, stop := context.WithTimeout(ctx, 120*time.Millisecond)
		_, err := reserve(deadline, db, id, method, method, nil)
		stop()
		if err == nil {
			t.Fatal("expected cancellation", method)
		}
	}
	if err := tx.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	limit := time.Now().Add(3 * time.Second)
	for db.Stat().AcquiredConns() != 0 && time.Now().Before(limit) {
		time.Sleep(10 * time.Millisecond)
	}
	if db.Stat().AcquiredConns() != 0 {
		t.Fatal("connections still held")
	}
	a, err := audit(ctx, db, id)
	if err != nil || a.Confirmed != 0 || a.Remaining != 2 {
		t.Fatal(a, err)
	}
	if o, err := reserve(ctx, db, id, "atomic", "atomic", nil); err != nil || o.Status != "confirmed" {
		t.Fatal(o, err)
	}
}

func TestRecoveryRequiresTargetSuccess(t *testing.T) {
	var status atomic.Int32
	status.Store(200)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(int(status.Load()))
		if err := json.NewEncoder(w).Encode(Outcome{Status: "confirmed"}); err != nil {
			t.Error(err)
		}
	}))
	defer s.Close()
	g := gateway{urls: []string{s.URL, s.URL}, client: s.Client()}
	cfg := defaults()
	cfg.Instances = 2
	x := newRun("recovery", cfg, "test")
	x.health([3]bool{true, true})
	x.recovering = 1
	x.recoveredAt = time.Now()
	for i, code := range []int32{200, 503, 200, 200} {
		status.Store(code)
		g.dispatch(t.Context(), x, "key", "request", false)
		if i < 3 && x.RecoveryMS != nil {
			t.Fatal("false recovery", i)
		}
	}
	if x.RecoveryMS == nil || x.RecoveryNode != "app-02" || x.RecoveryCode != 200 || x.RecoveryStarted == nil {
		t.Fatal("missing successful response")
	}
}
func TestStreamShutdown(t *testing.T) {
	defer goleak.VerifyNone(t, goleak.IgnoreCurrent())
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	g := gateway{ctx: ctx}
	s := httptest.NewServer(g.routes())
	defer s.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(s.URL, "http")+"/ws/v1/metrics", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	stop()
	if err := conn.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := conn.ReadMessage(); err == nil || strings.Contains(err.Error(), "timeout") {
		t.Fatal("socket stayed open", err)
	}
}

func TestGatewayShutdownPreservesOrders(t *testing.T) {
	db := sandboxDB(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	c := defaults()
	c.External = true
	c.Method = "queue"
	c.Stock = 1
	c.Seconds = 120
	g := gateway{db: db, ctx: ctx, queue: true}
	id, err := g.prepare(ctx, c)
	if err != nil {
		t.Fatal(err)
	}
	if err := g.launch([]string{id}, []Config{c}); err != nil {
		t.Fatal(err)
	}
	mustExec(t, db, "insert into outbox(id,token,sent) values($1,'first',true),($1,'last',true)", id)
	cancel()
	done := make(chan struct{})
	go func() { g.wg.Wait(); close(done) }()
	select {
	case <-time.After(5 * time.Second):
		t.Fatal("shutdown stalled")
	case <-done:
	}
	if f := g.snapshot(); f.State != "stopped" || f.Pending != 2 {
		t.Fatal(f.State, f.Audit)
	}
	if err := g.launch([]string{id}, []Config{c}); err == nil {
		t.Fatal("launch after shutdown")
	}
	stoppedSeq := g.snapshot().Seq
	// Each delivery can finish in a different reconciliation interval.
	for i, token := range []string{"first", "last"} {
		if err := process(t.Context(), db, order{ID: id, Key: token}); err != nil {
			t.Fatal(err)
		}
		var reconcilers sync.WaitGroup
		for range 3 {
			reconcilers.Go(func() {
				if err := g.settlePending(t.Context()); err != nil {
					t.Error(err)
				}
			})
		}
		reconcilers.Wait()
		f := g.snapshot()
		if f.State != "stopped" || f.Pending != 1-i || f.Processed != i+1 || f.Confirmed != 1 || f.Rejected != i || f.Seq != stoppedSeq+i+1 {
			t.Fatal(f.State, f.Audit, f.Seq)
		}
		checkReports(t, &g, f)
	}
}

func TestComparisonOrderAndInventory(t *testing.T) {
	db := sandboxDB(t)
	app := application{db: db, name: "app-01"}
	server := httptest.NewServer(http.HandlerFunc(app.serve))
	defer server.Close()
	g := gateway{ctx: t.Context(), db: db, urls: []string{server.URL}, client: server.Client()}
	g.probes[0].up = true
	gatewayServer := httptest.NewServer(g.routes())
	defer gatewayServer.Close()
	g.loopback = gatewayServer.URL
	a := defaults()
	a.Instances, a.Target, a.Total, a.Stock, a.Repeat, a.Users = 1, 0, 2, 1, 2, 1
	a.Variant = "A"
	b := a
	b.Variant, b.Method = "B", "pessimistic"
	body, err := json.Marshal([]Config{a, b})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ query, order string }{{"", "ABAB"}, {"?order=balanced", "ABBA"}} {
		w := httptest.NewRecorder()
		g.routes().ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/benchmarks"+tc.query, bytes.NewReader(body)))
		g.wg.Wait()
		var batch struct {
			Group string
			IDs   []string
		}
		if w.Code != 202 || json.Unmarshal(w.Body.Bytes(), &batch) != nil || batch.Group == "" || len(batch.IDs) != 4 {
			t.Fatal(w.Code, w.Body.String())
		}
		for i, id := range batch.IDs {
			var f Frame
			if err := db.QueryRow(t.Context(), "select result from experiments where id=$1", id).Scan(&f); err != nil {
				t.Fatal(err)
			}
			if f.State != "finished" || f.Config.Variant != tc.order[i:i+1] || f.Config.Group != batch.Group || f.Config.Seed != a.Seed || f.Completed != 2 || f.Errors != 0 || f.Confirmed != 1 || f.Remaining != 0 || f.Oversold != 0 {
				t.Fatalf("trial %d in %s: %s %s, audit %+v", i, tc.order, f.State, f.Config.Variant, f.Audit)
			}
		}
	}
}
