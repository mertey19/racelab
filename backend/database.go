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
		if _, err := tx.Exec(ctx, "select pg_advisory_xact_lock(419285)"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "create table if not exists migrations(name text primary key, applied timestamptz default now())"); err != nil {
			return err
		}
		files, err := migrations.ReadDir("migrations")
		if err != nil {
			return err
		}
		for _, file := range files {
			tag, err := tx.Exec(ctx, "insert into migrations(name) values($1) on conflict do nothing", file.Name())
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				continue
			}
			data, err := migrations.ReadFile("migrations/" + file.Name())
			if err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, string(data)); err != nil {
				return err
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

func (queryCounter) TraceQueryStart(ctx context.Context, _ *pgx.Conn, query pgx.TraceQueryStartData) context.Context {
	if outcome, ok := ctx.Value(measurement{}).(*Outcome); ok && query.SQL != "begin" && query.SQL != "commit" && query.SQL != "rollback" {
		outcome.Queries++
		outcome.SQL = append(outcome.SQL, query.SQL)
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
func wait(ctx context.Context, duration time.Duration) error {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
func create(ctx context.Context, db *pgxpool.Pool, id string, config any, stock int) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "insert into experiments(id,config) values($1,$2)", id, config); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "insert into ticket_inventory(id,stock) values($1,$2)", id, stock)
		return err
	})
}

var conflict = errors.New("version conflict")
var duplicate = errors.New("duplicate reservation")

const maxRetries = 4

// Only the unsafe path reads without holding a connection across the barrier.
func reserve(ctx context.Context, db *pgxpool.Pool, id, key, method string, barrier func(int) error) (outcome Outcome, err error) {
	start := time.Now()
	defer func() { outcome.DB = ms(start) }()
	ctx = context.WithValue(ctx, measurement{}, &outcome)
	if key == "" || len(key) > 128 || id == "" {
		return outcome, errors.New("invalid reservation key")
	}
	var stock int
	if method == "naive" {
		if err = db.QueryRow(ctx, "select stock from ticket_inventory where id=$1", id).Scan(&stock); err != nil {
			return
		}
		if barrier != nil {
			if err = barrier(stock); err != nil {
				return
			}
		}
		if stock == 0 {
			outcome.Status = "sold out"
			return
		}
	}
	for {
		err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			// Claim the key first. Rollback releases the claim on a rejected write.
			tag, err := tx.Exec(ctx, "insert into reservations(id,token) values($1,$2) on conflict do nothing", id, key)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return duplicate
			}
			switch method {
			case "naive":
				_, err = tx.Exec(ctx, "update ticket_inventory set stock=$2,version=version+1 where id=$1", id, stock-1)
			case "atomic", "queue":
				err = tx.QueryRow(ctx, "update ticket_inventory set stock=stock-1,version=version+1 where id=$1 and stock>0 returning stock", id).Scan(&stock)
			case "pessimistic", "optimistic":
				sql := "select stock,version from ticket_inventory where id=$1"
				if method == "pessimistic" {
					sql += " for update"
				}
				var version int64
				if err = tx.QueryRow(ctx, sql, id).Scan(&stock, &version); err != nil {
					return err
				}
				if stock == 0 {
					return pgx.ErrNoRows
				}
				tag, err = tx.Exec(ctx, "update ticket_inventory set stock=stock-1,version=version+1 where id=$1 and version=$2 and stock>0", id, version)
				if err == nil && tag.RowsAffected() == 0 {
					return conflict
				}
			default:
				return fmt.Errorf("unknown strategy %q", method)
			}
			return err
		})
		switch {
		case err == nil:
			outcome.Status = "confirmed"
		case errors.Is(err, duplicate):
			outcome.Status = "duplicate"
			err = nil
		case errors.Is(err, pgx.ErrNoRows):
			outcome.Status = "sold out"
			err = nil
		case errors.Is(err, conflict):
			outcome.Conflicts++
			if outcome.Retries < maxRetries {
				outcome.Retries++
				outcome.RetryAt = append(outcome.RetryAt, ms(start))
				if err = wait(ctx, time.Duration(1<<outcome.Retries)*time.Millisecond); err == nil {
					continue
				}
			} else {
				outcome.Status = "contended"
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

func audit(ctx context.Context, db auditReader, id string) (counts Audit, err error) {
	err = db.QueryRow(ctx, `select stock,r.n,r.dups,q.pending,q.done,q.rejected,q.total,q.duration,q.commands
 from ticket_inventory
 cross join (select count(*) n,count(*)-count(distinct token) dups from reservations where id=$1) r
 cross join (select count(*) filter(where outcome is null) pending,count(outcome) done,
 count(*) filter(where outcome='sold out') rejected,count(*) total,
 coalesce(avg(extract(epoch from finished-created)*1000),0)::float8 duration, coalesce(sum(queries),0) commands from outbox where id=$1) q
 where id=$1`, id).Scan(&counts.Remaining, &counts.Confirmed, &counts.Duplicates, &counts.Pending, &counts.Processed, &counts.Refused, &counts.Accepted, &counts.QueueMS, &counts.WorkerQueries)
	return
}

func demonstrate(ctx context.Context, db *pgxpool.Pool, id string, emit func(string)) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	type reading struct{ i, stock int }
	reads := make(chan reading, 2)
	allowWrite := [2]chan struct{}{make(chan struct{}), make(chan struct{})}
	done := [2]chan error{make(chan error, 1), make(chan error, 1)}
	for i := range 2 {
		go func() {
			_, err := reserve(ctx, db, id, string(rune('A'+i)), "naive", func(stock int) error {
				reads <- reading{i, stock}
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-allowWrite[i]:
					return nil
				}
			})
			done[i] <- err
		}()
	}
	for range 2 {
		select {
		case observed := <-reads:
			emit(fmt.Sprintf("Request %c reads stock = %d", 'A'+observed.i, observed.stock))
		case err := <-done[0]:
			return err
		case err := <-done[1]:
			return err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	for i := range 2 {
		close(allowWrite[i])
		if err := <-done[i]; err != nil {
			return err
		}
		emit(fmt.Sprintf("Request %c confirms reservation", 'A'+i))
	}
	counts, err := audit(ctx, db, id)
	if err != nil {
		return err
	}
	if counts.Confirmed != 2 || counts.Remaining != 0 {
		return fmt.Errorf("unexpected barrier result %+v", counts)
	}
	emit(fmt.Sprintf("Inconsistent result detected · %d confirmations for 1 seat", counts.Confirmed))
	return nil
}
func report(err error) {
	if err != nil {
		slog.Error("operation failed", "error", err)
	}
}
