package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/attribute"
)

func (g *gateway) dispatch(ctx context.Context, experiment *run, key, requestID string, readOnly bool) (int, Event) {
	start := time.Now()
	ctx, routeSpan := span(ctx, "gateway.route")
	defer routeSpan.End()
	routeSpan.SetAttributes(attribute.String("experiment", experiment.ID), attribute.String("request.id", requestID))
	event := Event{
		Key: key, Sampled: routeSpan.IsRecording(), At: start,
		RequestID: requestID, TraceID: routeSpan.SpanContext().TraceID().String(),
		Method: "POST", Kind: "http",
	}
	experiment.Lock()
	nodeIndex := experiment.balancer.pick(experiment.Config.Policy, key)
	fault, delayMS, probability := experiment.Fault, experiment.faultDelayMS, experiment.faultProbability
	if nodeIndex != experiment.faultNode && (fault != "redis" && fault != "database") {
		fault = ""
	}
	if nodeIndex >= 0 {
		event.Node = experiment.balancer.nodes[nodeIndex].Name
	}
	experiment.Unlock()
	statusCode := 503
	var err error
	switch {
	case nodeIndex < 0:
		err = errors.New("no healthy instance")
	case fault == "network" || fault == "failure" && hash(key)%100 < uint64(probability):
		err = errors.New("simulated " + fault)
	default:
		payload := request{experiment.ID, key, experiment.Config.Method, fault, delayMS, experiment.Config.Cache, readOnly}
		body, _ := json.Marshal(payload)
		req, requestErr := http.NewRequestWithContext(ctx, "POST", g.urls[nodeIndex]+"/handle", bytes.NewReader(body))
		if requestErr != nil {
			err = requestErr
			break
		}
		inject(ctx, req.Header)
		req.Header.Set("X-Request-ID", requestID)
		resp, requestErr := g.client.Do(req)
		if requestErr != nil {
			err = requestErr
			statusCode = 504
			break
		}
		defer resp.Body.Close()
		statusCode = resp.StatusCode
		if statusCode < 200 || statusCode >= 300 {
			err = fmt.Errorf("application returned %d", statusCode)
		} else if requestErr = json.NewDecoder(resp.Body).Decode(&event.Outcome); requestErr != nil {
			err = requestErr
			statusCode = 502
		}
	}
	event.Code = statusCode
	event.Duration = ms(start)
	event.Message = event.Status
	if err != nil {
		event.Kind = "error"
		event.Message = err.Error()
		routeSpan.RecordError(err)
	} else if event.Status == "accepted" {
		event.Kind = "queue"
	}
	experiment.Lock()
	defer experiment.Unlock()
	if nodeIndex >= 0 {
		experiment.balancer.nodes[nodeIndex].finish(event.Duration, err != nil)
		if err == nil && nodeIndex == experiment.recoveryTarget && !experiment.recoveredAt.IsZero() && start.After(experiment.recoveredAt) {
			recoveryMS := ms(experiment.recoveredAt)
			experiment.RecoveryMS = &recoveryMS
			experiment.RecoveryStarted = &start
			experiment.RecoveryCode = statusCode
			experiment.RecoveryNode = event.Node
			experiment.recoveredAt = time.Time{}
			experiment.log(Event{Kind: "recovery", Node: event.Node, Message: "First successful post-fault response"})
		}
	}
	experiment.samples = append(experiment.samples, event.Duration)
	experiment.Completed++
	if err != nil {
		experiment.Errors++
	}
	if event.Status == "sold out" || event.Status == "contended" {
		experiment.Rejected++
	}
	if event.Status == "duplicate" {
		experiment.Repeated++
	}
	if event.Lookup {
		experiment.Lookups++
	}
	if event.Hit {
		experiment.Hits++
	}
	experiment.Queries += event.Queries
	experiment.Conflicts += event.Conflicts
	experiment.Retries += event.Retries
	experiment.log(event)
	return statusCode, event
}

func (g *gateway) generate(ctx context.Context, experiment *run) error {
	cfg := experiment.Config
	if cfg.External {
		deadline := time.Now().Add(time.Duration(cfg.Seconds) * time.Second)
		for experiment.issued.Load() < int64(cfg.Total) && time.Now().Before(deadline) {
			if err := wait(ctx, 20*time.Millisecond); err != nil {
				return err
			}
		}
		return nil
	}
	if cfg.Barrier {
		return demonstrate(ctx, g.db, experiment.ID, func(message string) {
			experiment.note("sql", message)
			// Leave one snapshot interval between steps, outside all transactions.
			if err := wait(ctx, 650*time.Millisecond); err != nil {
				return
			}
		})
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	rng := rand.New(rand.NewSource(cfg.Seed))
	slots := make(chan struct{}, cfg.Users)
	var wg sync.WaitGroup
	defer wg.Wait()
	start := time.Now()
	nextRequestAt := start
	for i := 0; i < cfg.Total; i++ {
		if delay := time.Until(nextRequestAt); delay > 0 && wait(ctx, delay) != nil {
			return ctx.Err()
		}
		elapsed := time.Since(start).Seconds()
		if elapsed >= float64(cfg.Seconds) {
			break
		}
		factor := cfg.factor(elapsed)
		capacity := cfg.Users
		if cfg.Pattern == "ramp" {
			capacity = max(1, int(float64(cfg.Users)*factor))
		}
		for len(slots) >= capacity {
			if wait(ctx, time.Millisecond) != nil {
				return ctx.Err()
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		slots <- struct{}{}
		interval := time.Duration(float64(time.Second) / (float64(cfg.Rate) * factor))
		// Compensate for scheduler granularity without allowing unbounded catch-up.
		nextRequestAt = nextRequestAt.Add(interval)
		if time.Since(nextRequestAt) > interval*time.Duration(capacity) {
			nextRequestAt = time.Now()
		}
		key := fmt.Sprintf("ticket-%d", i)
		if cfg.Duplicate {
			key = "payment-1"
		}
		readOnly := rng.Intn(100) < cfg.Reads
		wg.Go(func() {
			defer func() { <-slots }()
			requestCtx, cancelRequest := context.WithTimeout(ctx, time.Duration(cfg.Timeout+500)*time.Millisecond)
			defer cancelRequest()
			payload, _ := json.Marshal(input{experiment.ID, key, readOnly})
			gatewayURL := g.loopback
			if gatewayURL == "" {
				gatewayURL = "http://127.0.0.1:8080"
			}
			req, err := http.NewRequestWithContext(requestCtx, "POST", gatewayURL+"/api/v1/reservations", bytes.NewReader(payload))
			if err == nil {
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("X-Request-ID", uuid.NewString())
				var resp *http.Response
				resp, err = g.client.Do(req)
				if err == nil {
					defer resp.Body.Close()
					var body json.RawMessage
					err = json.NewDecoder(resp.Body).Decode(&body)
					if resp.StatusCode >= 400 && resp.StatusCode < 500 {
						err = fmt.Errorf("generator HTTP %d", resp.StatusCode)
					}
				}
			}
			if err != nil && ctx.Err() == nil {
				experiment.note("error", err.Error())
			}
		})
	}
	return nil
}
