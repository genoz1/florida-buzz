-- Dispatcher ledger used for atomic slot claims and the global heavy-job lock.
-- Safe to apply when 20261223013000_scheduled_job_runs.sql is already present.
-- Reserved job_key `dispatcher:global` serializes overlapping dispatcher ticks.
-- Pre-cutover reconciliation writes status=success with detail `pre-cutover-complete`.
create table if not exists public.scheduled_job_runs (
  job_key text primary key,
  status text not null check (status in ('claimed', 'success', 'error')),
  owner text not null,
  claimed_at timestamptz not null default now(),
  finished_at timestamptz,
  detail text
);

alter table public.scheduled_job_runs enable row level security;

comment on table public.scheduled_job_runs is
  'Dispatcher slot ledger. job_key dispatcher:global is the cross-instance heavy-job lock.';
