package main

import (
	"context"
	"errors"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

func historyLimit(raw string) (int, error) {
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 {
		return 0, errors.New("RACELAB_HISTORY_LIMIT must be a nonnegative integer")
	}
	return n, nil
}

// A comparison and its warm-ups count as a single history entry. Do not
// remove any part of a group while another part might still be processed.
func pruneHistory(ctx context.Context, p *pgxpool.Pool, keep int) error {
	if keep <= 0 {
		return nil
	}
	return pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `with runs as (
           select e.id, e.created,
              coalesce('group:' || nullif(config->>'Group',''), 'run:' || id) as batch,
              state in ('finished','partial','stopped','interrupted','failed')
                and result is not null
                and not(state='interrupted' and (result->>'Pending')::int>0)
                and not exists(select 1 from outbox o where o.id=e.id
                               and (o.outcome is null or not o.sent)) as settled
           from experiments e
        ), expired as (
           select batch from runs group by batch having bool_and(settled)
           order by max(created) desc,batch desc offset $1
        )
        select e.id from experiments e join runs using(id) join expired using(batch) for update of e`, keep)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil || len(ids) == 0 {
			return err
		}
		for _, table := range []string{"snapshots", "reservations", "outbox", "ticket_inventory", "experiments"} {
			if _, err := tx.Exec(ctx, "delete from "+table+" where id=any($1)", ids); err != nil {
				return err
			}
		}
		return nil
	})
}

func (g *gateway) prune() {
	if g.keep == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(g.ctx, 15*time.Second)
	defer cancel()
	report(pruneHistory(ctx, g.db, g.keep))
}
