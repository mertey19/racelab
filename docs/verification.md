# Local verification record

Test date 2026-12-13 in Europe/Istanbul. All workload figures come from local measurements. Captured samples and unaggregated results are checked in separately from the implementation.

## Execution matrix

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
| Frontend | pnpm lint, typecheck, test, build | Passed including 9 Vitest tests and a Next.js standalone production build |
| Chromium | Playwright against the production bundle and running Go services | 9 tests passed, including renderer controls, replay totals, frame export and the mobile inspector |
| Compose | docker compose config --quiet and docker compose --profile full config --quiet | Passed |
| Containers | docker compose up --build and Testcontainers | Blocked by missing Docker Engine on both Windows pipes. WSL Ubuntu returned E_UNEXPECTED |
| Kubernetes and hosted CI | Source configuration only | No deployment or hosted run |

## Browser observations

The first standalone attempt lacked static assets at server startup. Copying .next/static before launching the server fixed the initial connection screen. The first 390 px capture revealed overlapping event tabs. Keeping each tab at intrinsic width and scrolling the tab row resolved this. A strict locator initially matched both the validation banner and Next.js route announcer. The regression now targets the validation banner explicitly.

The 3D viewport test checked the document width, intersecting topology labels, canvas availability and uncaught browser errors during a real mixed workload. The final short samples were 27 FPS at 1920×1080, 34 at 1440×900, 38 at 1366×768, 39 at 1280×720 and 45 at 1024×768. The 390×844 run used 2D. Headless frame rates varied across repetitions. No sustained 60 FPS claim follows from these readings.

## Reproduction and boundaries

Run the commands in the [README](../README.md) with independent test data. The [recorded audits](run-audits.json) contain nine fault cases, two comparison variants, the recorded demo and the worker interruption case. The [demo sample file](demo/samples.json) records roughly one observation per second. The MP4 trims the initial browser setup from a real Playwright capture. A separate regression test checked that seeking to the first retained frame leaves Performance and the JSON export at the full 500 requests. The browser suite downloaded JSON, CSV and Markdown files and checked the run ID and confirmation count against the history API.

A health probe failure and simulated exclusion can both remove an instance. In a shared-process queue benchmark 133 routed requests failed during one repetition, with samples showing no eligible app. The experiment was retained. Independent-process results cannot establish one root cause because resource contention and timing also changed. No source revision was available in the initially empty repository. OS-level resource usage and container limits were unavailable for the native benchmarks.
