CREATE TABLE IF NOT EXISTS experiments(
 id text primary key, created timestamptz default now(), config jsonb not null,
 state text not null default 'ready', result jsonb);
CREATE TABLE IF NOT EXISTS ticket_inventory(
 id text primary key references experiments, stock integer not null check(stock>=0), version bigint default 0);
CREATE TABLE IF NOT EXISTS reservations(
 id text references experiments, token text, booked timestamptz default now(), primary key(id,token));
CREATE TABLE IF NOT EXISTS outbox(
 id text references experiments, token text, created timestamptz default now(), sent boolean default false,
 outcome text, finished timestamptz, primary key(id,token));
CREATE INDEX IF NOT EXISTS pending ON outbox(created) where not sent;
CREATE TABLE IF NOT EXISTS snapshots(id text references experiments, seq int, frame jsonb, primary key(id,seq));
