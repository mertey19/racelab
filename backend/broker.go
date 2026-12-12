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

func publish(ctx context.Context, p *pgxpool.Pool, ch *amqp.Channel) error {
	if err := ch.Confirm(false); err != nil {
		return err
	}
	for ctx.Err() == nil {
		e := pgx.BeginFunc(ctx, p, func(tx pgx.Tx) error {
			var o order
			if err := tx.QueryRow(ctx, "select id,token,traceparent from outbox where not sent order by created limit 1 for update skip locked").Scan(&o.ID, &o.Key, &o.Parent); err != nil {
				return err
			}
			payload, err := json.Marshal(o)
			if err != nil {
				return err
			}
			c, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			ack, err := ch.PublishWithDeferredConfirmWithContext(c, "", queueName, true, false, amqp.Publishing{DeliveryMode: amqp.Persistent, ContentType: "application/json", Body: payload, MessageId: o.ID + ":" + o.Key})
			if err != nil {
				return err
			}
			ok, err := ack.WaitContext(c)
			if err != nil {
				return err
			}
			if !ok {
				return errors.New("publish not confirmed")
			}
			_, err = tx.Exec(c, "update outbox set sent=true where id=$1 and token=$2", o.ID, o.Key)
			return err
		})
		if errors.Is(e, pgx.ErrNoRows) {
			if e = wait(ctx, 50*time.Millisecond); e != nil {
				return e
			}
		} else if e != nil {
			return e
		}
	}
	return ctx.Err()
}
func process(ctx context.Context, p *pgxpool.Pool, o order) error {
	for {
		var pause, done bool
		if e := p.QueryRow(ctx, `select coalesce(pause_until>now(),false),outcome is not null from experiments join outbox using(id) where id=$1 and token=$2`, o.ID, o.Key).Scan(&pause, &done); e != nil {
			// A redelivery can arrive after a completed batch was pruned.
			if errors.Is(e, pgx.ErrNoRows) {
				return nil
			}
			return e
		}
		if done {
			return nil
		}
		if !pause {
			break
		}
		if err := wait(ctx, 100*time.Millisecond); err != nil {
			return err
		}
	}
	h := http.Header{}
	h.Set("traceparent", o.Parent)
	ctx, s := span(extract((&http.Request{Header: h}).WithContext(ctx)), "worker.reserve")
	defer s.End()
	start := time.Now()
	out, err := reserve(ctx, p, o.ID, o.Key, "atomic", nil)
	if err != nil {
		return err
	}
	if out.Status == "duplicate" {
		out.Status = "confirmed"
	}
	_, err = p.Exec(ctx, "update outbox set outcome=$3,finished=now(),worker_ms=$4,queries=$5 where id=$1 and token=$2 and outcome is null", o.ID, o.Key, out.Status, ms(start), out.Queries)
	return err
}
func (pool *consumerPool) consume(ctx context.Context, p *pgxpool.Pool, ch *amqp.Channel) error {
	if e := ch.Qos(1, 0, false); e != nil {
		return e
	}
	msgs, err := ch.ConsumeWithContext(ctx, queueName, uuid.NewString(), false, false, false, false, nil)
	if err != nil {
		return err
	}
	pool.connected.Add(1)
	defer pool.connected.Add(-1)
	for m := range msgs {
		var o order
		if e := json.Unmarshal(m.Body, &o); e != nil {
			report(e)
			if e = m.Reject(false); e != nil {
				return e
			}
			continue
		}
		if err = process(ctx, p, o); err != nil {
			report(m.Nack(false, true))
			return err
		}
		if err = m.Ack(false); err != nil {
			return err
		}
	}
	return errors.New("consumer closed")
}
func broker(ctx context.Context, url string, p *pgxpool.Pool, handle func(context.Context, *pgxpool.Pool, *amqp.Channel) error) {
	for ctx.Err() == nil {
		err := func() error {
			conn, e := amqp.Dial(url)
			if e != nil {
				return e
			}
			defer conn.Close()
			ch, e := conn.Channel()
			if e != nil {
				return e
			}
			defer ch.Close()
			if _, e = ch.QueueDeclare(queueName, true, false, false, false, nil); e != nil {
				return e
			}
			return handle(ctx, p, ch)
		}()
		if ctx.Err() == nil {
			slog.Warn("broker reconnect", "error", err)
			if wait(ctx, time.Second) != nil {
				return
			}
		}
	}
}
