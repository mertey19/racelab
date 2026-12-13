package main

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/gorilla/websocket"
	"github.com/redis/go-redis/v9"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestGatewayIntegration(t *testing.T) {
	db := testDB(t)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	app := application{db: db, name: "app-01"}
	appServer := httptest.NewServer(http.HandlerFunc(app.serve))
	defer appServer.Close()
	g := &gateway{ctx: ctx, db: db, urls: []string{appServer.URL}, client: appServer.Client()}
	g.probes[0].up = true
	gatewayServer := httptest.NewServer(g.routes())
	defer gatewayServer.Close()
	g.loopback = gatewayServer.URL
	send := func(path string, body any, want int) {
		payload, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.Post(gatewayServer.URL+"/api/v1/"+path, "application/json", bytes.NewReader(payload))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		if resp.StatusCode != want || resp.Header.Get("X-Request-ID") == "" {
			t.Fatalf("%s status %d", path, resp.StatusCode)
		}
	}
	send("experiments", map[string]int{"Total": 100001}, 400)
	send("experiments", map[string]string{"URL": "invalid"}, 400)
	send("reservations", input{}, 400)
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(gatewayServer.URL, "http")+"/ws/v1/metrics", nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	id := testRun(t, db, 3)
	cfg := defaults()
	cfg.Instances = 1
	cfg.Total = 60
	cfg.Stock = 3
	cfg.Target = 0
	if err = g.launch([]string{id}, []Config{cfg}); err != nil {
		t.Fatal(err)
	}
	if g.launch([]string{id}, []Config{cfg}) == nil {
		t.Fatal("admitted a second run")
	}
	if err := conn.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var frame Frame
	if err := conn.ReadJSON(&frame); err != nil || frame.ID != id {
		t.Fatal(frame.ID, err)
	}
	g.wg.Wait()
	frame = g.snapshot()
	if frame.State != "finished" || frame.Completed != 60 || frame.Confirmed != 3 || frame.Errors != 0 || frame.Nodes[0].Active != 0 {
		t.Fatalf("%s %d %d %d", frame.State, frame.Completed, frame.Confirmed, frame.Errors)
	}
	var saved Frame
	if err = db.QueryRow(ctx, "select frame from snapshots where id=$1 order by seq desc limit 1", id).Scan(&saved); err != nil || saved.Confirmed != frame.Confirmed || saved.Seq != frame.Seq {
		t.Fatal(err)
	}
	send("experiments/"+id+"/start", nil, 409)
}
func TestDuplicateDelivery(t *testing.T) {
	db := testDB(t)
	id := testRun(t, db, 2)
	job := order{ID: id, Key: "same"}
	if _, err := db.Exec(t.Context(), "insert into outbox(id,token,sent) values($1,$2,true)", id, job.Key); err != nil {
		t.Fatal(err)
	}
	// Model a crash after business commit but before acknowledging the message.
	if _, err := reserve(t.Context(), db, id, job.Key, "atomic", nil); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := process(t.Context(), db, job); err != nil {
			t.Fatal(err)
		}
	}
	counts, err := audit(t.Context(), db, id)
	if err != nil || counts.Confirmed != 1 || counts.Remaining != 1 || counts.Processed != 1 || counts.Pending != 0 {
		t.Fatal(counts, err)
	}
}
func TestCatalog(t *testing.T) {
	addr := os.Getenv("TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("TEST_REDIS_ADDR not set")
	}
	db := testDB(t)
	id := testRun(t, db, 1)
	if _, err := db.Exec(t.Context(), `update experiments set config='{"Name":"Test"}' where id=$1`, id); err != nil {
		t.Fatal(err)
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	defer cache.Close()
	app := application{db: db, cache: cache}
	req := request{ID: id, Cache: true, Read: true}
	for _, hit := range []bool{false, true, false} {
		outcome, err := app.catalog(t.Context(), req)
		if err != nil || outcome.Hit != hit {
			t.Fatal(outcome, err)
		}
		if hit {
			if err := cache.Del(t.Context(), "racelab:catalog:"+id).Err(); err != nil {
				t.Fatal(err)
			}
		}
	}
}
func TestConfig(t *testing.T) {
	cfg := defaults()
	if err := cfg.validate(); err != nil {
		t.Fatal(err)
	}
	for _, pattern := range []string{"constant", "ramp", "sine", "steps", "burst", "spike"} {
		cfg.Pattern = pattern
		for i := range 30 {
			if multiplier := cfg.factor(float64(i)); multiplier <= 0 || multiplier > 1 {
				t.Fatal(multiplier)
			}
		}
	}
	cfg.Users = limit() + 1
	if cfg.validate() == nil {
		t.Fatal("unbounded generator")
	}
}
