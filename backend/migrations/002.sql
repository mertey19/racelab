ALTER TABLE outbox ADD COLUMN traceparent text, ADD COLUMN worker_ms double precision, ADD COLUMN queries int;
ALTER TABLE experiments ADD COLUMN pause_until timestamptz, ADD COLUMN reduced_until timestamptz;
CREATE INDEX experiment_history ON experiments(created desc);
