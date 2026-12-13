# RaceLab

RaceLab is a local Go and PostgreSQL app for reproducing double bookings. You can pause two buyers just after they read the last available seat, let both writes finish, then inspect the rows they committed.

In [one run](benchmarks/d7c4895e-9e94-4837-9d23-8bf5e20c1015.json), the app sold **25 tickets for 10 seats**. Stock showed zero and the gateway reported no HTTP errors. With a conditional update, the same workload sold 10 tickets.

![Request rates for three Go servers and the recovery of app-02](docs/design/studio/topology.png)

[Watch the demo](docs/demo/racelab-60.mp4) · [Open the offline replay](docs/design/replay/RaceLab.html) · [Read the code behind a booking](backend/database.go)

## Reproduce the race

From the repository root, start Docker Compose v2 with Linux containers.

```sh
docker compose up --build -d --wait
```

1. Open [localhost on port 8080](http://127.0.0.1:8080). In the top-left menu, choose **Race conditions**.
2. Select **Run deterministic race**. When it finishes, reopen **Race conditions** to read the SQL events in order.
3. Select **Compare naive and atomic** to run both strategies over HTTP. Open **Comparison** for the totals or **History** for individual runs.

The [barrier](backend/database.go) makes both buyers wait until they’ve each read `stock = 1`. A books the seat and writes zero. B uses the value it read earlier, books the same seat and also writes zero. Even a `stock >= 0` constraint lets both transactions through.

The atomic version asks PostgreSQL to decrement the current value.

```sql
UPDATE ticket_inventory
SET stock = stock - 1, version = version + 1
WHERE id = $1 AND stock > 0
RETURNING stock
```

Once A commits, B’s update returns no row and the app rolls back B’s reservation. The check that catches the original bug is `confirmed + remaining = initial stock`.

The API has no authentication. Keep it on loopback with a dedicated database. When you’re done, `docker compose down` stops the lab and keeps the history and queue in named volumes.

## The 100,000-request comparison

Over HTTP the two writes can arrive in either order, so the number of extra bookings varies. To repeat the comparison, keep the stack running and use Node.js 24.13 or newer.

```sh
node benchmarks/run.mjs --concert --pair
```

The generator sends **100,000 requests per strategy**, with at most **32 in flight**. Each run starts with ten seats. The [recorded pair](benchmarks/d7c4895e-9e94-4837-9d23-8bf5e20c1015.json) used three app processes, seed 42 and a target of 3,000 requests/s. Each variant ran once without a warm-up.

| Strategy | Confirmed | Oversold | Remaining | Rejected | HTTP errors | P95 | Elapsed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Naive | 25 | 15 | 0 | 99,975 | 0 | 0.537 ms | 33.357 s |
| Atomic | 10 | 0 | 0 | 99,990 | 0 | 1.100 ms | 33.349 s |

Why was the naive path faster at P95? Almost every request found the tickets sold out. In that case the naive path returns after one read. The atomic path still opens a transaction. Both return a successful HTTP response for a sold-out seat.

For shorter comparisons, run one command at a time.

```sh
node benchmarks/run.mjs
node benchmarks/run.mjs --queue
node benchmarks/run.mjs --warmup=2 --repeat=4 --seed=42
```

The CLI saves raw reports and a statistical summary in [benchmarks/](benchmarks/). An incomplete batch keeps its measurements under `.incomplete.json` and exits with a nonzero status. See [how to read the numbers](docs/design.md#benchmarks) and [other recorded runs](docs/verification.md#ticket-sales).

## How bookings work

The Go gateway generates traffic and routes it to one of three app instances. Each experiment gets fresh inventory and its own booking keys. PostgreSQL owns the stock count. Redis caches catalog titles.

| Strategy | What happens when two buyers want the same seat |
| --- | --- |
| Naive | Both can write the same stale stock count. |
| Atomic | PostgreSQL decrements stock only while a seat is available. |
| Pessimistic | `SELECT FOR UPDATE` makes the second buyer wait for the row lock. |
| Optimistic | A stale version triggers a retry, up to four times. |
| Queue | The app records the order in an outbox. A RabbitMQ consumer runs the atomic booking later. |

For queued orders, HTTP 202 means PostgreSQL has saved the order. Check **Confirmed** to see how many buyers got seats. RabbitMQ can deliver a message again after a crash. A unique key on `(experiment ID, token)` keeps a retry from booking twice.

![Traffic and inventory for a recorded experiment](docs/design/studio/performance.png)

## Failures and replay

- **Experiments → Server outage** takes app-02 out of rotation. Select it on the map to see when it starts serving requests again.
- **Experiments → Queue backlog** pauses consumers for four seconds. Select **Workers** to watch the queue drain. An emergency stop ends new traffic. Workers still process orders already accepted.
- If the gateway crashes, restart it and open **History**. The interrupted run keeps its last HTTP checkpoint. The gateway refreshes bookings from PostgreSQL and saves any later changes to the report and replay together. It leaves unstarted trials in `ready`.

![Traffic on app-01 and app-03 while app-02 is offline](docs/design/studio/incident.png)

**History → Replay** reads up to 600 saved frames without sending new traffic. To try it without Docker, open [RaceLab.html](docs/design/replay/RaceLab.html) from a local checkout. The [performance view](docs/design/replay/03-performance.png) covers 4,400 requests and an eight-second outage.

[3D walkthrough](docs/design/racelab.mp4) · [Gallery](docs/design/index.html) · [Orbit view](docs/design/workspace.png) · [Light theme](docs/design/studio/paper.png) · [Mobile](docs/design/mobile.png) · [Mobile inspector](docs/design/studio/mobile-inspector.png) · [Selected server](docs/design/mobile-inspector.png)

## Development

- [Run the Go services and Next.js locally](docs/design.md#local-operation) · [Environment variables](.env.example) · [OpenAPI](docs/openapi.json)
- [Request sequence](docs/design.md#request-lifecycle) · [Storage and recovery](docs/design.md#storage-and-recovery) · [Prometheus, Grafana and Jaeger](docs/design.md#observability)
- [Test commands](docs/verification.md#running-the-tests) · [GitHub Actions](https://github.com/mertey19/racelab/actions/workflows/ci.yml) · [Recorded fault scenarios](docs/run-audits.json)

RaceLab runs one workload at a time on a single machine. A crash can lose HTTP observations since the last checkpoint. Queue throughput depends on a single publisher that waits for each broker confirmation. The [Kubernetes manifest](infrastructure/kubernetes/lab.yaml) has not been tested on a cluster.

[Mert Erdoğan Yıldırım](https://github.com/mertey19) · Computer Engineering, Hacettepe University · [MIT license](LICENSE)
