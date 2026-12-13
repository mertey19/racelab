# Local verification record

Test date 2026-12-13 in Europe/Istanbul. All workload figures come from local measurements.

## Local regression pass

The review used a working tree based on `7715956` with local modifications, Go 1.25.7, Node.js 24.18.0, PostgreSQL 18.4, Redis and RabbitMQ on Windows amd64. The gateway, three app processes, worker and production Next.js server used separate loopback ports so the existing development stack could continue running. A temporary Go build overlay and local copies of the drivers changed only the loopback ports. The five original benchmark files were kept separate.

- Killing the gateway mid-comparison left A interrupted and B ready. The real CLI saved the interrupted checkpoint and returned exit code 1 without polling B indefinitely.
- Killing the worker with paused deliveries, stopping the run during drain and restarting the worker settled all 16 accepted orders. A gateway restart with eight pending orders also settled all eight. Both cases ended with four confirmations against four seats and zero duplicate rows. History and the last replay frame matched the report. The terminal states remained stopped and interrupted, respectively.
- Nine fault scenarios and a sequential comparison passed. The capacity case used 600 requests. The other faults used 300 each. For five targeted faults the tests checked a 2xx response on the affected instance from a request started after fault removal.
- The browser suite passed all ten tests against the production bundle. The viewport audit covered widths from 390 to 1920 pixels. Both Compose configurations validated. Docker Engine was unavailable on this Windows machine, so the local Compose startup and Testcontainers run failed. See the [Linux workflow history](https://github.com/mertey19/racelab/actions/workflows/ci.yml) for hosted results.

### Snapshot cost

Reproduce from `backend` with `go test -run '^$' -bench BenchmarkFrame -benchmem -benchtime=25x -count=5 ./...`. The table uses the median of five trials on an AMD Ryzen 7 7435HS. Each trial starts with 100,000 seeded latency samples distributed across three app instances and 64 recent events. The fresh case adds one sample per instance per iteration. JSON encoding uses a previously captured frame.

| Operation | Before | After | Bytes allocated per operation, before → after |
| --- | ---: | ---: | ---: |
| Repeated live frame, same samples | 15.233 ms | 3.296 µs | 3,252,739 → 25,088 |
| Live frame, new samples | 15.404 ms | 14.875 ms | 3,252,739 → 1,638,915 |
| JSON encoding | 140 µs | 121 µs | 59,675 → 59,675 |

Exact nearest-rank percentiles are unchanged. The payload measured 33,731 bytes in both cases before WebSocket framing. Encoding code was unchanged. The small timing differences in the fresh and encoding cases can include host noise. These measurements isolate frame creation and do not predict HTTP throughput.

A headless Chromium check on the same completed run used two three-second 3D visits with a return to 2D after each. Skipping repeated terminal frames reduced observed WebGL buffer creations from 3,470 to 2,414. Both sequences released every counted buffer and both contexts. Median draw calls per rendered frame stayed at 242. This was a software-rendered observation on one host.

### Fresh workload checks

A single `--concert --pair` run used seed 42, ten seats per variant, a target of 3,000 req/s, 100,000 total attempts per variant and a concurrency cap of 32. These are separate observations from the archived results.

| Path | Confirmed | Oversold | HTTP errors | Throughput (req/s) | P50 / P95 / P99 (ms) | App SQL commands |
| --- | ---: | ---: | ---: | ---: | --- | ---: |
| Naive | 102 | 92 | 0 | 2,994.34 | 0.539 / 1.068 / 1.983 | 100,204 |
| Atomic | 10 | 0 | 0 | 2,992.02 | 0.567 / 1.175 / 2.255 | 200,000 |

A separate 1,000-request queue trial processed 1,000 accepted orders in 12.71 s including drain, with 10 confirmations and no overselling. Mean admission-to-completion time was 5,960.29 ms. A separate probe on a dedicated durable queue measured 100 serial persistent publish confirmations after five warm-ups. P50 was 13.710 ms and P95 was 30.438 ms. The probe excludes SQL work and does not attribute all queue delay to the broker.

## Earlier execution matrix

The original verification below predates the regression pass. Captured samples and archived measurements remain available in the repository.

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

## Browser observations

The first standalone attempt lacked static assets at server startup. Copying .next/static before launching the server fixed the initial connection screen. The first 390 px capture revealed overlapping event tabs. Keeping each tab at intrinsic width and scrolling the tab row resolved this. A strict locator initially matched both the validation banner and Next.js route announcer. The regression now targets the validation banner explicitly.

The 3D viewport test checked the document width, intersecting topology labels, canvas availability and uncaught browser errors during a real mixed workload. The final short samples were 32 FPS at 1920×1080, 43 at 1440×900, 46 at 1366×768, 49 at 1280×720 and 44 at 1024×768. The 390×844 run used 2D. Headless frame rates varied across repetitions. No sustained 60 FPS claim follows from these readings.

## Reproduction and boundaries

Run the commands in the [README](../README.md) with independent test data. The [recorded audits](run-audits.json) contain nine fault cases, two comparison variants, the recorded demo and the worker interruption case. The [demo sample file](demo/samples.json) records roughly one observation per second. The MP4 trims the initial browser setup from a real Playwright capture. A separate regression test checked that seeking to the first retained frame leaves Performance and the JSON export at the full 500 requests. The browser suite downloaded JSON, CSV and Markdown files and checked the run ID and confirmation count against the history API.

A health probe failure and simulated exclusion can both remove an instance. In a shared-process queue benchmark 133 routed requests failed during one repetition, with samples showing no eligible app. The experiment was retained. Independent-process results cannot establish one root cause because resource contention and timing also changed. No source revision was available in the initially empty repository. The original native benchmark files predate process measurements. New runs report CPU and resident memory in the inspector.
