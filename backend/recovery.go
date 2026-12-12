package main

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Keep the advisory lock on a dedicated session. A pool checkout could return
// the lock to an unrelated query or deadlock a busy application pool.
func claimController(ctx context.Context, p *pgxpool.Pool) (*pgx.Conn, error) {
	conn, err := pgx.ConnectConfig(ctx, p.Config().ConnConfig.Copy())
	if err != nil {
		return nil, err
	}
	var acquired bool
	err = conn.QueryRow(ctx, "select pg_try_advisory_lock(hashtext(current_schema()),419286)").Scan(&acquired)
	if err != nil || !acquired {
		conn.Close(context.Background())
		if err == nil {
			err = errors.New("another gateway owns this lab database")
		}
		return nil, err
	}
	return conn, nil
}

func guardController(ctx context.Context, owner *pgx.Conn, stop context.CancelFunc) {
	for wait(ctx, 2*time.Second) == nil {
		probe, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := owner.Ping(probe)
		cancel()
		if err != nil {
			if ctx.Err() == nil {
				report(err)
				stop()
			}
			return
		}
	}
}

func recoverRuns(ctx context.Context, p *pgxpool.Pool) error {
	rows, err := p.Query(ctx, "select id from experiments where state='running' order by created")
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := recoverRun(ctx, p, id); err != nil {
			return err
		}
	}
	return nil
}

// HTTP observations cannot be reconstructed after a crash. Retain the last
// checkpoint and re-read only facts that are durable in PostgreSQL.
func recoverRun(ctx context.Context, p *pgxpool.Pool, id string) error {
	return pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		var config Config
		var created time.Time
		var latest []byte
		err := tx.QueryRow(ctx, `select config, created,
          (select frame from snapshots where id=e.id order by seq desc limit 1)
          from experiments e where e.id=$1 and state='running' for update`, id).Scan(&config, &created, &latest)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		var f Frame
		if len(latest) > 0 {
			if err := json.Unmarshal(latest, &f); err != nil {
				return err
			}
		} else {
			f.Started = created
			f.Events = []Event{}
			f.Nodes = newBalancer(config.Instances, config.Seed, config.Weights).nodes
		}
		f.ID, f.Config = id, config
		f.State = "interrupted"
		f.Error = "Gateway restarted. HTTP metrics end at the last saved sample."
		f.Fault = ""
		f.Current = 0
		for i := range f.Nodes {
			f.Nodes[i].Active = 0
		}
		if err := refreshAudit(ctx, tx, &f); err != nil {
			return err
		}
		f.Events = append(f.Events, Event{Kind: "end", At: time.Now(), Message: f.Error})
		f.Events = f.Events[max(0, len(f.Events)-64):]
		f.Seq++
		return saveFrame(ctx, tx, f, true)
	})
}

func refreshAudit(ctx context.Context, tx pgx.Tx, f *Frame) error {
	a, err := audit(ctx, tx, f.ID)
	if err != nil {
		return err
	}
	// The saved total already includes the previous queue refusal count.
	f.Rejected += a.Refused - f.Refused
	f.Audit = a
	f.Oversold = max(0, a.Confirmed-f.Config.Stock)
	return nil
}

// An interrupted run can still have accepted orders. Append one final audit
// once consumers finish. This does not restart the generator or repeat sales.
func settleInterrupted(ctx context.Context, p *pgxpool.Pool) error {
	return pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		var f Frame
		err := tx.QueryRow(ctx, `select result from experiments e
          where state='interrupted' and (result->>'Pending')::int>0
          and not exists(select 1 from outbox where id=e.id and outcome is null)
          order by created limit 1 for update`).Scan(&f)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := refreshAudit(ctx, tx, &f); err != nil {
			return err
		}
		f.Seq++
		f.Events = append(f.Events, Event{Kind: "audit", At: time.Now(), Message: "Accepted orders settled after restart"})
		f.Events = f.Events[max(0, len(f.Events)-64):]
		return saveFrame(ctx, tx, f, true)
	})
}
