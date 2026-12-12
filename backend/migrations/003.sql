CREATE TABLE worker_status (
    id text PRIMARY KEY,
    connected integer NOT NULL,
    target integer NOT NULL,
    max_consumers integer NOT NULL,
    sampled timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX unsettled_orders ON outbox(id) WHERE outcome IS NULL;
CREATE INDEX unreported_runs ON experiments(state) WHERE state IN ('running','interrupted');
