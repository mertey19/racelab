package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"go.opentelemetry.io/otel/attribute"
	"io"
	"net/http"
	"time"
)

type request struct {
	ID, Key, Method, Fault string
	Delay                  int
	Cache, Read            bool
}
type application struct {
	db    *pgxpool.Pool
	cache *redis.Client
	name  string
}

func respond(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	report(json.NewEncoder(w).Encode(v))
}
func fail(w http.ResponseWriter, status int, e error) {
	respond(w, status, map[string]string{"error": e.Error()})
}
func decode(w http.ResponseWriter, r *http.Request, v any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return err
	}
	if err := d.Decode(new(json.RawMessage)); err != io.EOF {
		return errors.New("unexpected input")
	}
	return nil
}
func (a application) catalog(ctx context.Context, q request) (o Outcome, err error) {
	ctx = context.WithValue(ctx, measurement{}, &o)
	key := "racelab:catalog:" + q.ID
	if q.Cache && a.cache != nil && q.Fault != "redis" {
		o.Lookup = true
		t := time.Now()
		o.CacheStart = t
		c, s := span(ctx, "redis.get")
		_, e := a.cache.Get(c, key).Result()
		s.End()
		o.Cache = ms(t)
		if e == nil {
			o.Hit = true
			o.Status = "cache hit"
			return
		}
		if !errors.Is(e, redis.Nil) {
			report(e)
		}
	}
	t := time.Now()
	o.DBStart = t
	c, s := span(ctx, "postgres.catalog")
	var title string
	err = a.db.QueryRow(c, "select config->>'Name' from experiments where id=$1", q.ID).Scan(&title)
	s.End()
	o.DB = ms(t)
	if err == nil {
		if o.Lookup {
			t = time.Now()
			report(a.cache.Set(ctx, key, title, time.Minute).Err())
			o.Cache += ms(t)
		}
		o.Status = "catalog"
	}
	return
}
func (a application) serve(w http.ResponseWriter, r *http.Request) {
	ctx, s := span(extract(r), a.name)
	defer s.End()
	start := time.Now()
	var q request
	if e := decode(w, r, &q); e != nil {
		fail(w, 400, e)
		return
	}
	s.SetAttributes(attribute.String("experiment", q.ID), attribute.String("request.id", r.Header.Get("X-Request-ID")))
	if q.Fault == "latency" || q.Fault == "downstream" {
		if e := wait(ctx, time.Duration(q.Delay)*time.Millisecond); e != nil {
			fail(w, 504, e)
			return
		}
	}
	var o Outcome
	var e error
	if q.Read {
		o, e = a.catalog(ctx, q)
	} else {
		dbStart := time.Now()
		dbctx, ds := span(ctx, "postgres."+q.Method)
		if q.Fault == "database" {
			e = wait(dbctx, time.Duration(q.Delay)*time.Millisecond)
		}
		if e == nil {
			if q.Method == "queue" {
				h := http.Header{}
				inject(ctx, h)
				tag, err := a.db.Exec(context.WithValue(dbctx, measurement{}, &o), "insert into outbox(id,token,traceparent) values($1,$2,$3) on conflict do nothing", q.ID, q.Key, h.Get("traceparent"))
				e = err

				o.Status = "accepted"
				if tag.RowsAffected() == 0 {
					o.Status = "duplicate"
				}
			} else {
				o, e = reserve(dbctx, a.db, q.ID, q.Key, q.Method, nil)
			}
		}
		ds.End()
		o.DBStart = dbStart
		o.DB = ms(dbStart)
	}
	o.AppStart = start
	o.App = ms(start)
	if e != nil {
		s.RecordError(e)
		report(e)
		fail(w, 500, errors.New("database operation failed"))
		return
	}
	status := 200
	if o.Status == "accepted" {
		status = 202
	}
	respond(w, status, o)
}
