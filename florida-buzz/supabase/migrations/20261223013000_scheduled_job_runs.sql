-- Durable dispatcher ledger. Primary key makes the claim insert atomic so two
-- overlapping job runners cannot both execute the same scheduled slot.
create table if not exists public.scheduled_job_runs (
  job_key text primary key,
  status text not null check (status in ('claimed', 'success', 'error')),
  owner text not null,
  claimed_at timestamptz not null default now(),
  finished_at timestamptz,
  detail text
);

alter table public.scheduled_job_runs enable row level security;
