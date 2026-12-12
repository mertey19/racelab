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
	p := testDB(t)
	ctx, stop := context.WithCancel(t.Context())
	defer stop()
	app := application{db: p, name: "app-01"}
	srv := httptest.NewServer(http.HandlerFunc(app.serve))
	defer srv.Close()
	g := &gateway{ctx: ctx, db: p, urls: []string{srv.URL}, client: srv.Client()}
	g.probes[0].up = true
	gw := httptest.NewServer(g.routes())
	defer gw.Close()
	g.loopback = gw.URL
	send := func(path string, body any, want int) {
		b, e := json.Marshal(body)
		if e != nil {
			t.Fatal(e)
		}
		r, e := http.Post(gw.URL+"/api/v1/"+path, "application/json", bytes.NewReader(b))
		if e != nil {
			t.Fatal(e)
		}
		defer r.Body.Close()
		if r.StatusCode != want || r.Header.Get("X-Request-ID") == "" {
			t.Fatalf("%s status %d", path, r.StatusCode)
		}
	}
	send("experiments", map[string]int{"Total": 100001}, 400)
	send("experiments", map[string]string{"URL": "invalid"}, 400)
	send("reservations", input{}, 400)
	conn, _, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(gw.URL, "http")+"/ws/v1/metrics", nil)
	if e != nil {
		t.Fatal(e)
	}
	defer conn.Close()
	id := testRun(t, p, 3)
	c := defaults()
	c.Instances = 1
	c.Total = 60
	c.Stock = 3
	c.Target = 0
	if e = g.launch([]string{id}, []Config{c}); e != nil {
		t.Fatal(e)
	}
	if g.launch([]string{id}, []Config{c}) == nil {
		t.Fatal("admitted a second run")
	}
	if err := conn.SetReadDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	var f Frame
	if err := conn.ReadJSON(&f); err != nil || f.ID != id {
		t.Fatal(f.ID, err)
	}
	g.wg.Wait()
	f = g.snapshot()
	if f.State != "finished" || f.Completed != 60 || f.Confirmed != 3 || f.Errors != 0 || f.Nodes[0].Active != 0 {
		t.Fatalf("%s %d %d %d", f.State, f.Completed, f.Confirmed, f.Errors)
	}
	var saved Frame
	if e = p.QueryRow(ctx, "select frame from snapshots where id=$1 order by seq desc limit 1", id).Scan(&saved); e != nil || saved.Confirmed != f.Confirmed || saved.Seq != f.Seq {
		t.Fatal(e)
	}
	send("experiments/"+id+"/start", nil, 409)
}
func TestDuplicateDelivery(t *testing.T) {
	p := testDB(t)
	id := testRun(t, p, 2)
	o := order{ID: id, Key: "same"}
	if _, e := p.Exec(t.Context(), "insert into outbox(id,token,sent) values($1,$2,true)", id, o.Key); e != nil {
		t.Fatal(e)
	}
	// Model a crash after business commit but before acknowledging the message.
	if _, e := reserve(t.Context(), p, id, o.Key, "atomic", nil); e != nil {
		t.Fatal(e)
	}
	for range 2 {
		if e := process(t.Context(), p, o); e != nil {
			t.Fatal(e)
		}
	}
	a, e := audit(t.Context(), p, id)
	if e != nil || a.Confirmed != 1 || a.Remaining != 1 || a.Processed != 1 || a.Pending != 0 {
		t.Fatal(a, e)
	}
}
func TestCatalog(t *testing.T) {
	addr := os.Getenv("TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("TEST_REDIS_ADDR not set")
	}
	p := testDB(t)
	id := testRun(t, p, 1)
	if _, e := p.Exec(t.Context(), `update experiments set config='{"Name":"Test"}' where id=$1`, id); e != nil {
		t.Fatal(e)
	}
	cache := redis.NewClient(&redis.Options{Addr: addr})
	defer cache.Close()
	app := application{db: p, cache: cache}
	q := request{ID: id, Cache: true, Read: true}
	for _, hit := range []bool{false, true, false} {
		o, e := app.catalog(t.Context(), q)
		if e != nil || o.Hit != hit {
			t.Fatal(o, e)
		}
		if hit {
			if err := cache.Del(t.Context(), "racelab:catalog:"+id).Err(); err != nil {
				t.Fatal(err)
			}
		}
	}
}
func TestConfig(t *testing.T) {
	c := defaults()
	if err := c.validate(); err != nil {
		t.Fatal(err)
	}
	for _, pattern := range []string{"constant", "ramp", "sine", "steps", "burst", "spike"} {
		c.Pattern = pattern
		for i := range 30 {
			if v := c.factor(float64(i)); v <= 0 || v > 1 {
				t.Fatal(v)
			}
		}
	}
	c.Users = limit() + 1
	if c.validate() == nil {
		t.Fatal("unbounded generator")
	}
}
