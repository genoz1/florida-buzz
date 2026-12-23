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
