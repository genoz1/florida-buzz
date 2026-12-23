'use strict';

/**
 * Durable once-per-slot ledger. Claims are atomic via scheduled_job_runs.job_key.
 * A completed slot is never re-run. A fresh claim blocks a second dispatcher.
 * A stale claim or a failed run can be reclaimed.
 */

const crypto = require('node:crypto');

const DEFAULT_STALE_MS = 4 * 60 * 60 * 1000;

function slotKey(jobName, when = new Date(), timeZone = 'America/New_York') {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(when);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return `${jobName}:${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

function isUniqueViolation(error) {
  const code = String(error?.code || '');
  const message = String(error?.message || error || '');
  return code === '23505' || /duplicate key|unique constraint/i.test(message);
}

function createMemoryJobStore(seed = []) {
  const rows = new Map(seed.map((row) => [row.job_key, { ...row }]));
  return {
    rows,
    async insertClaim(row) {
      if (rows.has(row.job_key)) return { conflict: true };
      rows.set(row.job_key, { ...row });
      return { conflict: false };
    },
    async get(jobKey) {
      return rows.get(jobKey) ? { ...rows.get(jobKey) } : null;
    },
    async reclaim(jobKey, patch, predicate) {
      const current = rows.get(jobKey);
      if (!current || !predicate(current)) return null;
      const next = { ...current, ...patch };
      rows.set(jobKey, next);
      return { ...next };
    },
    async finish(jobKey, owner, status, finishedAt) {
      const current = rows.get(jobKey);
      if (!current || current.owner !== owner) return null;
      const next = { ...current, status, finished_at: finishedAt };
      rows.set(jobKey, next);
      return { ...next };
    },
  };
}

function createSupabaseJobStore(client) {
  return {
    async insertClaim(row) {
      const { error } = await client.from('scheduled_job_runs').insert(row);
      if (!error) return { conflict: false };
      if (isUniqueViolation(error)) return { conflict: true };
      throw new Error(error.message);
    },
    async get(jobKey) {
      const { data, error } = await client
        .from('scheduled_job_runs')
        .select('job_key, status, owner, claimed_at, finished_at, detail')
        .eq('job_key', jobKey)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data || null;
    },
    async reclaim(jobKey, patch, predicate) {
      const current = await this.get(jobKey);
      if (!current || !predicate(current)) return null;
      let query = client
        .from('scheduled_job_runs')
        .update(patch)
        .eq('job_key', jobKey)
        .eq('owner', current.owner)
        .eq('status', current.status);
      if (current.status === 'claimed') query = query.eq('claimed_at', current.claimed_at);
      const { data, error } = await query.select('job_key, status, owner, claimed_at, finished_at, detail').maybeSingle();
      if (error) throw new Error(error.message);
      return data || null;
    },
    async finish(jobKey, owner, status, finishedAt) {
      const { data, error } = await client
        .from('scheduled_job_runs')
        .update({ status, finished_at: finishedAt })
        .eq('job_key', jobKey)
        .eq('owner', owner)
        .eq('status', 'claimed')
        .select('job_key, status, owner, claimed_at, finished_at, detail')
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data || null;
    },
  };
}

function claimIsStale(row, nowMs, staleMs) {
  const claimedMs = Date.parse(row?.claimed_at || '') || 0;
  return !claimedMs || nowMs - claimedMs >= staleMs;
}

async function claimSlot(store, key, {
  owner = crypto.randomUUID(),
  now = new Date(),
  staleMs = DEFAULT_STALE_MS,
} = {}) {
  if (!store || !key) return { claimed: false, reason: 'ledger_unavailable' };
  const claimedAt = now.toISOString();
  const inserted = await store.insertClaim({
    job_key: key,
    status: 'claimed',
    owner,
    claimed_at: claimedAt,
    finished_at: null,
    detail: null,
  });
  if (!inserted.conflict) return { claimed: true, owner, reason: 'claimed' };

  const existing = await store.get(key);
  if (!existing) return { claimed: false, reason: 'claim_race' };
  if (existing.status === 'success') return { claimed: false, reason: 'completed' };
  if (existing.status === 'claimed' && !claimIsStale(existing, now.getTime(), staleMs)) {
    return { claimed: false, reason: 'in_progress' };
  }

  const reclaimed = await store.reclaim(
    key,
    { status: 'claimed', owner, claimed_at: claimedAt, finished_at: null },
    (row) => row.status === 'error' || (row.status === 'claimed' && claimIsStale(row, now.getTime(), staleMs))
  );
  if (reclaimed?.owner === owner) return { claimed: true, owner, reason: 'reclaimed' };
  return { claimed: false, reason: 'claim_race' };
}

async function finishSlot(store, key, owner, status) {
  if (!store || !key || !owner) return null;
  return store.finish(key, owner, status, new Date().toISOString());
}

module.exports = {
  DEFAULT_STALE_MS,
  slotKey,
  createMemoryJobStore,
  createSupabaseJobStore,
  claimSlot,
  finishSlot,
};
