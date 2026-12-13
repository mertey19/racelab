# RaceLab engineering notes

## Local operation

Use an isolated PostgreSQL database, a disposable Redis instance and a dedicated RabbitMQ virtual host. The application owns the tables and queue it declares. Do not connect this educational workload to production infrastructure.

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

For native Windows development install Go 1.25.7, Node 24, pnpm 10.28.2 and the three data services. Start the web server in a separate terminal. Use `pnpm dev` in apps/web or build with `pnpm build`, copy .next/static into .next/standalone/.next/static and run `node .next/standalone/server.js` with HOSTNAME set to 127.0.0.1. A standalone bundle must see the files on startup.

```powershell
# Run at the repository root with a dedicated database and broker.
$env:DATABASE_URL = 'postgres://lab:localonly@127.0.0.1:5432/lab?sslmode=disable'
$env:REDIS_ADDR = '127.0.0.1:6379'
$env:AMQP_URL = 'amqp://lab:localonly@127.0.0.1:5672/'
$env:OTEL_EXPORTER_OTLP_ENDPOINT = 'http://127.0.0.1:4318'
New-Item -Force -ItemType Directory .tools
Push-Location backend
go build -o ../.tools/cluster.exe .
Pop-Location
.\scripts\cluster.ps1
```

The script supervises five local roles, restarts the worker if it exits and closes its children on termination. The default Go role instead starts three HTTP listeners, the gateway and optional worker goroutines in one process. Its PostgreSQL pool is shared across these roles. A shared pool may starve readiness probes during load. Each independent process has its own pool with a maximum of 12 connections. Reserve PostgreSQL connection headroom for diagnostics.

## Live workspace

The [topology](design/studio/topology.png) subscribes to the same WebSocket stream as the 3D view. Each bar shows the change in a server's cumulative request count divided by the elapsed time between samples. An offline interval starts at the first unhealthy sample and ends at the first healthy one. Resolution depends on the sampling interval.

The [request log](design/studio/requests.png) and inspector follow the playhead. Performance uses the latest frame in the recording, so its summary remains stable during replay. **Export** saves the available frames and final snapshot as JSON. History offers separate JSON, CSV and Markdown reports. On [mobile](design/studio/mobile.png), select an instance and use **Inspect** to reach its metrics.

## Request lifecycle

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

A claim is a reservation row under the unique composite key (id, token). Within a safe write transaction that row becomes visible only when the stock mutation commits. Rejections roll back the claim. A caller can reuse a rejected token. Success prevents any second sale for the same token. The queue has a second uniqueness boundary at admission. The client should reconcile timeouts against the reservation list.

The consumer can commit a reservation before its outcome update succeeds. Redelivery sees the unique key and treats the previous commit as confirmation. This gives at most one committed business effect per token under at-least-once delivery. It assumes a durable broker, an intact SQL database and eventual publisher and consumer availability. A poison message or broken connection can delay recovery. There is no dead-letter workflow in this version.

## The lost update

With stock one, read A and read B can both obtain one. Each handler subsequently writes the absolute value zero and inserts a different reservation. The inventory check constraint holds while the accounting invariant fails. The demonstrator reads outside any open transaction, returns the connections to the pool and waits on two independent gates. A five-second context bounds the rendezvous. Once both reads arrive the controller releases A then B. Snapshot intervals separate the steps in the UI. No HTTP latency is inferred for this direct SQL exercise.

The audit selects stock, counts, duplicate tokens and outstanding work within a single PostgreSQL statement snapshot. Oversold seats equal max(confirmed minus initial stock, 0). In a safe run with no replenishment, remaining plus confirmed must equal initial stock. A naive workload may lose an update without overselling yet. The accounting sum detects that case as well.

### Locking costs

- Pessimistic locking serializes decisions while the selected row remains locked. It can spend much of the request waiting.
- Optimistic locking rejects stale versions. Four additional attempts use cancellable exponential backoff. A final conflict becomes a business rejection. Every attempt starts a new transaction.
- A conditional decrement uses one stock statement. PostgreSQL checks the predicate while coordinating competing writers. The reservation insert is a separate statement in the same transaction.
- The outbox trades synchronous confirmation for buffering. Admission latency alone understates the customer wait. The publisher keeps one transaction open while waiting for each confirm. This deliberately simple design limits throughput.

## Traffic, health and faults

The generator caps total attempts at 100,000. A workload ends on its request budget, time cap or cancellation. The generator compensates for timer granularity with at most one concurrency window of catch-up. Ramp mode changes both admission capacity and pacing. A full channel applies backpressure. Redirects are disabled. The traffic target is fixed to the gateway on loopback and the router knows three internal application destinations.

The application probes run about once per second with a 700 ms deadline. Health, simulated exclusion and the circuit deadline jointly decide eligibility. The circuit reopens to normal traffic after its cooldown. It has no dedicated half-open sampling state. The policy called least connections measures in-flight requests, which can differ from TCP connection counts under keep-alive. Hash routing uses a stable highest-score choice across healthy nodes. Weights affect only smooth weighted round robin.

Redis faults bypass the cache. Network faults reject a routed request in the gateway. Failure probability is a deterministic hash threshold per request key. No OS settings change. Pause and reduced capacity live on the experiment row with automatic expiry. The capacity fault reduces the actual number of consumer subscriptions to one. Recovery is reported in two ways. Recovery is the delay after the target expiry until the fault is removed, clamped at zero for early removal. RecoveryMS measures time from removal to the first successful response that started afterwards on the affected app. It can be unavailable for non-app faults or if the experiment finishes first.

## Storage and recovery

A dedicated PostgreSQL session holds an advisory lock scoped to the lab schema. A second gateway targeting the same schema refuses to start. The gateway probes the session every two seconds and stops if it loses the connection. The lock coordinates one local controller. It does not provide multi-region leadership or fencing.

On startup the gateway locks each abandoned running row, reads the latest frame, clears temporary worker faults and refreshes ticket and queue counts from SQL. Without a checkpoint it uses the experiment creation time and keeps HTTP counters at zero. A single transaction stores the interrupted result and replay frame. The generator never resumes automatically. Every two seconds the gateway revisits interrupted, stopped and failed reports that still show pending orders. A row lock serializes audit corrections. When the SQL counts change, a transaction writes the revised report and the next replay frame. Only after commit can the live view publish it. This preserves the original state, elapsed time, stop reason and HTTP counters. A later change in confirmed sales is a worker outcome.

The optional history limit ranks settled groups by creation time. It deletes their child rows and experiment records in one transaction. Ready or active runs, unconfirmed publishes, unsettled deliveries and pending recovery audits protect the entire comparison group. Retention remains disabled by default.

## Worker pool

Every 500 ms the supervisor counts outstanding outbox orders. It targets one subscription per 24 outstanding orders, bounded by the normal floor of three and the configurable ceiling. A ceiling below three lowers the floor too. Higher demand scales the pool immediately. Lower demand must persist for five seconds. The capacity fault overrides the floor until expiry. Each consumer owns its own connection, reconnect loop and prefetch of one.

A heartbeat reports connected subscriptions separately from the desired count. The gateway ignores samples older than three seconds. Each process sees the same shared backlog. The lab normally runs one worker process. Scaling subscriptions cannot remove the serial publisher bottleneck.

## Instrumentation and reproducibility

Windows and Linux processes sample CPU time deltas and resident memory approximately once per second. The gateway collects app readings during health checks and worker readings from PostgreSQL heartbeats. Replay uses the recorded samples. The Prometheus endpoint reports current observations as `racelab_process_cpu_percent` and `racelab_process_resident_bytes`. It publishes shared local resources once. External databases, brokers and caches have no process measurements in the app.

Gateway timing excludes request generation, JSON decoding before dispatch and return transit to the generator. Node failures and gateway rejections are included in the overall latency sample when routed through dispatch. Rejections before admission are outside it. Reads use immutable catalog titles. Cache fills and lookups can be combined in Cache duration. The local waterfall uses wall-clock offsets and inclusive spans. Clock skew can distort ordering across hosts. Jaeger is the source for sampled distributed spans. Polling and WebSocket frames share the same experiment model. For targeted faults, `RecoveryMS` measures the time from fault removal to a successful response on the affected instance. A request already in flight at removal cannot qualify. The frame records the removal time, qualifying request start, node and HTTP status. `Recovery` measures the delay in removing the injection after its scheduled expiry. It is a separate clock.

Each active run retains append-only latency samples. Readers share exact distributions keyed by the sample count for the run and each instance. A snapshot copies the live event and node data under the run lock. Percentile sorting works on a private copy outside that lock. Run status, health and counters are collected on each read even when sample counts are unchanged.

A sequence number orders up to 600 persisted snapshots per experiment. Request logs are bounded to 64 entries in memory. Replay can step or seek within the retained interval. A sub-interval fault may never be captured. A run stopped with work outstanding can have later durable confirmations. The report reflects the audit time. Use GET /api/v1/reservations?id=ID and GET /api/v1/workers?id=ID to reconcile late outcomes. HTTP query offset paginates in groups of 50.

Warm-ups use separate IDs. This warms transport and database paths and leaves a fresh catalog key for the measured run. The CLI requests `POST /api/v1/benchmarks?order=balanced`, alternating AB and BA across measured repetitions on one host. The default API order remains the submitted order. For formal testing use an even number of repetitions, record hardware and resource limits, isolate environmental load and compare the same completion boundary. The basic vs resilient pair changes the server count, reservation algorithm, caching and delivery model together. Both use the same gateway scaffold.

## Kubernetes

The manifest uses ClusterIP services, local image tags, single-replica deployments and two persistent claims. Build `racelab-backend:local` from backend and `racelab-web:local` from apps/web, then load the images into a disposable local cluster with a default storage class. In the same namespace prepare a Secret called racelab containing pg-password, mq-password, database-url and amqp-url. The two URLs must use service names db and rabbit and matching credentials for lab. Apply infrastructure/kubernetes/lab.yaml only in the intended local context and port-forward service/gateway 8080:8080. No Kubernetes deployment was made during verification. The manifest is a development configuration without production network policies, TLS, high availability or secret rotation.
