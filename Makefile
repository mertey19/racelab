.PHONY: setup up dev full down test test-race lint benchmark demo logs reset
setup:
	docker compose config --quiet
	docker compose build
up dev:
	docker compose up --build
full:
	OTEL_EXPORTER_OTLP_ENDPOINT=http://jaeger:4318 docker compose --profile full up --build
down:
	docker compose --profile full down
test:
	cd backend && go test ./...
	cd apps/web && pnpm test
test-race:
	cd backend && go test -race ./...
lint:
	cd backend && go vet ./...
	cd apps/web && pnpm lint && pnpm typecheck
benchmark:
	node benchmarks/run.mjs
demo:
	node benchmarks/run.mjs --demo
logs:
	docker compose logs --follow
reset:
	@echo "Restarting services and preserving history"
	docker compose down
	docker compose up --build -d --wait
