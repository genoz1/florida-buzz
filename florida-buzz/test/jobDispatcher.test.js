'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { createMemoryJobStore, claimSlot, finishSlot } = require('../lib/jobLedger');
const { childExitResult, waitForChild } = require('../lib/childExit');
const { dueJobs, slotLedgerKey, dispatchDueJobs } = require('../scripts/job-dispatcher');

const FULL_ENV = {
  AI_CONTENT_SCHEDULES_ENABLED: 'true',
  OPENAI_API_KEY: 'configured',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_SERVICE_KEY: 'configured',
  FB_PAGE_ID: 'page',
  FB_PAGE_ACCESS_TOKEN: 'token',
  FB_PARK_REEL_ENABLED: 'true',
  FB_PARK_REEL_PUBLISH: 'true',
  PODCASTS_ENABLED: 'false',
  PODCASTS_WEEKLY_CRON_ENABLED: 'false',
  PODCASTS_YOUTUBE_ENABLED: 'false',
};

test('overlapping claims allow only one dispatcher to own a slot', async () => {
  const store = createMemoryJobStore();
  const [first, second] = await Promise.all([
    claimSlot(store, 'article-automation:2026-12-22T06:00', { owner: 'a' }),
    claimSlot(store, 'article-automation:2026-12-22T06:00', { owner: 'b' }),
  ]);
  const winners = [first, second].filter((result) => result.claimed);
  assert.equal(winners.length, 1);
  const loser = [first, second].find((result) => !result.claimed);
  assert.equal(loser.reason, 'in_progress');
});

test('a completed slot cannot be claimed again', async () => {
  const store = createMemoryJobStore();
  const claim = await claimSlot(store, 'park-reel-tip:2026-12-22T10:30', { owner: 'owner-1' });
  await finishSlot(store, 'park-reel-tip:2026-12-22T10:30', claim.owner, 'success');
  const again = await claimSlot(store, 'park-reel-tip:2026-12-22T10:30', { owner: 'owner-2' });
  assert.equal(again.claimed, false);
  assert.equal(again.reason, 'completed');
});

test('missed morning article slot is still recoverable after the old 50-minute window', () => {
  // 8:10am Eastern = 13:10 UTC on 22 Dec 2026. 6:00am is 130 minutes earlier.
  const jobs = dueJobs(new Date('2026-12-22T13:10:00.000Z'), FULL_ENV);
  assert.equal(jobs.some((job) => job.name === 'article-automation' && job.slotHour === 6), true);
  assert.equal(
    slotLedgerKey(jobs.find((job) => job.name === 'article-automation' && job.slotHour === 6)),
    'article-automation:2026-12-22T06:00'
  );
});

test('dispatcher caps each tick and leaves the rest for the next run', async () => {
  const store = createMemoryJobStore();
  const ran = [];
  const summary = await dispatchDueJobs({
    now: new Date('2026-12-22T13:10:00.000Z'),
    env: FULL_ENV,
    store,
    maxJobs: 2,
    dryRun: false,
    cutoverAt: Date.parse('2026-12-20T00:00:00.000Z'),
    logger: { log() {}, error() {} },
    runJob: async (job) => {
      ran.push(job.name);
      return { ok: true, code: 0 };
    },
  });
  assert.equal(ran.length, 2);
  assert.equal(summary.ran, 2);
  assert.ok(summary.deferred > 0);
});

test('signal termination is a failure, including a null exit code', async () => {
  assert.deepEqual(childExitResult(null, 'SIGTERM'), { ok: false, code: 1, signal: 'SIGTERM' });
  assert.deepEqual(childExitResult(0, null), { ok: true, code: 0, signal: null });
  assert.equal(childExitResult(2, null).ok, false);

  const child = spawn(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")']);
  const result = await waitForChild(child);
  assert.equal(result.ok, false);
  assert.equal(result.signal, 'SIGTERM');
});

test('YouTube worker wait treats a non-zero exit as failure', async () => {
  const child = new EventEmitter();
  const pending = waitForChild(child);
  child.emit('exit', 1, null);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 1);
});

test('dry run does not claim or mark scheduled jobs successful', async () => {
  const store = createMemoryJobStore();
  const summary = await dispatchDueJobs({
    now: new Date('2026-12-22T13:10:00.000Z'),
    env: FULL_ENV,
    store,
    maxJobs: 2,
    dryRun: true,
    cutoverAt: Date.parse('2026-12-20T00:00:00.000Z'),
    logger: { log() {}, error() {} },
    runJob: async () => {
      throw new Error('dry run must not execute jobs');
    },
  });
  assert.equal(summary.ran, 2);
  assert.equal(store.rows.size, 0);
});

test('failed attempts count toward the per-tick execution limit', async () => {
  const store = createMemoryJobStore();
  const ran = [];
  const summary = await dispatchDueJobs({
    now: new Date('2026-12-22T13:10:00.000Z'),
    env: FULL_ENV,
    store,
    maxJobs: 2,
    dryRun: false,
    cutoverAt: Date.parse('2026-12-20T00:00:00.000Z'),
    logger: { log() {}, error() {} },
    runJob: async (job) => {
      ran.push(job.name);
      return { ok: false, code: 1 };
    },
  });
  assert.equal(ran.length, 2);
  assert.equal(summary.failed, 2);
  assert.equal(summary.ran, 0);
  assert.ok(summary.deferred > 0);
});

test('pre-cutover completed slots are reconciled and not executed again', async () => {
  const store = createMemoryJobStore();
  const ran = [];
  const summary = await dispatchDueJobs({
    now: new Date('2026-12-22T13:10:00.000Z'),
    env: FULL_ENV,
    store,
    maxJobs: 8,
    dryRun: false,
    cutoverAt: Date.parse('2026-12-22T12:00:00.000Z'),
    slotCompleted: async () => true,
    logger: { log() {}, error() {} },
    runJob: async (job) => {
      ran.push(`${job.name}:${job.slotHour}`);
      return { ok: true, code: 0 };
    },
  });
  assert.equal(ran.some((name) => name.startsWith('article-automation:6')), false);
  assert.equal(store.rows.get('article-automation:2026-12-22T06:00')?.status, 'success');
  assert.equal(store.rows.get('article-automation:2026-12-22T06:00')?.detail, 'pre-cutover-complete');
  assert.ok(summary.skipped > 0);
});

test('a missed pre-cutover slot is recovered once and then skipped', async () => {
  const store = createMemoryJobStore();
  const ran = [];
  const options = {
    now: new Date('2026-12-22T13:10:00.000Z'),
    env: FULL_ENV,
    store,
    maxJobs: 1,
    dryRun: false,
    cutoverAt: Date.parse('2026-12-22T12:00:00.000Z'),
    slotCompleted: async (job) => slotLedgerKey(job) !== 'article-automation:2026-12-22T06:00',
    logger: { log() {}, error() {} },
    runJob: async (job) => {
      ran.push(slotLedgerKey(job));
      return { ok: true, code: 0 };
    },
  };
  const first = await dispatchDueJobs(options);
  assert.deepEqual(ran, ['article-automation:2026-12-22T06:00']);
  assert.equal(first.ran, 1);
  const second = await dispatchDueJobs(options);
  assert.equal(ran.filter((key) => key === 'article-automation:2026-12-22T06:00').length, 1);
  assert.equal(second.ran, 1);
  assert.notEqual(ran[1], 'article-automation:2026-12-22T06:00');
});

test('overlapping dispatchers cannot run different heavy jobs at the same time', async () => {
  const store = createMemoryJobStore();
  let active = 0;
  let maxActive = 0;
  const runJob = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 40));
    active -= 1;
    return { ok: true, code: 0 };
  };
  const shared = {
    now: new Date('2026-12-22T13:10:00.000Z'),
    env: FULL_ENV,
    store,
    maxJobs: 1,
    dryRun: false,
    cutoverAt: Date.parse('2026-12-20T00:00:00.000Z'),
    logger: { log() {}, error() {} },
    runJob,
  };
  const [first, second] = await Promise.all([
    dispatchDueJobs(shared),
    dispatchDueJobs(shared),
  ]);
  assert.equal(maxActive, 1);
  assert.equal([first, second].filter((summary) => summary.locked).length, 1);
  assert.equal(first.ran + second.ran, 1);
});

test('live dispatch refuses to run without an explicit cutover timestamp', async () => {
  await assert.rejects(
    () => dispatchDueJobs({
      now: new Date('2026-12-22T13:10:00.000Z'),
      env: FULL_ENV,
      store: createMemoryJobStore(),
      dryRun: false,
      logger: { log() {}, error() {} },
    }),
    /FB_DISPATCH_CUTOVER_AT/
  );
});

test('dispatcher catalog still covers the existing heavy schedules', () => {
  const jobs = dueJobs(new Date('2026-12-23T03:10:00.000Z'), FULL_ENV, 26);
  const names = new Set(jobs.map((job) => job.name));
  for (const name of [
    'article-automation',
    'evergreen-guides',
    'image-repair',
    'park-reel-tip',
    'park-reel-news',
    'park-reel-catchup-am',
    'park-reel-catchup-pm',
  ]) {
    assert.equal(names.has(name), true, name);
  }
});
