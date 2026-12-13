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
func claimController(ctx context.Context, db *pgxpool.Pool) (*pgx.Conn, error) {
	conn, err := pgx.ConnectConfig(ctx, db.Config().ConnConfig.Copy())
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

func recoverRuns(ctx context.Context, db *pgxpool.Pool) error {
	rows, err := db.Query(ctx, "select id from experiments where state='running' order by created")
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := recoverRun(ctx, db, id); err != nil {
			return err
		}
	}
	return nil
}

// HTTP observations cannot be reconstructed after a crash. Retain the last
// checkpoint and re-read only facts that are durable in PostgreSQL.
func recoverRun(ctx context.Context, db *pgxpool.Pool, id string) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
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
		var frame Frame
		if len(latest) > 0 {
			if err := json.Unmarshal(latest, &frame); err != nil {
				return err
			}
		} else {
			frame.Started = created
			frame.Events = []Event{}
			frame.Nodes = newBalancer(config.Instances, config.Seed, config.Weights).nodes
		}
		frame.ID, frame.Config = id, config
		frame.State = "interrupted"
		frame.Error = "Gateway restarted. HTTP metrics end at the last saved sample."
		frame.Fault = ""
		frame.Current = 0
		for i := range frame.Nodes {
			frame.Nodes[i].Active = 0
		}
		if err := refreshAudit(ctx, tx, &frame); err != nil {
			return err
		}
		frame.Events = append(frame.Events, Event{Kind: "end", At: time.Now(), Message: frame.Error})
		frame.Events = frame.Events[max(0, len(frame.Events)-64):]
		frame.Seq++
		return saveFrame(ctx, tx, frame, true)
	})
}

func refreshAudit(ctx context.Context, tx pgx.Tx, frame *Frame) error {
	counts, err := audit(ctx, tx, frame.ID)
	if err != nil {
		return err
	}
	// The saved total already includes the previous queue refusal count.
	frame.Rejected += counts.Refused - frame.Refused
	frame.Audit = counts
	frame.Oversold = max(0, counts.Confirmed-frame.Config.Stock)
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
			var frame Frame
			err := tx.QueryRow(ctx, `select result from experiments
              where id=$1 and state in ('stopped','failed','interrupted')
              and (result->>'Pending')::int>0 for update`, id).Scan(&frame)
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
			previous := frame.Audit
			if err := refreshAudit(ctx, tx, &frame); err != nil {
				return err
			}
			if frame.Audit == previous {
				return nil
			}
			frame.Seq++
			message := "Updated accepted order counts"
			if frame.Pending == 0 {
				message = "All accepted orders settled"
			}
			frame.Events = append(frame.Events, Event{Kind: "audit", At: time.Now(), Message: message})
			frame.Events = frame.Events[max(0, len(frame.Events)-64):]
			updated = &frame
			return saveFrame(ctx, tx, frame, true)
		})
		if err != nil {
			return err
		}
		if updated != nil {
			if active := g.current(); active != nil && active.ID == id {
				active.publish(updated)
			}
		}
	}
	return nil
}
