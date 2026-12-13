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

// Workers can commit accepted orders after the generator has stopped.
// Row locks serialize refreshes with pruning and concurrent reconciliation.
func (g *gateway) settlePending(ctx context.Context) error {
	rows, err := g.db.Query(ctx, `select id from experiments
       where state in ('stopped','failed','interrupted') and (result->>'Pending')::int>0`)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range ids {
		var updated *Frame
		err = pgx.BeginFunc(ctx, g.db, func(tx pgx.Tx) error {
			var f Frame
			err := tx.QueryRow(ctx, `select result from experiments
              where id=$1 and state in ('stopped','failed','interrupted')
              and (result->>'Pending')::int>0 for update`, id).Scan(&f)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			previous := f.Audit
			if err := refreshAudit(ctx, tx, &f); err != nil {
				return err
			}
			if f.Audit == previous {
				return nil
			}
			f.Seq++
			message := "Updated accepted order counts"
			if f.Pending == 0 {
				message = "All accepted orders settled"
			}
			f.Events = append(f.Events, Event{Kind: "audit", At: time.Now(), Message: message})
			f.Events = f.Events[max(0, len(f.Events)-64):]
			updated = &f
			return saveFrame(ctx, tx, f, true)
		})
		if err != nil {
			return err
		}
		if updated != nil {
			if x := g.current(); x != nil && x.ID == id {
				x.publish(updated)
			}
		}
	}
	return nil
}
