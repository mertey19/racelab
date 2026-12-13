package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	amqp "github.com/rabbitmq/amqp091-go"
	"log/slog"
	"net/http"
	"time"
)

const queueName = "racelab.orders.v1"

type order struct{ ID, Key, Parent string }

func publish(ctx context.Context, db *pgxpool.Pool, ch *amqp.Channel) error {
	if err := ch.Confirm(false); err != nil {
		return err
	}
	for ctx.Err() == nil {
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			var job order
			if err := tx.QueryRow(ctx, "select id,token,traceparent from outbox where not sent order by created limit 1 for update skip locked").Scan(&job.ID, &job.Key, &job.Parent); err != nil {
				return err
			}
			payload, err := json.Marshal(job)
			if err != nil {
				return err
			}
			publishCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			ack, err := ch.PublishWithDeferredConfirmWithContext(publishCtx, "", queueName, true, false, amqp.Publishing{DeliveryMode: amqp.Persistent, ContentType: "application/json", Body: payload, MessageId: job.ID + ":" + job.Key})
			if err != nil {
				return err
			}
			confirmed, err := ack.WaitContext(publishCtx)
			if err != nil {
				return err
			}
			if !confirmed {
				return errors.New("publish not confirmed")
			}
			_, err = tx.Exec(publishCtx, "update outbox set sent=true where id=$1 and token=$2", job.ID, job.Key)
			return err
		})
		if errors.Is(err, pgx.ErrNoRows) {
			if err = wait(ctx, 50*time.Millisecond); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
	}
	return ctx.Err()
}
func process(ctx context.Context, db *pgxpool.Pool, job order) error {
	for {
		var paused, processed bool
		if err := db.QueryRow(ctx, `select coalesce(pause_until>now(),false),outcome is not null from experiments join outbox using(id) where id=$1 and token=$2`, job.ID, job.Key).Scan(&paused, &processed); err != nil {
			// A redelivery can arrive after a completed batch was pruned.
			if errors.Is(err, pgx.ErrNoRows) {
				return nil
			}
			return err
		}
		if processed {
			return nil
		}
		if !paused {
			break
		}
		if err := wait(ctx, 100*time.Millisecond); err != nil {
			return err
		}
	}
	traceHeaders := http.Header{}
	traceHeaders.Set("traceparent", job.Parent)
	ctx, workerSpan := span(extract((&http.Request{Header: traceHeaders}).WithContext(ctx)), "worker.reserve")
	defer workerSpan.End()
	start := time.Now()
	outcome, err := reserve(ctx, db, job.ID, job.Key, "atomic", nil)
	if err != nil {
		return err
	}
	if outcome.Status == "duplicate" {
		outcome.Status = "confirmed"
	}
	_, err = db.Exec(ctx, "update outbox set outcome=$3,finished=now(),worker_ms=$4,queries=$5 where id=$1 and token=$2 and outcome is null", job.ID, job.Key, outcome.Status, ms(start), outcome.Queries)
	return err
}
func (pool *consumerPool) consume(ctx context.Context, db *pgxpool.Pool, ch *amqp.Channel) error {
	if err := ch.Qos(1, 0, false); err != nil {
		return err
	}
	deliveries, err := ch.ConsumeWithContext(ctx, queueName, uuid.NewString(), false, false, false, false, nil)
	if err != nil {
		return err
	}
	pool.connected.Add(1)
	defer pool.connected.Add(-1)
	for delivery := range deliveries {
		var job order
		if err := json.Unmarshal(delivery.Body, &job); err != nil {
			report(err)
			if err = delivery.Reject(false); err != nil {
				return err
			}
			continue
		}
		if err = process(ctx, db, job); err != nil {
			report(delivery.Nack(false, true))
			return err
		}
		if err = delivery.Ack(false); err != nil {
			return err
		}
	}
	return errors.New("consumer closed")
}
func broker(ctx context.Context, url string, db *pgxpool.Pool, handle func(context.Context, *pgxpool.Pool, *amqp.Channel) error) {
	for ctx.Err() == nil {
		err := func() error {
			conn, err := amqp.Dial(url)
			if err != nil {
				return err
			}
			defer conn.Close()
			ch, err := conn.Channel()
			if err != nil {
				return err
			}
			defer ch.Close()
			if _, err = ch.QueueDeclare(queueName, true, false, false, false, nil); err != nil {
				return err
			}
			return handle(ctx, db, ch)
		}()
		if ctx.Err() == nil {
			slog.Warn("broker reconnect", "error", err)
			if wait(ctx, time.Second) != nil {
				return
			}
		}
	}
}
