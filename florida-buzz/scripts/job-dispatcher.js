#!/usr/bin/env node
'use strict';

/**
 * Serial heavy-job dispatcher for a DigitalOcean scheduled job (every 15 minutes).
 * Runs due heavy work one at a time, records each slot in post_log, and recovers
 * YouTube boards. Safe to re-run: completed slots are skipped.
 *
 *   node scripts/job-dispatcher.js
 *   DRY_RUN=true node scripts/job-dispatcher.js
 */

require('dotenv').config();

const { spawn } = require('child_process');
const path = require('path');
const { getScheduleFlags } = require('../lib/scheduleConfig');
const { DINING_PARKS } = require('../lib/jobCatalog');
const { hasCompletedSlot, markSlot } = require('../lib/jobLedger');
const { logSnapshot, startResourceMonitor } = require('../lib/resourceMonitor');
const { getStillsBoard, allStillsApproved } = require('../lib/podcasts/youtubeStillsReview');

const DRY_RUN = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const TZ = 'America/New_York';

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

/** Slot is due if it has started and is still inside the catch-up window. */
function due(hour, minute, slotHour, slotMinute, windowMin = 50) {
  const now = hour * 60 + minute;
  const slot = slotHour * 60 + slotMinute;
  return now >= slot && now - slot <= windowMin;
}

function slotLedgerKey(job, now = new Date()) {
  const name = job.park ? `${job.name}:${job.park}` : job.name;
  const hh = String(job.slotHour).padStart(2, '0');
  const mm = String(Math.max(0, job.slotMinute)).padStart(2, '0');
  return `${name}:${easternDateStamp(now)}T${hh}:${mm}`;
}

function dueJobs(now = new Date(), env = process.env) {
  const flags = getScheduleFlags(env);
  const clock = easternParts(now);
  const jobs = [];
  const quarter = clock.minute - (clock.minute % 15);

  if (flags.articleAutomation) {
    for (const hour of [6, 11, 15, 19]) {
      if (due(clock.hour, clock.minute, hour, 0)) {
        jobs.push({ name: 'article-automation', slotHour: hour, slotMinute: 0 });
      }
    }
  }
  if (flags.evergreenGuides) {
    for (const hour of [7, 12, 17, 22]) {
      if (due(clock.hour, clock.minute, hour, 45)) {
        jobs.push({ name: 'evergreen-guides', slotHour: hour, slotMinute: 45 });
      }
    }
  }
  if (flags.imageRepair) {
    for (const hour of [2, 6, 10, 14, 18, 22]) {
      if (due(clock.hour, clock.minute, hour, 30)) {
        jobs.push({ name: 'image-repair', slotHour: hour, slotMinute: 30 });
      }
    }
  }
  if (flags.diningDirectoryResearch && clock.day === 1 && due(clock.hour, clock.minute, 5, 0, 90)) {
    for (const park of DINING_PARKS) {
      jobs.push({ name: 'dining-directory', park, slotHour: 5, slotMinute: 0 });
    }
  }
  if (env.PODCASTS_ENABLED !== 'false' && env.PODCASTS_WEEKLY_CRON_ENABLED !== 'false') {
    jobs.push({ name: 'podcast-weekly', slotHour: clock.hour, slotMinute: quarter });
  }
  if (flags.facebookParkReel) {
    if (due(clock.hour, clock.minute, 10, 30)) {
      jobs.push({ name: 'park-reel-tip', slotHour: 10, slotMinute: 30 });
    }
    if (due(clock.hour, clock.minute, 19, 0)) {
      jobs.push({ name: 'park-reel-news', slotHour: 19, slotMinute: 0 });
    }
    if (env.FB_PARK_REEL_PUBLISH === 'true') {
      if (due(clock.hour, clock.minute, 14, 0)) {
        jobs.push({ name: 'park-reel-catchup-am', run: 'park-reel-tip', slotHour: 14, slotMinute: 0 });
      }
      if (due(clock.hour, clock.minute, 20, 0)) {
        jobs.push({ name: 'park-reel-catchup-pm', run: 'park-reel-news', slotHour: 20, slotMinute: 0 });
      }
    }
  }
  if (env.PODCASTS_YOUTUBE_ENABLED === 'true') {
    jobs.push({ name: 'youtube-recover', slotHour: clock.hour, slotMinute: quarter });
  }
  return jobs;
}

function runNamed(job) {
  const args = ['scripts/run-job.js', job.run || job.name];
  if (job.park) args.push('--park', job.park);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, FB_PROCESS_ROLE: 'jobs' },
      stdio: 'inherit',
    });
    child.on('exit', (code) => resolve(code || 0));
    child.on('error', () => resolve(1));
  });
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

async function main() {
  startResourceMonitor({ label: 'dispatcher', intervalMs: 60000 });
  const now = new Date();
  const jobs = dueJobs(now);
  console.log(`[dispatcher] due=${jobs.map((job) => (job.park ? `${job.name}:${job.park}` : job.name)).join(',') || '(none)'}`);

  let client = null;
  try {
    client = require('../lib/supabase').supabase;
  } catch {
    client = null;
  }

  for (const job of jobs) {
    const keyForSlot = slotLedgerKey(job, now);
    if (client) {
      try {
        if (await hasCompletedSlot(client, keyForSlot)) {
          console.log(`[dispatcher] skip completed ${keyForSlot}`);
          continue;
        }
      } catch (err) {
        console.warn(`[dispatcher] ledger read failed: ${err.message}`);
      }
    }
    if (DRY_RUN) {
      console.log(`[dispatcher] dry-run ${keyForSlot}`);
      continue;
    }
    logSnapshot(console, { event: 'dispatch', job: job.name });
    const code = await runNamed(job);
    if (client) {
      await markSlot(client, keyForSlot, code === 0 ? 'success' : 'error').catch((err) => {
        console.warn(`[dispatcher] ledger write failed: ${err.message}`);
      });
    }
  }

  const waiting = await approvedYoutubeBoardsWaiting();
  for (const episode of waiting) {
    console.log(`[dispatcher] YouTube create pending for episode ${episode.id}`);
    if (DRY_RUN) continue;
    await new Promise((resolve) => {
      const child = spawn(process.execPath, ['scripts/podcast-youtube-render-worker.js', episode.id], {
        cwd: path.join(__dirname, '..'),
        env: {
          ...process.env,
          FB_PROCESS_ROLE: 'jobs',
          FFMPEG_THREADS: process.env.FFMPEG_THREADS || '1',
        },
        stdio: 'inherit',
      });
      child.on('exit', () => resolve());
      child.on('error', () => resolve());
    });
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}

module.exports = { dueJobs, easternParts, due, slotLedgerKey };
