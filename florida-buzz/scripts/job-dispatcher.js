#!/usr/bin/env node
'use strict';

/**
 * Serial heavy-job dispatcher for a DigitalOcean scheduled job (every 15 minutes).
 * Claims each slot atomically, recovers missed slots inside a bounded lookback,
 * and treats signal termination as failure.
 *
 *   node scripts/job-dispatcher.js
 *   DRY_RUN=true node scripts/job-dispatcher.js
 */

require('dotenv').config();

const { spawn } = require('child_process');
const path = require('path');
const { getScheduleFlags } = require('../lib/scheduleConfig');
const { DINING_PARKS } = require('../lib/jobCatalog');
const {
  createSupabaseJobStore,
  claimSlot,
  finishSlot,
  recordReconciledSuccess,
  acquireGlobalLock,
  releaseGlobalLock,
} = require('../lib/jobLedger');
const { waitForChild } = require('../lib/childExit');
const { logSnapshot, startResourceMonitor } = require('../lib/resourceMonitor');
const { getStillsBoard, allStillsApproved } = require('../lib/podcasts/youtubeStillsReview');
const { parseCutoverAt, isPreCutover, nextSlotMs, defaultSlotCompleted } = require('../lib/dispatchCutover');

const DRY_RUN = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const TZ = 'America/New_York';
const LOOKBACK_HOURS = Math.max(1, Number(process.env.FB_DISPATCH_LOOKBACK_HOURS || 26));
const MAX_JOBS_PER_TICK = Math.max(1, Number(process.env.FB_DISPATCH_MAX_JOBS || 4));

function easternParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TZ,
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((part) => part.type === type)?.value;
  return {
    weekday: get('weekday'),
    year: get('year'),
    month: get('month'),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
  };
}

function easternDateStamp(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function due(hour, minute, slotHour, slotMinute, windowMin = 50) {
  const now = hour * 60 + minute;
  const slot = slotHour * 60 + slotMinute;
  return now >= slot && now - slot <= windowMin;
}

function slotLedgerKey(job, now = new Date()) {
  const name = job.park ? `${job.name}:${job.park}` : job.name;
  const date = job.dateStamp || easternDateStamp(now);
  const hh = String(job.slotHour).padStart(2, '0');
  const mm = String(Math.max(0, job.slotMinute)).padStart(2, '0');
  return `${name}:${date}T${hh}:${mm}`;
}

function slotInstantMs(dateStamp, slotHour, slotMinute) {
  const hh = String(slotHour).padStart(2, '0');
  const mm = String(slotMinute).padStart(2, '0');
  for (const offset of ['-05:00', '-04:00']) {
    const ts = Date.parse(`${dateStamp}T${hh}:${mm}:00${offset}`);
    const parts = easternParts(new Date(ts));
    const stamp = `${parts.year}-${parts.month}-${String(parts.day).padStart(2, '0')}`;
    if (stamp === dateStamp && parts.hour === slotHour && parts.minute === slotMinute) return ts;
  }
  throw new Error(`Could not resolve Eastern slot ${dateStamp} ${slotHour}:${slotMinute}`);
}

function lookbackDateStamps(now, lookbackHours) {
  const stamps = new Set();
  const start = now.getTime() - lookbackHours * 60 * 60 * 1000;
  for (let ts = start; ts <= now.getTime(); ts += 6 * 60 * 60 * 1000) {
    stamps.add(easternDateStamp(new Date(ts)));
  }
  stamps.add(easternDateStamp(now));
  return [...stamps];
}

function slotsForDate(dateStamp, env) {
  const flags = getScheduleFlags(env);
  const day = Number(dateStamp.slice(8, 10));
  const jobs = [];
  const add = (job) => jobs.push({ ...job, dateStamp });

  if (flags.articleAutomation) {
    for (const hour of [6, 11, 15, 19]) add({ name: 'article-automation', slotHour: hour, slotMinute: 0 });
  }
  if (flags.evergreenGuides) {
    for (const hour of [7, 12, 17, 22]) add({ name: 'evergreen-guides', slotHour: hour, slotMinute: 45 });
  }
  if (flags.imageRepair) {
    for (const hour of [2, 6, 10, 14, 18, 22]) add({ name: 'image-repair', slotHour: hour, slotMinute: 30 });
  }
  if (flags.diningDirectoryResearch && day === 1) {
    for (const park of DINING_PARKS) add({ name: 'dining-directory', park, slotHour: 5, slotMinute: 0 });
  }
  if (flags.facebookParkReel) {
    add({ name: 'park-reel-tip', slotHour: 10, slotMinute: 30 });
    add({ name: 'park-reel-news', slotHour: 19, slotMinute: 0 });
    if (env.FB_PARK_REEL_PUBLISH === 'true') {
      add({ name: 'park-reel-catchup-am', run: 'park-reel-tip', slotHour: 14, slotMinute: 0 });
      add({ name: 'park-reel-catchup-pm', run: 'park-reel-news', slotHour: 20, slotMinute: 0 });
    }
  }
  return jobs;
}

function dueJobs(now = new Date(), env = process.env, lookbackHours = LOOKBACK_HOURS) {
  const clock = easternParts(now);
  const quarter = clock.minute - (clock.minute % 15);
  const startMs = now.getTime() - lookbackHours * 60 * 60 * 1000;
  const jobs = [];

  for (const dateStamp of lookbackDateStamps(now, lookbackHours)) {
    for (const job of slotsForDate(dateStamp, env)) {
      const slotMs = slotInstantMs(dateStamp, job.slotHour, job.slotMinute);
      if (slotMs <= now.getTime() && slotMs >= startMs) jobs.push(job);
    }
  }

  if (env.PODCASTS_ENABLED !== 'false' && env.PODCASTS_WEEKLY_CRON_ENABLED !== 'false') {
    jobs.push({
      name: 'podcast-weekly',
      slotHour: clock.hour,
      slotMinute: quarter,
      dateStamp: easternDateStamp(now),
    });
  }
  if (env.PODCASTS_YOUTUBE_ENABLED === 'true') {
    jobs.push({
      name: 'youtube-recover',
      slotHour: clock.hour,
      slotMinute: quarter,
      dateStamp: easternDateStamp(now),
    });
  }

  jobs.sort((a, b) => slotInstantMs(a.dateStamp, a.slotHour, a.slotMinute) - slotInstantMs(b.dateStamp, b.slotHour, b.slotMinute));
  return jobs;
}

function runNamed(job, spawnImpl = spawn) {
  const args = ['scripts/run-job.js', job.run || job.name];
  if (job.park) args.push('--park', job.park);
  const child = spawnImpl(process.execPath, args, {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, FB_PROCESS_ROLE: 'jobs' },
    stdio: 'inherit',
  });
  return waitForChild(child);
}

async function approvedYoutubeBoardsWaiting(env = process.env) {
  if (env.PODCASTS_YOUTUBE_ENABLED !== 'true') return [];
  try {
    const { createClient } = require('@supabase/supabase-js');
    const { DISNEY_SHOW_SLUG } = require('../lib/podcasts/config');
    const { createStore } = require('../lib/podcasts/store');
    const url = env.SUPABASE_URL;
    const key = env.SUPABASE_SERVICE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return [];
    const store = createStore(createClient(url, key, { auth: { persistSession: false } }));
    const show = await store.getShow(DISNEY_SHOW_SLUG);
    if (!show) return [];
    const episodes = typeof store.listEpisodesForRecovery === 'function'
      ? await store.listEpisodesForRecovery(show.id)
      : await store.listEpisodes(show.id);
    return episodes.filter((episode) => {
      const board = getStillsBoard(episode);
      return episode.status === 'published'
        && !board.youtube_url
        && board.status === 'approved'
        && allStillsApproved(board);
    });
  } catch (err) {
    console.warn('[dispatcher] YouTube board scan failed:', err.message);
    return [];
  }
}

async function runYoutubeWorker(episodeId, spawnImpl = spawn) {
  const child = spawnImpl(process.execPath, ['scripts/podcast-youtube-render-worker.js', episodeId], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      FB_PROCESS_ROLE: 'jobs',
      FFMPEG_THREADS: process.env.FFMPEG_THREADS || '1',
    },
    stdio: 'inherit',
  });
  return waitForChild(child);
}

function attemptsUsed(summary) {
  return summary.ran + summary.failed;
}

async function dispatchDueJobs({
  now = new Date(),
  env = process.env,
  store,
  client = null,
  runJob = runNamed,
  dryRun = DRY_RUN,
  maxJobs = MAX_JOBS_PER_TICK,
  cutoverAt = undefined,
  slotCompleted = null,
  serialize = !dryRun,
  logger = console,
} = {}) {
  if (!store) throw new Error('Dispatcher requires an atomic job ledger');
  const cutoverMs = cutoverAt === undefined ? parseCutoverAt(env) : cutoverAt;
  if (!dryRun && !Number.isFinite(cutoverMs)) {
    throw new Error('Dispatcher requires FB_DISPATCH_CUTOVER_AT before it can execute jobs');
  }

  let lockOwner = null;
  if (serialize) {
    const lock = await acquireGlobalLock(store, { now });
    if (!lock.claimed) {
      logger.log(`[dispatcher] skip tick: global lock ${lock.reason}`);
      return { ran: 0, skipped: 1, failed: 0, deferred: 0, locked: true };
    }
    lockOwner = lock.owner;
  }

  try {
    const jobs = dueJobs(now, env);
    logger.log(`[dispatcher] recoverable=${jobs.map((job) => slotLedgerKey(job, now)).join(',') || '(none)'}`);
    const summary = { ran: 0, skipped: 0, failed: 0, deferred: 0 };

    for (const job of jobs) {
      if (attemptsUsed(summary) >= maxJobs) {
        summary.deferred += 1;
        continue;
      }
      const key = slotLedgerKey(job, now);
      const slotMs = slotInstantMs(job.dateStamp, job.slotHour, job.slotMinute);

      if (!dryRun && isPreCutover(slotMs, cutoverMs)) {
        const existing = await store.get(key);
        if (existing?.status === 'success') {
          summary.skipped += 1;
          logger.log(`[dispatcher] skip ${key}: completed`);
          continue;
        }
        const windowEnd = Math.min(cutoverMs, nextSlotMs(job, slotMs, slotInstantMs));
        let completed = null;
        try {
          completed = slotCompleted
            ? await slotCompleted(job, slotMs, windowEnd)
            : await defaultSlotCompleted(client, job, slotMs, windowEnd);
        } catch (err) {
          logger.error(`[dispatcher] reconcile ${key} failed: ${err.message}`);
          completed = null;
        }
        if (completed === true) {
          await recordReconciledSuccess(store, key, { now, detail: 'pre-cutover-complete' });
          summary.skipped += 1;
          logger.log(`[dispatcher] reconciled ${key}: already completed before cutover`);
          continue;
        }
        if (completed !== false) {
          summary.skipped += 1;
          logger.log(`[dispatcher] skip ${key}: pre-cutover completion unverified`);
          continue;
        }
        logger.log(`[dispatcher] missed before cutover ${key}: recovering once`);
      }

      if (dryRun) {
        logger.log(`[dispatcher] dry-run ${key}`);
        summary.ran += 1;
        continue;
      }

      const claim = await claimSlot(store, key, { now });
      if (!claim.claimed) {
        summary.skipped += 1;
        logger.log(`[dispatcher] skip ${key}: ${claim.reason}`);
        continue;
      }
      logSnapshot(logger, { event: 'dispatch', job: job.name });
      const result = await runJob(job);
      const ok = result?.ok === true;
      await finishSlot(store, key, claim.owner, ok ? 'success' : 'error');
      if (ok) summary.ran += 1;
      else {
        summary.failed += 1;
        logger.error(`[dispatcher] ${key} failed code=${result?.code} signal=${result?.signal || ''}`);
      }
    }
    return summary;
  } finally {
    if (lockOwner) await releaseGlobalLock(store, lockOwner);
  }
}

async function main() {
  startResourceMonitor({ label: 'dispatcher', intervalMs: 60000 });
  const client = require('../lib/supabase').supabase;
  if (!client) throw new Error('Dispatcher requires Supabase to claim scheduled jobs');
  const store = createSupabaseJobStore(client);
  if (!DRY_RUN) parseCutoverAt(process.env);
  const lock = DRY_RUN ? { claimed: true, owner: null } : await acquireGlobalLock(store);
  if (!lock.claimed) {
    console.log(`[dispatcher] skip tick: global lock ${lock.reason}`);
    return;
  }

  let summary = { ran: 0, skipped: 0, failed: 0, deferred: 0 };
  try {
    summary = await dispatchDueJobs({ store, client, serialize: false });

    const waiting = await approvedYoutubeBoardsWaiting();
    for (const episode of waiting) {
      console.log(`[dispatcher] YouTube create pending for episode ${episode.id}`);
      if (DRY_RUN) continue;
      const result = await runYoutubeWorker(episode.id);
      if (!result.ok) {
        summary.failed += 1;
        console.error(`[dispatcher] YouTube worker failed for ${episode.id}: code=${result.code} signal=${result.signal || ''}`);
      }
    }
  } finally {
    if (lock.owner) await releaseGlobalLock(store, lock.owner);
  }

  console.log(`[dispatcher] summary ${JSON.stringify(summary)}`);
  if (summary.failed > 0) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = {
  dueJobs,
  easternParts,
  due,
  slotLedgerKey,
  slotInstantMs,
  dispatchDueJobs,
  runNamed,
  runYoutubeWorker,
};
