package main

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"log/slog"
	"time"
)

//go:embed migrations/*.sql
var migrations embed.FS

func database(ctx context.Context, url string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 12
	cfg.ConnConfig.Tracer = queryCounter{}
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if _, e := tx.Exec(ctx, "select pg_advisory_xact_lock(419285)"); e != nil {
			return e
		}
		if _, e := tx.Exec(ctx, "create table if not exists migrations(name text primary key, applied timestamptz default now())"); e != nil {
			return e
		}
		files, e := migrations.ReadDir("migrations")
		if e != nil {
			return e
		}
		for _, file := range files {
			tag, e := tx.Exec(ctx, "insert into migrations(name) values($1) on conflict do nothing", file.Name())
			if e != nil {
				return e
			}
			if tag.RowsAffected() == 0 {
				continue
			}
			data, e := migrations.ReadFile("migrations/" + file.Name())
			if e != nil {
				return e
			}
			if _, e = tx.Exec(ctx, string(data)); e != nil {
				return e
			}
		}
		return nil
	})
	if err != nil {
		pool.Close()
		return nil, err
	}
	return pool, nil
}

type queryCounter struct{}
type measurement struct{}

func (queryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	if x, ok := ctx.Value(measurement{}).(*Outcome); ok && d.SQL != "begin" && d.SQL != "commit" && d.SQL != "rollback" {
		x.Queries++
		x.SQL = append(x.SQL, d.SQL)
	}
	return ctx
}
func (queryCounter) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

type Outcome struct {
	SQL                           []string
	AppStart, DBStart, CacheStart time.Time
	RetryAt                       []float64
	Status                        string
	Conflicts, Retries, Queries   int
	DB, Cache, App                float64
	Hit, Lookup                   bool
}

func ms(start time.Time) float64 { return float64(time.Since(start).Microseconds()) / 1000 }
func wait(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}
func create(ctx context.Context, p *pgxpool.Pool, id string, config any, stock int) error {
	return pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		if _, e := tx.Exec(ctx, "insert into experiments(id,config) values($1,$2)", id, config); e != nil {
			return e
		}
		_, e := tx.Exec(ctx, "insert into ticket_inventory(id,stock) values($1,$2)", id, stock)
		return e
	})
}

var conflict = errors.New("version conflict")
var duplicate = errors.New("duplicate reservation")

const maxRetries = 4

// Only the unsafe path reads without holding a connection across the barrier.
func reserve(ctx context.Context, p *pgxpool.Pool, id, key, method string, barrier func(int) error) (out Outcome, err error) {
	start := time.Now()
	defer func() { out.DB = ms(start) }()
	ctx = context.WithValue(ctx, measurement{}, &out)
	if key == "" || len(key) > 128 || id == "" {
		return out, errors.New("invalid reservation key")
	}
	var stock int
	if method == "naive" {
		if err = p.QueryRow(ctx, "select stock from ticket_inventory where id=$1", id).Scan(&stock); err != nil {
			return
		}
		if barrier != nil {
			if err = barrier(stock); err != nil {
				return
			}
		}
		if stock == 0 {
			out.Status = "sold out"
			return
		}
	}
	for {
		err = pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			// Claim the key first. Rollback releases the claim on a rejected write.
			tag, e := tx.Exec(ctx, "insert into reservations(id,token) values($1,$2) on conflict do nothing", id, key)
			if e != nil {
				return e
			}
			if tag.RowsAffected() == 0 {
				return duplicate
			}
			switch method {
			case "naive":
				_, e = tx.Exec(ctx, "update ticket_inventory set stock=$2,version=version+1 where id=$1", id, stock-1)
			case "atomic", "queue":
				e = tx.QueryRow(ctx, "update ticket_inventory set stock=stock-1,version=version+1 where id=$1 and stock>0 returning stock", id).Scan(&stock)
			case "pessimistic", "optimistic":
				sql := "select stock,version from ticket_inventory where id=$1"
				if method == "pessimistic" {
					sql += " for update"
				}
				var version int64
				if e = tx.QueryRow(ctx, sql, id).Scan(&stock, &version); e != nil {
					return e
				}
				if stock == 0 {
					return pgx.ErrNoRows
				}
				tag, e = tx.Exec(ctx, "update ticket_inventory set stock=stock-1,version=version+1 where id=$1 and version=$2 and stock>0", id, version)
				if e == nil && tag.RowsAffected() == 0 {
					return conflict
				}
			default:
				return fmt.Errorf("unknown strategy %q", method)
			}
			return e
		})
		switch {
		case err == nil:
			out.Status = "confirmed"
		case errors.Is(err, duplicate):
			out.Status = "duplicate"
			err = nil
		case errors.Is(err, pgx.ErrNoRows):
			out.Status = "sold out"
			err = nil
		case errors.Is(err, conflict):
			out.Conflicts++
			if out.Retries < maxRetries {
				out.Retries++
				out.RetryAt = append(out.RetryAt, ms(start))
				if err = wait(ctx, time.Duration(1<<out.Retries)*time.Millisecond); err == nil {
					continue
				}
			} else {
				out.Status = "contended"
				err = nil
			}
		}
		return
	}
}

type Audit struct {
	WorkerQueries                                                           int
	Remaining, Confirmed, Duplicates, Pending, Processed, Refused, Accepted int
	QueueMS                                                                 float64
}

type auditReader interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func audit(ctx context.Context, p auditReader, id string) (a Audit, e error) {
	e = p.QueryRow(ctx, `select stock,r.n,r.dups,q.pending,q.done,q.rejected,q.total,q.duration,q.commands
 from ticket_inventory
 cross join (select count(*) n,count(*)-count(distinct token) dups from reservations where id=$1) r
 cross join (select count(*) filter(where outcome is null) pending,count(outcome) done,
 count(*) filter(where outcome='sold out') rejected,count(*) total,
 coalesce(avg(extract(epoch from finished-created)*1000),0)::float8 duration, coalesce(sum(queries),0) commands from outbox where id=$1) q
 where id=$1`, id).Scan(&a.Remaining, &a.Confirmed, &a.Duplicates, &a.Pending, &a.Processed, &a.Refused, &a.Accepted, &a.QueueMS, &a.WorkerQueries)
	return
}

func demonstrate(ctx context.Context, p *pgxpool.Pool, id string, emit func(string)) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	type reading struct{ i, stock int }
	reads := make(chan reading, 2)
	gates := [2]chan struct{}{make(chan struct{}), make(chan struct{})}
	done := [2]chan error{make(chan error, 1), make(chan error, 1)}
	for i := range 2 {
		go func() {
			_, err := reserve(ctx, p, id, string(rune('A'+i)), "naive", func(stock int) error {
				reads <- reading{i, stock}
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-gates[i]:
					return nil
				}
			})
			done[i] <- err
		}()
	}
	for range 2 {
		select {
		case r := <-reads:
			emit(fmt.Sprintf("Request %c reads stock = %d", 'A'+r.i, r.stock))
		case err := <-done[0]:
			return err
		case err := <-done[1]:
			return err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	for i := range 2 {
		close(gates[i])
		if err := <-done[i]; err != nil {
			return err
		}
		emit(fmt.Sprintf("Request %c confirms reservation", 'A'+i))
	}
	a, e := audit(ctx, p, id)
	if e != nil {
		return e
	}
	if a.Confirmed != 2 || a.Remaining != 0 {
		return fmt.Errorf("unexpected barrier result %+v", a)
	}
	emit(fmt.Sprintf("Inconsistent result detected · %d confirmations for 1 seat", a.Confirmed))
	return nil
}
func report(err error) {
	if err != nil {
		slog.Error("operation failed", "error", err)
	}
}
