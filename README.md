# RaceLab

**Interactive distributed systems and performance engineering laboratory**

What happens when 100,000 requests compete for the last ten seats at a concert? RaceLab sends HTTP traffic through a Go gateway, executes real PostgreSQL transactions and checks the committed sales against inventory. The lab runs on a single development machine.

**Recorded comparison.** With ten seats, the naive path confirmed 25 sales and the atomic path confirmed 10. Both recorded zero HTTP errors and zero remaining stock. Each handled 100,000 total requests with at most 32 in flight. The naive count varies with scheduling. [Inspect the two SQL audits](benchmarks/d7c4895e-9e94-4837-9d23-8bf5e20c1015.json).

[3D walkthrough](docs/design/racelab.mp4) · [3D gallery](docs/design/index.html) · [Original 60-second demo](docs/demo/racelab-60.mp4) · [OpenAPI](docs/openapi.json) · [Engineering notes](docs/design.md) · [Offline replay](docs/design/replay/RaceLab.html)

![Replay of a mixed workload across three Go application instances after app-02 recovered](docs/design/studio/topology.png)

Select a service on the live map, follow requests in the log or open [Performance](docs/design/studio/performance.png) to compare traffic and committed sales. The timeline lets you scrub through a run and jump to a failure or recovery. Try the [light canvas](docs/design/studio/paper.png) or open the [mobile inspector](docs/design/studio/mobile-inspector.png). The **3D** button opens the [orbit view](docs/design/workspace.png).

## Motivation and problem

A dashboard showing zero tickets left can hide a serious accounting error. Two customers can both read the last available seat, both pay and both write zero. The stored counter still looks plausible. The decisive evidence is two committed reservations against an initial stock of one.

RaceLab keeps the faulty path runnable beside four alternatives. It separates HTTP success, business rejection, durable queue admission and committed sales. A repeated key and an oversold seat answer different questions.

## Quick start

Install Docker with Linux container support and Compose v2. Run from the repository root.

```sh
docker compose up --build
```

Open [the lab](http://127.0.0.1:8080) after the gateway reports ready. Only the gateway publishes a port in the core profile. It also serves the Next.js application. Stop with `docker compose down`. Named volumes preserve the database and messages. Use a dedicated project and local-only credentials. The API has no authentication.

**Verification.** The [GitHub Actions workflow](https://github.com/mertey19/racelab/actions/workflows/ci.yml) exercises Docker Compose, PostgreSQL via Testcontainers, and Chromium on Linux. The [verification record](docs/verification.md) also covers a native Windows installation with separate service processes.

## Demo and live architecture visualization

1. Open the top-left menu and choose **Race conditions → Run deterministic race**. The SQL entries show both reads before either commit. Reopen Race conditions for the ordered explanation.
2. Run **Experiments → The Last Ticket**. History contains the two individual reports. Comparison summarizes both measurements.
3. Start **Server Failure**. Select app-02, watch the pool shrink and inspect its request count after recovery.
4. Use **History → Replay** to scrub the saved timeline without generating traffic. Use the report controls for JSON, CSV or Markdown.
5. For a recording, select **Experiments → 60 s demo**. Traffic runs for about 50 seconds, leaving ten seconds for results. The presentation remains open for inspection. The recorded run handled 9,350 HTTP operations, including 6,047 reads, with three healthy instances at the end. See the [captured samples](docs/demo/samples.json).

![Inspecting an app-02 outage from the recorded run](docs/design/studio/incident.png)

In the **3D** workspace, the orthographic map supports orbit, zoom, focus, reset, pause, fullscreen and a [mobile 2D view](docs/design/mobile.png) with a shortcut to the [selected service](docs/design/mobile-inspector.png). Lines show logical connectivity. A bounded instanced mesh samples recent traffic. A particle has no one-to-one relationship with a request. The queue gauge counts outstanding outbox records, including work in progress.

## Offline replay

Open [RaceLab.html](docs/design/replay/RaceLab.html) from your checkout to explore a recorded 4,400-request run without starting the services. Select **app-02 offline** on the timeline to see how two servers handled traffic during an eight-second outage. The [offline performance view](docs/design/replay/03-performance.png) shows the final distribution and inventory. To explore a new experiment, open the running lab and choose **New run**.

![Inventory and traffic breakdown for the same experiment in the application](docs/design/studio/performance.png)

## System architecture

```mermaid
flowchart LR
  UI[Next.js / React] <-->|REST + WebSocket| G[Gateway and controller]
  T[Bounded generator] -->|loopback HTTP| G
  G --> B[Go load balancer]
  B --> A1[app-01]
  B --> A2[app-02]
  B --> A3[app-03]
  A1 & A2 & A3 --> P[(PostgreSQL)]
  A1 & A2 & A3 --> C[(Redis catalog)]
  P -->|outbox| D[Publisher]
  D -->|confirmed publish| Q[RabbitMQ]
  Q --> W[Consumers]
  W -->|idempotent transaction| P
  G -->|audits and snapshots| P
  M[Prometheus] -->|scrape| G
  F[Grafana] --> M
  G & A1 & A2 & A3 & W -->|OTLP| J[Jaeger]
```

One Go executable supports different process roles. The controller and generator share the gateway lifecycle. The worker process runs an outbox publisher and a pool of RabbitMQ consumers. The gateway owns one active workload at a time. Independent IDs scope inventory, idempotency keys, outbox rows and snapshots.

## Core engineering concepts and design decisions

Go provides cancellable HTTP operations, channels and inexpensive goroutines. The generator uses a bounded admission channel and caps concurrent clients at the smaller of 256 and a CPU-derived limit. The API accepts no destination URL. PostgreSQL provides conditional updates, row locks and uniqueness within a single transaction. Redis caches immutable per-run catalog titles for 60 seconds. A new ID isolates a reset, and stock always comes from SQL. RabbitMQ decouples admission from processing at the cost of additional durability, latency and recovery work.

### Reservation strategies

| Path | Concurrency mechanism | What to watch |
| --- | --- | --- |
| Naive | Read before opening the write transaction, then store a stale absolute value | Lost updates and excess sales |
| Pessimistic | SELECT FOR UPDATE inside a transaction | Wait time on a hot row |
| Optimistic | Version predicate and at most four retries | Conflicts, retries and exhausted attempts |
| Atomic | UPDATE with stock > 0 and RETURNING | A shorter critical section |
| Queue | Unique outbox admission, broker confirms, atomic consumer | Backlog, admission latency and time to completion |

The naive path reads stock before the transaction. Two buyers can both read one seat and later write zero. The atomic path lets PostgreSQL evaluate `UPDATE ticket_inventory SET stock = stock - 1, version = version + 1 WHERE id = $1 AND stock > 0 RETURNING stock` on the current row. Once the last seat is sold, the next update returns no row and the transaction rolls back.

The primary key on (experiment ID, token) protects the business operation. The safe paths claim the key and decrement inventory in one transaction. A failed update rolls the claim back. For a queued order, HTTP 202 means the outbox entry is durable. A publisher waits for a RabbitMQ confirmation before marking it sent. The consumer records the outcome before acknowledging the message. Delivery is at least once. The broker can redeliver. A consumer can recover after a commit and before an acknowledgement by recognizing the same key. The laboratory never charges a payment provider.

### Load balancing algorithms

The gateway implements round robin, smooth weighted round robin, least active requests, seeded random selection and rendezvous hashing. A failed readiness probe removes an instance. Two consecutive positive probes admit it. Three consecutive routing failures open a two-second circuit. Transport errors do not automatically replay writes. Optimistic conflicts retry within the reservation engine.

### Chaos engineering

Nine controls simulate unavailability, response delay, database delay on writes, Redis bypass, paused consumers, reduced worker capacity, network interruption, probabilistic failure and a slow dependency. The controls use application code with expiry. The capacity fault reduces the consumer pool to one until the fault clears. The slow dependency is a timed wait inside the app. No experiment receives the Docker socket. The basic vs resilient pair changes several variables together. Use an isolated pair before drawing conclusions about any one variable.

### Try worker scaling and recovery

Choose **Queue Overload** in Experiments. Select **Workers** on the map to compare connected consumers with the target as the backlog grows. The default pool starts at three and scales up to six. A five-second cooldown limits connection churn. Set `RACELAB_MAX_CONSUMERS` to a value from 1 to 10 to change the ceiling per worker process.

If the gateway exits during an experiment, start it again and open **History**. The recovered run is marked `interrupted`. Its last saved HTTP observations and a fresh SQL audit are available for replay. The gateway never resubmits the workload. Unstarted comparisons stay `ready`. Replay reads the latest 600 stored frames in sequence order without sending requests. It cannot reconstruct HTTP observations lost between checkpoints.

An emergency stop ends admission. Workers can still complete orders already accepted. While a report has pending orders, the gateway checks SQL every two seconds. Each change updates the report and appends a replay frame in one transaction. The original `stopped`, `failed` or `interrupted` state and HTTP totals remain intact. A recovery time is available only after a request started after fault removal receives a successful response from the affected app. Missing measurements display as N/A.

**History retention is opt-in.** The default `RACELAB_HISTORY_LIMIT=0` preserves history. A positive value keeps that many recent completed batches and permanently removes older eligible runs at startup and after each workload. A comparison, its repetitions and its warm-ups count as one batch. Unstarted, active and unsettled batches stay protected. See [storage and recovery](docs/design.md#storage-and-recovery).

## Observability

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile full up --build
```

The full profile includes [Prometheus](http://127.0.0.1:9090), [Grafana](http://127.0.0.1:3001/d/race) and [Jaeger](http://127.0.0.1:16686). Grafana provisions the sources and a nine-panel dashboard. Set the OTLP endpoint before starting the processes. The SDK samples 10% of root traces and propagates the decision through HTTP and the outbox. The UI also records local durations for recent requests. Use the trace ID in Jaeger for exported spans. The inspector shows sampled process CPU and resident memory on Windows and Linux. One fully occupied logical core reads 100%. Shared roles in local mode report the same process. Older recordings and unavailable readings display N/A.

## Benchmark methodology

Use Node.js 24.13 or newer on an isolated lab. Run one command at a time. The CLI targets the loopback gateway on port 8080 and rejects redirects.

```sh
node benchmarks/run.mjs
node benchmarks/run.mjs --queue
node benchmarks/run.mjs --warmup=2 --repeat=4 --seed=42
node benchmarks/run.mjs --concert
node benchmarks/run.mjs --concert --pair
```

The default comparison uses seed 42, a one-second warm-up per variant and three repetitions of 1,000 requests per variant at a target of 1,000 req/s. The CLI alternates AB and BA. Choose an even repetition count for equal exposure to both positions. Each trial has its own inventory, keys and experiment ID. A fixed seed controls request composition. Network timing, scheduling and lock acquisition can still vary.

The concert command runs 100,000 total requests per variant at a target of 3,000 req/s. It defaults to one repetition with no warm-up. Add `--pair` to compare naive and atomic. All these workloads cap in-flight requests at the lower of 32 and the gateway limit. Set `--repeat` from 1 to 10 and `--warmup` from 0 to 60 seconds.

The CLI writes a new raw report array and a `.summary.json` file under `benchmarks/`. The summary records the plan, available Git revision and dirty flag, client environment and statistics by variant. Each metric includes its sample count, mean, population SD, median, P95 and P99 across finished trials. Warm-ups and partial trials are excluded. Error rate is the fraction of completed attempts with HTTP or routing errors. A sold-out response can be a successful HTTP request.

Polling allows the configured duration, request timeout, 15 seconds for startup and persistence, and 35 extra seconds for a queue. Reads allow two retries. POSTs are never retried. An interrupted, stopped or failed trial ends the comparison immediately. A partial trial retains its observations and allows later trials to run. Incomplete batches return a nonzero exit code and preserve available reports under `.incomplete.json` and `.incomplete.summary.json`. Ctrl+C requests a stop for the current run.

Latency starts inside the gateway at routing and ends after reading the application response. Nearest-rank percentiles use all completed attempts, including failures. A queued HTTP response times admission. `QueueMS` is the mean admission-to-completion time of processed orders. Overall throughput divides completed attempts by elapsed wall time including queue drain. Application SQL counts exclude transaction control, monitoring and publisher bookkeeping. The worker reservation count is reported separately.

## Historical measurements

Windows amd64, 16 logical CPUs, PostgreSQL 18.4, Go 1.25.7. Values below are means ± population standard deviation of run-level measurements. The samples document one local environment with other activity on the host. They are unsuitable for production capacity estimates.

| Run | n | Throughput (req/s) | P95 (ms) | Confirmed per run | HTTP errors |
| --- | ---: | ---: | ---: | --- | ---: |
| [Shared process, naive](benchmarks/46e281c0-25e6-49ec-a886-b2dc45638df7.json) | 3 | 990.01 ± 0.23 | 0.60 ± 0.02 | 11, 15, 10 | 0 |
| Shared process, atomic | 3 | 992.00 ± 1.90 | 1.29 ± 0.21 | 10, 10, 10 | 0 |
| [Shared process, atomic control](benchmarks/33acc3e6-4247-45ef-80c4-fd67b5dff597.json) | 3 | 994.34 ± 0.52 | 1.43 ± 0.31 | 10, 10, 10 | 0 |
| Shared process, queue | 3 | 60.71 ± 6.61 | 52.74 ± 65.35 | 10, 10, 10 | 133 |
| [Separate processes, atomic](benchmarks/6bf5eb18-58bf-434f-86bc-4746757750c0.json) | 3 | 988.16 ± 4.46 | 1.42 ± 0.19 | 10, 10, 10 | 0 |
| Separate processes, queue | 3 | 135.51 ± 5.48 | 11.95 ± 7.90 | 10, 10, 10 | 0 |

In the second shared-process queue repetition, 133 HTTP attempts failed. Retained samples included “no healthy instance”. The shared pool, workload timing and machine activity are confounders. The separate-process repetitions produced zero errors. Their mean admission-to-completion time was 3,145 ms. Both sets of observations are preserved.

The [100,000-request atomic run](benchmarks/ac669a3a-ec54-4cb8-b83e-3dff88cafd2c.json) completed in **39.752 s** at **2,515.61 req/s**, P95 **9.813 ms**. The final audit found ten confirmed sales, zero remaining tickets, 99,990 rejections and zero oversold seats. The generator used **32 concurrent clients**. This single run used three HTTP listeners and the worker in one Go process.

A subsequent [paired run](benchmarks/d7c4895e-9e94-4837-9d23-8bf5e20c1015.json) used a gateway and three independent app processes. Both variants used seed 42 and the same 3,000 req/s target. Each ran once, without warm-up. The naive transaction did less SQL work for sold-out seats. The two latencies therefore describe different execution paths. The offered rate also limits observed throughput.

| Path | Committed | Oversold | Remaining | Rejected | HTTP errors | P95 | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Naive | 25 | 15 | 0 | 99,975 | 0 | 0.537 ms | 33.357 s |
| Atomic | 10 | 0 | 0 | 99,990 | 0 | 1.100 ms | 33.349 s |

[Verification record](docs/verification.md) · [Chaos and recovery audits](docs/run-audits.json)

## Local development and configuration

See [.env.example](.env.example). The Compose defaults are disposable local values. Use URL-safe credentials. Avoid committing secrets. The default local Go role uses loopback ports 8080 and 8181–8183. For independent roles on Windows see [local operation](docs/design.md#local-operation).

```powershell
docker compose config --quiet
docker compose up --build -d --wait
Invoke-RestMethod http://127.0.0.1:8080/api/v1/health
docker compose logs -f gateway
docker compose down
$env:OTEL_EXPORTER_OTLP_ENDPOINT='http://jaeger:4318'
docker compose --profile full up --build
```

For native development configure DATABASE_URL, REDIS_ADDR and AMQP_URL. In one terminal run `cd backend` then `go run .`. In a second run `cd apps/web`, `pnpm install --frozen-lockfile` and `pnpm dev`. Visit port 8080. Go embeds and applies versioned SQL under an advisory transaction lock. Use a dedicated PostgreSQL database.

## Testing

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

Set `TEST_DATABASE_URL` and `TEST_REDIS_ADDR` to dedicated test services before running Go tests. Without these variables the corresponding integration cases skip. Use a separate stack for browser and workload tests. The separate Testcontainers module needs Docker and Go 1.26. Playwright, `node tests/integration/scenarios.mjs`, `k6 run tests/load/orders.js` and `k6 run tests/load/read.js` need a running stack. Run the workload suites serially. `node record.mjs` from apps/web captures a fresh browser demo. The Makefile provides setup, dev, up, full, down, test, test-race, lint, benchmark, demo, logs and reset. Reset restarts Compose and preserves the history volumes.

## Known limitations and roadmap

- One gateway owns each lab schema. Recovery preserves the last saved HTTP totals. A crash can lose observations between checkpoints. Messages already committed to the outbox can finish after an emergency stop.
- Snapshots retain at most 600 frames per run at approximately 2 Hz. The latest 64 events feed the console. Intermediate replay frames include at most 12. The final frame can include 64. Completed batches accumulate unless retention is configured.
- The queue is intentionally conservative. A serial publisher waits for each broker confirmation. A requested rate is a ceiling target, and duration limits can end a run early.
- Desktop headless Chromium samples varied by viewport and host load. The 60 FPS target was not sustained across all sizes. The mobile layout defaults to 2D.
- [Kubernetes manifests](infrastructure/kubernetes/lab.yaml) target a local cluster. The Kubernetes deployment has not been exercised.
- The remaining graphics work is a sustained benchmark on desktop GPU hardware. Headless results depend on the host and renderer.

## Author

Mert Erdoğan Yıldırım  
Computer Engineering  
Hacettepe University  
[github.com/mertey19](https://github.com/mertey19)

[MIT license](LICENSE)
