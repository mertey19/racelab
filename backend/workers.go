package main

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

type WorkerStats struct {
	Usage                    *Usage `json:",omitempty"`
	Connected, Target, Limit int
}

const baseConsumers = 3
const ordersPerConsumer = 24
const scaleDownDelay = 5 * time.Second

func workerLimit(raw string) (int, error) {
	if raw == "" {
		return 6, nil
	}
	limit, err := strconv.Atoi(raw)
	// Leave room for the publisher and pool supervisor.
	if err != nil || limit < 1 || limit > 10 {
		return 0, errors.New("RACELAB_MAX_CONSUMERS must be between 1 and 10")
	}
	return limit, nil
}

type consumerPool struct {
	monitor     *processMonitor
	connected   atomic.Int32
	limit       int
	target      int
	shrinkAfter time.Time
}

func (w *consumerPool) size(now time.Time, pending int, reduced bool) int {
	desired := min(w.limit, max(baseConsumers, (pending+ordersPerConsumer-1)/ordersPerConsumer))
	switch {
	case reduced:
		w.target = 1
		w.shrinkAfter = time.Time{}
	case desired >= w.target:
		w.target = desired
		w.shrinkAfter = time.Time{}
	case w.shrinkAfter.IsZero():
		w.shrinkAfter = now.Add(scaleDownDelay)
	case !now.Before(w.shrinkAfter):
		w.target = desired
		w.shrinkAfter = time.Time{}
	}
	return w.target
}

// Each slot owns its own AMQP session, reconnect loop and prefetch of one.
// A cancelled delivery is requeued and uses the original reservation token.
func (w *consumerPool) run(ctx context.Context, url string, db *pgxpool.Pool) {
	id := uuid.NewString()
	_, err := db.Exec(ctx, "delete from worker_status where sampled<now()-interval '1 minute'")
	report(err)
	var cancelFuncs []context.CancelFunc
	var wg sync.WaitGroup
	defer func() {
		for _, cancel := range cancelFuncs {
			cancel()
		}
		wg.Wait()
		cleanupCtx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		_, err := db.Exec(cleanupCtx, "delete from worker_status where id=$1", id)
		report(err)
	}()
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for ctx.Err() == nil {
		var pending int
		var reduced bool
		err := db.QueryRow(ctx, `select (select count(*) from outbox where outcome is null),
           exists(select 1 from experiments where state='running' and reduced_until>now())`).Scan(&pending, &reduced)
		if err == nil {
			targetSize := w.size(time.Now(), pending, reduced)
			for len(cancelFuncs) < targetSize {
				consumerCtx, cancel := context.WithCancel(ctx)
				cancelFuncs = append(cancelFuncs, cancel)
				wg.Go(func() { broker(consumerCtx, url, db, w.consume) })
			}
			for len(cancelFuncs) > targetSize {
				cancelFuncs[len(cancelFuncs)-1]()
				cancelFuncs = cancelFuncs[:len(cancelFuncs)-1]
			}
			_, err = db.Exec(ctx, `insert into worker_status(id,connected,target,max_consumers,resources)
                values($1,$2,$3,$4,$5) on conflict(id) do update set connected=excluded.connected,
                target=excluded.target, max_consumers=excluded.max_consumers,sampled=now(),resources=excluded.resources`, id, w.connected.Load(), targetSize, w.limit, w.monitor.latest.Load())
		}
		if err != nil && ctx.Err() == nil {
			report(err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// Stale heartbeats from terminated workers never count as connected consumers.
func workerSnapshot(ctx context.Context, db *pgxpool.Pool) (*WorkerStats, error) {
	var stats WorkerStats
	var count int
	err := db.QueryRow(ctx, `select count(*),coalesce(sum(connected),0),coalesce(sum(target),0),coalesce(sum(max_consumers),0),
        case when count(resources)=count(*) then jsonb_build_object(
          'CPUPercent',sum((resources->>'CPUPercent')::float8),
          'RSSBytes',sum((resources->>'RSSBytes')::bigint),
          'Shared',bool_or((resources->>'Shared')::boolean)) end
        from worker_status where sampled>now()-interval '3 seconds'`).Scan(&count, &stats.Connected, &stats.Target, &stats.Limit, &stats.Usage)
	if err != nil || count == 0 {
		return nil, err
	}
	return &stats, nil
}
