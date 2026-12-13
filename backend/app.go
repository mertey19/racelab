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

func respond(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	report(json.NewEncoder(w).Encode(body))
}
func fail(w http.ResponseWriter, status int, err error) {
	respond(w, status, map[string]string{"error": err.Error()})
}
func decode(w http.ResponseWriter, r *http.Request, dest any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16384))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dest); err != nil {
		return err
	}
	if err := decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return errors.New("unexpected input")
	}
	return nil
}
func (a application) catalog(ctx context.Context, req request) (outcome Outcome, err error) {
	ctx = context.WithValue(ctx, measurement{}, &outcome)
	cacheKey := "racelab:catalog:" + req.ID
	if req.Cache && a.cache != nil && req.Fault != "redis" {
		outcome.Lookup = true
		lookupStart := time.Now()
		outcome.CacheStart = lookupStart
		cacheCtx, cacheSpan := span(ctx, "redis.get")
		_, lookupErr := a.cache.Get(cacheCtx, cacheKey).Result()
		cacheSpan.End()
		outcome.Cache = ms(lookupStart)
		if lookupErr == nil {
			outcome.Hit = true
			outcome.Status = "cache hit"
			return
		}
		if !errors.Is(lookupErr, redis.Nil) {
			report(lookupErr)
		}
	}
	startedAt := time.Now()
	outcome.DBStart = startedAt
	dbCtx, dbSpan := span(ctx, "postgres.catalog")
	var title string
	err = a.db.QueryRow(dbCtx, "select config->>'Name' from experiments where id=$1", req.ID).Scan(&title)
	dbSpan.End()
	outcome.DB = ms(startedAt)
	if err == nil {
		if outcome.Lookup {
			startedAt = time.Now()
			report(a.cache.Set(ctx, cacheKey, title, time.Minute).Err())
			outcome.Cache += ms(startedAt)
		}
		outcome.Status = "catalog"
	}
	return
}
func (a application) serve(w http.ResponseWriter, r *http.Request) {
	ctx, requestSpan := span(extract(r), a.name)
	defer requestSpan.End()
	start := time.Now()
	var req request
	if err := decode(w, r, &req); err != nil {
		fail(w, 400, err)
		return
	}
	requestSpan.SetAttributes(attribute.String("experiment", req.ID), attribute.String("request.id", r.Header.Get("X-Request-ID")))
	if req.Fault == "latency" || req.Fault == "downstream" {
		if err := wait(ctx, time.Duration(req.Delay)*time.Millisecond); err != nil {
			fail(w, 504, err)
			return
		}
	}
	var outcome Outcome
	var err error
	if req.Read {
		outcome, err = a.catalog(ctx, req)
	} else {
		dbStart := time.Now()
		dbCtx, dbSpan := span(ctx, "postgres."+req.Method)
		if req.Fault == "database" {
			err = wait(dbCtx, time.Duration(req.Delay)*time.Millisecond)
		}
		if err == nil {
			if req.Method == "queue" {
				traceHeaders := http.Header{}
				inject(ctx, traceHeaders)
				tag, insertErr := a.db.Exec(context.WithValue(dbCtx, measurement{}, &outcome), "insert into outbox(id,token,traceparent) values($1,$2,$3) on conflict do nothing", req.ID, req.Key, traceHeaders.Get("traceparent"))
				err = insertErr

				outcome.Status = "accepted"
				if tag.RowsAffected() == 0 {
					outcome.Status = "duplicate"
				}
			} else {
				outcome, err = reserve(dbCtx, a.db, req.ID, req.Key, req.Method, nil)
			}
		}
		dbSpan.End()
		outcome.DBStart = dbStart
		outcome.DB = ms(dbStart)
	}
	outcome.AppStart = start
	outcome.App = ms(start)
	if err != nil {
		requestSpan.RecordError(err)
		report(err)
		fail(w, 500, errors.New("database operation failed"))
		return
	}
	status := 200
	if outcome.Status == "accepted" {
		status = 202
	}
	respond(w, status, outcome)
}
