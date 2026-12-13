# Tests and measurements

[Run the tests](#running-the-tests) · [Ticket sales](#ticket-sales) · [Queue latency](#queue-latency) · [Snapshot cost](#snapshot-cost) · [Browser tests](#browser-tests)

## Running the tests

Set `TEST_DATABASE_URL` and `TEST_REDIS_ADDR` to dedicated test services. Go skips the corresponding database and cache tests when those variables are missing. The Testcontainers module needs Docker and Go 1.26. Start the [local stack](../README.md#reproduce-the-race) before running Playwright.

```sh
node --test tests/node/*.test.mjs
cd backend
go test ./...
go test -race ./...
go vet ./...
go test -coverprofile=coverage.out ./...
go tool cover -func=coverage.out
cd ../tests/integration
go test -v ./...
cd ../../apps/web
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium --only-shell
pnpm exec playwright test
```

Run workload suites one at a time. They share the gateway's active experiment slot.

```sh
# From the repository root, with the stack running
node tests/integration/scenarios.mjs
k6 run tests/load/orders.js
k6 run tests/load/read.js
```

The [CI workflow](../.github/workflows/ci.yml) also kills and restarts individual services. It owns a disposable Compose stack. The [restart driver](../tests/integration/restart.mjs) checks the saved report against History and the last replay frame.

### Restart tests

| Interruption | Expected result |
| --- | --- |
| Gateway exits during A in a comparison | A becomes `interrupted`, B stays `ready`. The CLI saves the checkpoint and exits with code 1. |
| Worker exits and the operator stops the run during drain | After the worker returns, all 16 accepted orders settle. The report still says `stopped`. |
| Gateway exits with eight pending orders | All eight settle. The report still says `interrupted`. |

Both queue tests start with four seats. Each finished with four bookings and no duplicate rows. The fault suite covered nine scenarios, with 600 requests for reduced worker capacity and 300 for each other fault. For the five faults targeting an app, the test checked for a 2xx response from a request that started on that app after the fault cleared.

The [Linux run for e4aa258](https://github.com/mertey19/racelab/actions/runs/49086617316) passed the Go race detector, Testcontainers, Compose startup, 28 Node tests, 22 Vitest tests and 10 Playwright tests. Docker Engine was unavailable on the Windows host, so the local restart tests used separate native processes.

## Ticket sales

On 13 December 2026, the Windows test machine ran Go 1.25.7, Node.js 24.18.0 and PostgreSQL 18.4 on a Ryzen 7 7435HS with 16 logical CPUs. The gateway, three apps and worker ran in separate processes. The local build used changes on top of `7715956` and a port override to keep the test stack isolated.

The [archived comparison](../benchmarks/d7c4895e-9e94-4837-9d23-8bf5e20c1015.json) produced 25 naive bookings for ten seats. A later run of `node benchmarks/run.mjs --concert --pair` produced 102. Both atomic runs booked exactly ten. Each variant used seed 42, 100,000 total attempts, a target of 3,000 req/s and at most 32 requests in flight.

The table shows the later run. The seed fixes the request mix, but the order in which buyers read and write stock can change on every run.

| Path | Confirmed | Oversold | HTTP errors | Throughput (req/s) | P50 / P95 / P99 (ms) | App SQL commands |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Naive | 102 | 92 | 0 | 2,994.34 | 0.539 / 1.068 / 1.983 | 100,204 |
| Atomic | 10 | 0 | 0 | 2,992.02 | 0.567 / 1.175 / 2.255 | 200,000 |

An earlier [single-process atomic run](../benchmarks/ac669a3a-ec54-4cb8-b83e-3dff88cafd2c.json) completed 100,000 attempts in 39.752 s at 2,515.61 req/s. P95 was 9.813 ms. There were 10 bookings, 99,990 rejections and no overselling. The gateway, apps and worker shared a connection pool in that run.

### Short comparisons

Each row summarizes three measured runs. Throughput and P95 show the mean and population standard deviation of the three run-level values. The HTTP error column counts errors across the runs.

| Run | n | Throughput (req/s) | P95 (ms) | Confirmed per run | HTTP errors |
| --- | ---: | ---: | ---: | --- | ---: |
| [Shared process, naive](../benchmarks/46e281c0-25e6-49ec-a886-b2dc45638df7.json) | 3 | 990.01 ± 0.23 | 0.60 ± 0.02 | 11, 15, 10 | 0 |
| Shared process, atomic | 3 | 992.00 ± 1.90 | 1.29 ± 0.21 | 10, 10, 10 | 0 |
| [Shared process, atomic control](../benchmarks/33acc3e6-4247-45ef-80c4-fd67b5dff597.json) | 3 | 994.34 ± 0.52 | 1.43 ± 0.31 | 10, 10, 10 | 0 |
| Shared process, queue | 3 | 60.71 ± 6.61 | 52.74 ± 65.35 | 10, 10, 10 | 133 |
| [Separate processes, atomic](../benchmarks/6bf5eb18-58bf-434f-86bc-4746757750c0.json) | 3 | 988.16 ± 4.46 | 1.42 ± 0.19 | 10, 10, 10 | 0 |
| Separate processes, queue | 3 | 135.51 ± 5.48 | 11.95 ± 7.90 | 10, 10, 10 | 0 |

All 133 errors occurred in the second shared-process queue run. Some samples showed “no healthy instance”. The logs don't establish why the gateway had no eligible app at that point. Moving to separate processes also changed timing and resource contention. The separate-process queue runs averaged 3,145 ms from admission to completion.

## Queue latency

In another trial, all 1,000 accepted orders completed in 12.71 s including drain. Ten got seats. The average order took 5,960.29 ms from admission to completion. The HTTP P95 for the same run was 1.941 ms because the HTTP request ended as soon as the app stored the order.

To measure the broker separately, a publisher sent five warm-up messages and then 100 persistent messages to a dedicated durable queue. It waited for each confirmation before sending the next message. P50 was 13.710 ms and P95 was 30.438 ms. This probe excluded SQL and consumer work.

## Snapshot cost

Each WebSocket reader needs the same latency percentiles until another request completes. The [snapshot cache](../backend/snapshots.go) reuses those values while still reading live health and counters. Run the benchmark from `backend/`.

```sh
go test -run '^$' -bench BenchmarkFrame -benchmem -benchtime=25x -count=5 ./...
```

Each trial starts with 100,000 seeded latency samples across three apps and 64 recent events. The fresh case adds one sample per app on each iteration. The JSON case encodes a frame captured before timing starts. These are medians of five trials.

| Operation | Before | After | Bytes allocated per operation, before → after |
| --- | ---: | ---: | ---: |
| Repeated live frame, same samples | 15.233 ms | 3.296 µs | 3,252,739 → 25,088 |
| Live frame, new samples | 15.404 ms | 14.875 ms | 3,252,739 → 1,638,915 |
| JSON encoding | 140 µs | 121 µs | 59,675 → 59,675 |

Reusing percentiles saved most of the time on unchanged samples. A fresh frame still needs a full sort. The nearest-rank results and 33,731-byte JSON payload stayed the same. The encoder did not change, so the timing difference there could be noise.

## Browser tests

The [viewport test](../apps/web/e2e/visual.spec.ts) checks the page width, overlapping labels, WebGL availability and browser errors. Earlier headless samples ranged from 32 to 49 FPS on desktop. The 390 × 844 layout used 2D. These short samples depend on the host and renderer.

The same completed run was opened twice in 3D for three seconds, switching back to 2D after each visit. Skipping duplicate final frames cut WebGL buffer creations from 3,470 to 2,414. Both tests released every counted buffer and both contexts. Median draw calls stayed at 242 per frame.

The [replay test](../apps/web/e2e/workspace.spec.ts) seeks to the first frame of a 500-request run and checks that Performance and JSON still report 500. The [export test](../apps/web/e2e/exports.spec.ts) checks the run ID and confirmation count in JSON, CSV and Markdown against the history API.

## Earlier runs

[Recorded audits](run-audits.json) cover the fault cases, comparison, demo and worker restart. The [demo samples](demo/samples.json) record roughly one observation per second. The [video](demo/racelab-60.mp4) starts after browser setup. To capture another run, use `node record.mjs` in `apps/web/`.

<details>
<summary>Original test environment and results</summary>

| Surface | What was exercised | Observed |
| --- | --- | --- |
| Go | Go 1.25.7 on Windows, PostgreSQL and Redis tests enabled, go test ./..., go test -race ./..., go vet ./... | Passed |
| Cancellation | Active client requests cancelled against an HTTP test server with goleak verification | Passed |
| SQL | 100 concurrent attempts with repeated keys on each safe transaction path, rollback, barrier | Passed |
| HTTP | Independent gateway, app-01, app-02, app-03 and worker, plus real Redis, PostgreSQL and RabbitMQ | Passed |
| Worker interruption | Terminated the lab worker mid-workload, allowed its supervisor to restart it | All 600 accepted messages processed, 10 sales, 0 duplicate rows |
| Synthetic failures | Nine 300-operation runs and a sequential architecture comparison in scenarios.mjs | Assertions passed, including injected HTTP errors |
| Jaeger | OTLP trace 84c660d550cf036d0b9489ddccb06121 | gateway.route, app-01, postgres.queue, worker.reserve in one trace |
| Prometheus | Native server with loopback scrape target | up = 1 for racelab |
| Grafana | Provisioned local data sources and dashboard using loopback URLs | Six panels, successful racelab_requests query through datasource proxy |
| k6 | Reservation driver with 8 VUs, 500 iterations and two setup calls | First attempt 492/500 checks. Seeded initial pool health before publishing the run, then 500/500 checks |
| k6 | Snapshot read scenario | 300 requests with zero HTTP errors |
| Frontend | pnpm lint, typecheck, test, build | Passed including 10 Vitest tests and a Next.js standalone production build |
| Chromium | Playwright against the production bundle and running Go services | 10 tests passed, including live worker scaling, resource readings, renderer controls, replay totals, frame export and the mobile inspector |
| Compose | docker compose config --quiet and docker compose --profile full config --quiet | Passed |
| Gateway interruption | Terminated the local gateway after three committed orders and restarted the cluster | Three bookings, one ticket left, no duplicates, last frame matched the interrupted report |
| Worker scaling | Held deliveries for 5 seconds while admitting 350 orders with 40 tickets | Consumer count rose above three and settled at three. All 350 processed, 40 confirmed, zero oversold |
| Retention | Tested grouped pruning in an isolated PostgreSQL schema | Preserved active, ready and unsettled runs, removed an expired comparison as a unit |
| Process readings | Native Windows gateway, three app processes and worker | CPU and resident memory present for all five. Linux cross-build passed |
| Hosted containers | [Initial Linux CI run](https://github.com/mertey19/racelab/actions/runs/49039448510) | Docker Compose, Testcontainers and Playwright passed. Docker Engine was unavailable on the Windows host |
| Kubernetes | Manifest only | No cluster deployment |

The first standalone build needed its static assets in place before startup. At 390 px the event tabs overlapped until the tab row could scroll. In the final viewport samples, Chromium reported 32 FPS at 1920 × 1080, 43 at 1440 × 900, 46 at 1366 × 768, 49 at 1280 × 720 and 44 at 1024 × 768.

</details>
