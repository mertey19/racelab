# Running RaceLab

[Local setup](#local-operation) · [Booking a seat](#request-lifecycle) · [Recovery](#storage-and-recovery) · [Benchmarks](#benchmarks) · [Tracing](#observability)

## Local operation

For Docker Compose, follow the [quick start](../README.md#reproduce-the-race). For a native setup, use Go 1.25.7, Node.js 24 and pnpm 10.28.2. Give the lab its own PostgreSQL database, Redis instance and RabbitMQ virtual host. The gateway applies the [SQL migrations](../backend/migrations/) on startup.

| Variable | Scope |
| --- | --- |
| DATABASE_URL | PostgreSQL connection URL for the lab database |
| AMQP_URL | Broker URL with vhost permissions to declare a durable queue |
| REDIS_ADDR | Cache address including port |
| OTEL_EXPORTER_OTLP_ENDPOINT | Optional OTLP HTTP endpoint of a local collector or Jaeger |
| GIT_COMMIT | Optional source revision for result metadata |
| RACELAB_HISTORY_LIMIT | Optional number of settled batches to keep. Zero or unset disables deletion. |
| RACELAB_MAX_CONSUMERS | Consumer ceiling per worker process, from 1 to 10. Defaults to 6. |
| ROLE | local, gateway, app-01, app-02, app-03 or worker |
| LOCAL_CLUSTER | Set to 1 for independent processes on the same loopback network |

Start the UI in one terminal.

```sh
cd apps/web
pnpm install --frozen-lockfile
pnpm dev
```

For a standalone build, run `pnpm build` instead. Copy `.next/static` into `.next/standalone/.next/static` before starting `node .next/standalone/server.js` with `HOSTNAME=127.0.0.1`. If the page stays on the connection screen, check that the browser can load those static files.

In a second terminal, set the three service addresses and run `go run .` from `backend/`. Open [the gateway](http://127.0.0.1:8080). In this mode the gateway, three apps on ports 8181–8183 and worker share a process and a pool of 12 PostgreSQL connections. A busy pool can delay readiness probes.

### Separate processes on Windows

Use [cluster.ps1](../scripts/cluster.ps1) to give each role its own connection pool. The script launches five processes, restarts the worker if it exits and stops its children when the script ends. Run these commands from the repository root with the addresses of your local services.

```powershell
# Run at the repository root with a dedicated database and broker.
$env:DATABASE_URL = 'postgres://lab:localonly@127.0.0.1:5432/lab?sslmode=disable'
$env:REDIS_ADDR = '127.0.0.1:6379'
$env:AMQP_URL = 'amqp://lab:localonly@127.0.0.1:5672/'
# Optional when running a local collector
# $env:OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:4318'
New-Item -Force -ItemType Directory .tools
Push-Location backend
go build -o ../.tools/cluster.exe .
Pop-Location
.\scripts\cluster.ps1
```

## Request lifecycle

The [generator](../backend/traffic.go) sends HTTP requests back through the gateway. A request can read the catalog or try to book a seat. Redis caches each run's catalog title for 60 seconds. The app always checks available seats in PostgreSQL.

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

### Booking keys

A booking starts by inserting a row in `reservations`. PostgreSQL enforces uniqueness on `(id, token)`, so a retry with the same key cannot sell a second seat. If the stock update fails, the transaction rolls back the insert. A rejected synchronous request can then reuse that key.

A timeout can arrive after a write commits. Check `GET /api/v1/reservations?id=ID` before deciding what to retry. For a queued order, `GET /api/v1/workers?id=ID` also shows the outbox outcome. Both lists take an `offset` and return up to 50 rows.

```mermaid
sequenceDiagram
  participant L as Load generator
  participant G as Gateway
  participant A as Selected instance
  participant D as PostgreSQL
  participant Q as RabbitMQ
  participant W as Publisher / consumer
  L->>G: POST ID, Key, Read
  G->>A: Correlation ID and traceparent
  alt Synchronous
    A->>D: Begin, claim key, reserve, commit
    D-->>A: Committed or rejected
    A-->>G: Business outcome
  else Queue
    A->>D: Insert unique outbox row
    A-->>G: HTTP 202 accepted
    W->>D: Lock next unpublished row
    W->>Q: Persistent publish
    Q-->>W: Publisher confirmation
    W->>D: Mark sent, commit
    Q->>W: Deliver
    W->>D: Atomic reservation and durable outcome
    W->>Q: Acknowledge
  end
```

### The last seat

In [the barrier test](../backend/database.go), A and B each read the last seat and return their database connections to the pool. Both wait until the controller has seen the two reads. It lets A commit first, then releases B. The five-second deadline keeps a missing read from stalling the demo. These steps run directly against SQL, so they have no HTTP latency.

The audit reads inventory, bookings, duplicate keys and pending orders in a single PostgreSQL statement. Compare `confirmed + remaining` with the starting stock. If two buyers each read 10 and write 9, the database has two sales and nine remaining. That exposes a lost update even before the sale oversells.

| Strategy | Where a competing request waits or retries |
| --- | --- |
| Pessimistic | `SELECT FOR UPDATE` holds the inventory row until the transaction ends. |
| Optimistic | A version mismatch starts a new transaction after a short backoff. Four retries are allowed before the app reports `contended`. |
| Atomic | PostgreSQL rechecks `stock > 0` when the writer gets the row. The decrement and reservation commit together. |
| Queue | The HTTP request ends at admission. The worker uses the atomic strategy when it receives the order. |

## Worker pool

The app writes a unique outbox row before it returns HTTP 202. The [publisher](../backend/broker.go) locks one unsent row and waits for RabbitMQ to confirm the message before marking it sent. The consumer acknowledges delivery after it records the outcome.

Two crash windows explain why the same token matters.

- If the publisher exits after RabbitMQ accepts a message but before PostgreSQL records the confirmation, the next publisher can send it again.
- If the consumer exits after booking the seat but before recording the outcome, redelivery finds the existing booking. The consumer records that confirmation without decrementing stock again.

Delivery is at least once. Progress depends on PostgreSQL, a durable broker and a running worker. A message that repeatedly fails processing can keep returning to the queue. There is no dead-letter queue.

Every 500 ms the [pool supervisor](../backend/workers.go) checks the backlog. It requests one consumer per 24 outstanding orders, normally between three and six. `RACELAB_MAX_CONSUMERS` sets the ceiling and can lower the minimum below three. The pool grows immediately and waits five seconds before shrinking. Each consumer has its own AMQP connection and takes one message at a time.

On the **Workers** panel, compare the target with the connected count. The gateway ignores heartbeats older than three seconds. Adding consumers helps when processing falls behind. It has little effect when the publisher is waiting for broker confirmations.

## Traffic, health and faults

The generator stops at 100,000 requests, the configured total, the time limit or cancellation, whichever comes first. Its concurrency limit is `min(256, max(8, 16 × GOMAXPROCS))`. Ramp mode changes both pacing and the number of requests allowed in flight. A full channel blocks new requests. The generator can catch up by at most one concurrency window. Its only destination is the loopback gateway and it rejects redirects.

The [balancer](../backend/balancer.go) supports round robin, smooth weighted round robin, seeded random choice, least active requests and rendezvous hashing. **Least connections** counts in-flight requests. Multiple requests may reuse a TCP connection.

The gateway probes each app about once a second with a 700 ms timeout. One failed probe removes the app. Two consecutive successes readmit it. Three consecutive routing failures also open a two-second circuit. Normal routing resumes after the cooldown if the app is healthy.

**Chaos lab** simulates faults in the application. The network fault rejects a request at the gateway. The probability setting uses a hash of the request key. Database delay affects writes, while Redis bypass sends reads to PostgreSQL. Worker pauses and capacity limits expire on the experiment row. Reduced capacity leaves one consumer connected.

### Reading recovery times

| Field | Measurement |
| --- | --- |
| `Recovery` | Time between scheduled expiry and actual fault removal. Early removal gives zero. |
| `RecoveryMS` | Time from fault removal until the affected app answers a new request successfully. A request already in flight cannot qualify. |

Check `FaultCleared`, `RecoveryStarted`, `RecoveryNode` and `RecoveryCode` in the report. A healthy probe alone cannot establish the second measurement. It stays unavailable for faults without an app target or when the run ends before a qualifying response.

## Storage and recovery

One gateway owns a lab schema. A dedicated PostgreSQL connection holds an advisory lock. A second gateway using that schema refuses to start. The owner checks its connection every two seconds and stops if the session is lost.

| Event | What happens to the report |
| --- | --- |
| Emergency stop | New traffic stops. Accepted orders can still finish. |
| Gateway restart | The gateway marks an abandoned run `interrupted`, clears worker faults and recomputes inventory and queue counts from SQL. The rest of the batch stays `ready`. |
| Missing checkpoint | The gateway uses the creation timestamp and starts the recovered HTTP counters at zero. |
| Late order completion | Every two seconds the gateway checks stopped, failed and interrupted reports with pending orders. It commits a revised report and a new replay frame together, then publishes the new frame. |

Late updates preserve the original state, stop reason, elapsed time and HTTP counters. The [recovery code](../backend/recovery.go) locks the report row during each update. It cannot recover HTTP observations made after the last checkpoint.

`RACELAB_HISTORY_LIMIT=0` keeps all history. A positive limit keeps that many recent settled batches. Startup and the end of each workload trigger cleanup. Warm-ups and repetitions belong to the same batch. A ready or active run, an unconfirmed publish, a pending delivery or an outstanding report update protects the whole batch.

## Live workspace

The [map](design/studio/topology.png) and 3D view share the WebSocket stream. A server's rate is the change in request count divided by the time between samples. A short outage can fall between snapshots. In 3D, drag to orbit, scroll to zoom and select a label to inspect a service. The dots represent a sample of the traffic. On [mobile](design/studio/mobile.png), select a server and choose **Inspect**.

The [request log](design/studio/requests.png) follows the replay cursor. **Performance** keeps the last recorded totals visible. **Export** downloads the retained frames and final snapshot as JSON. **History** offers separate JSON, CSV and Markdown reports.

The gateway records about two snapshots per second and keeps the latest 600 per experiment. The live log holds 64 events. Intermediate frames keep up to 12 events and the final report keeps up to 64. Multiple readers share exact latency percentiles until a new sample arrives. The [snapshot code](../backend/snapshots.go) sorts a private copy outside the run lock.

## Benchmarks

Use Node.js 24.13 or newer. The [runner](../benchmarks/run.mjs) sends traffic to the local gateway on port 8080. Start one workload at a time.

| Command after `node benchmarks/run.mjs` | Measured work per variant |
| --- | --- |
| No flags | Naive and atomic, three runs of 1,000 attempts at a target of 1,000 req/s |
| `--queue` | Same workload, atomic and queued reservations |
| `--concert` | Atomic, one run of 100,000 attempts at a target of 3,000 req/s |
| `--concert --pair` | Concert workload for both naive and atomic |

The CLI caps concurrency at 32 or the server limit, whichever is lower. The default seed is 42. A seed controls the mix of requests. It cannot fix the order in which transactions acquire locks.

Use `--repeat=4 --warmup=2 --seed=42` for four trials after a two-second warm-up per variant. Repetitions range from 1 to 10 and warm-ups from 0 to 60 seconds. The default warm-up is one second for short runs and zero for concert runs. Each warm-up has separate inventory and a fresh catalog key.

The CLI requests `POST /api/v1/benchmarks?order=balanced`. It alternates AB and BA, so an even number of repetitions puts each variant first equally often. The UI keeps the submitted order. **Basic vs resilient** changes the number of apps, booking strategy and cache together. Use a single-variable pair to isolate one of those effects.

### Reading the files

Each batch gets a new JSON file and a `.summary.json` file. The summary includes the workload, client environment, Git revision and working tree status when available. It reports sample count, mean, population standard deviation, median, P95 and P99 across finished trials. A summary's P95 of per-run P95s differs from a percentile over pooled requests.

- Gateway latency starts at routing and ends when the app response has been read. Nearest-rank percentiles include failed dispatches. Requests rejected before admission have no dispatch sample.
- HTTP error rate divides routing and HTTP errors by completed attempts. A sold-out response counts as a business rejection.
- Queued latency measures HTTP admission. `QueueMS` averages the time from admission to completion for processed orders. Overall throughput includes the time to drain the queue.
- App SQL counts exclude transaction control, monitoring and publisher bookkeeping. The worker counts its own reservation queries.

A partial run retains its observations and allows the next trial to start. Only finished trials count toward the summary. Warm-ups are excluded. A failed, stopped or interrupted run ends the comparison. Incomplete batches exit with a nonzero code and write `.incomplete.json` and `.incomplete.summary.json`. Ctrl+C requests a stop for the current experiment.

The [polling deadline](../benchmarks/client.mjs) includes the configured duration, request timeout and 15 seconds for startup and persistence. Queue runs get another 35 seconds. A read can retry twice. The client sends each POST once.

## Observability

```sh
OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile full up --build
```

The full profile adds [Prometheus](http://127.0.0.1:9090), [Grafana](http://127.0.0.1:3001/d/race) and [Jaeger](http://127.0.0.1:16686). The SDK samples 10% of root traces and carries the sampling decision through HTTP and the outbox. Look up a sampled trace ID in Jaeger. The local waterfall includes nested work, so adding the bars together double-counts time. Clock skew can also shift spans across hosts.

Windows and Linux processes sample CPU and resident memory about once a second. One busy logical core reads 100%. The gateway gets app readings from probes and worker readings from heartbeats. Roles in the same process share one reading. Prometheus exports `racelab_process_cpu_percent` and `racelab_process_resident_bytes`. Replay shows the recorded samples. Older recordings may show N/A.

## Kubernetes

The [local manifest](../infrastructure/kubernetes/lab.yaml) uses one replica per deployment, ClusterIP services and two persistent claims. It has not been exercised on a cluster.

Build `racelab-backend:local` from `backend/` and `racelab-web:local` from `apps/web/`. Load them into a disposable local cluster with a default storage class. Create a Secret named `racelab` in the same namespace with `pg-password`, `mq-password`, `database-url` and `amqp-url`. The connection URLs use the `db` and `rabbit` service names. Apply the manifest in that namespace and forward `service/gateway` to port 8080. The manifest omits TLS, secret rotation, network policies and high availability.
