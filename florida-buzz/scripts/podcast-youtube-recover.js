#!/usr/bin/env node
'use strict';

/**
 * Diagnose + recover Florida Buzz YouTube create-from-stills boards.
 *
 * Usage:
 *   node scripts/podcast-youtube-recover.js              # print recent boards
 *   node scripts/podcast-youtube-recover.js --recover     # recover stuck/failed and requeue create
 *   node scripts/podcast-youtube-recover.js --episode <id|slug>
 *   DRY_RUN=true node scripts/podcast-youtube-recover.js --recover
 *
 * Requires Florida Buzz Supabase service credentials (never ROOK).
 */

require('dotenv').config();

const { createClient } = require('@supabase/supabase-js');
const { DISNEY_SHOW_SLUG, config } = require('../lib/podcasts/config');
const { createStore } = require('../lib/podcasts/store');
const { getStillsBoard, createYoutubeStillsReview } = require('../lib/podcasts/youtubeStillsReview');
const { recoverStuckPodcastWork } = require('../lib/podcasts/recoverStuck');
const { createVideoPipeline } = require('../lib/podcasts/videoPipeline');

const FB_REF = 'tcrfirzjcjvfmiepgbjh';
const ROOK_REF = 'nazycunakcwfmusmiybd';

function envSet(name) {
  return process.env[name] ? 'SET' : 'unset';
}

function printEnvPresence() {
  const names = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_KEY',
    'SUPABASE_SERVICE_ROLE_KEY',
    'FLORIDA_BUZZ_SUPABASE_URL',
    'FLORIDA_BUZZ_SUPABASE_SERVICE_KEY',
    'ADMIN_PASSWORD',
    'DIGITALOCEAN_ACCESS_TOKEN',
    'DIGITALOCEAN_TOKEN',
    'YOUTUBE_CLIENT_ID',
    'YOUTUBE_CLIENT_SECRET',
    'YOUTUBE_REFRESH_TOKEN',
    'YOUTUBE_CHANNEL_ID',
    'PODCASTS_YOUTUBE_ENABLED',
    'PODCASTS_YOUTUBE_PRIVACY',
    'PODCASTS_YOUTUBE_BUILDING_STALE_MS',
    'PODCASTS_YOUTUBE_RETRY_STALE_MS',
    'PODCASTS_YOUTUBE_GENERATING_STALE_MS',
  ];
  console.log('Env presence (values hidden):');
  for (const name of names) console.log(`  ${name}=${envSet(name)}`);
}

function resolveSupabase() {
  const url =
    process.env.FLORIDA_BUZZ_SUPABASE_URL
    || process.env.SUPABASE_URL
    || '';
  const key =
    process.env.FLORIDA_BUZZ_SUPABASE_SERVICE_KEY
    || process.env.SUPABASE_SERVICE_KEY
    || process.env.SUPABASE_SERVICE_ROLE_KEY
    || '';
  if (!url || !key) {
    throw new Error('Missing Supabase credentials (SUPABASE_URL + SUPABASE_SERVICE_KEY)');
  }
  if (!url.includes(FB_REF)) {
    throw new Error(`Refusing non-Florida-Buzz Supabase URL: ${url}`);
  }
  if (url.includes(ROOK_REF)) throw new Error('Refusing ROOK Supabase project');
  return { url, key };
}

function summarizeBoard(episode) {
  const board = getStillsBoard(episode);
  return {
    id: episode.id,
    slug: episode.slug,
    title: episode.title,
    status: episode.status,
    published_at: episode.published_at || null,
    updated_at: episode.updated_at || null,
    board_status: board.status,
    board_updated_at: board.updated_at,
    board_last_error: board.last_error,
    youtube_url: board.youtube_url,
    stills_total: board.items.length,
    stills_approved: board.items.filter((i) => i.status === 'approved').length,
  };
}

function parseArgs(argv) {
  const out = { recover: false, episode: null, limit: 12, dryRun: String(process.env.DRY_RUN || '').toLowerCase() === 'true' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--recover') out.recover = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--episode') out.episode = argv[++i];
    else if (arg === '--limit') out.limit = Math.max(1, Number(argv[++i]) || 12);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  printEnvPresence();

  const { url, key } = resolveSupabase();
  const client = createClient(url, key, { auth: { persistSession: false } });
  const store = createStore(client);
  const cfg = config(process.env);
  const show = await store.getShow(DISNEY_SHOW_SLUG);
  if (!show) throw new Error(`Show not found: ${DISNEY_SHOW_SLUG}`);

  let episodes = await store.listEpisodes(show.id);
  if (args.episode) {
    const needle = String(args.episode).trim();
    episodes = episodes.filter((ep) => ep.id === needle || ep.slug === needle);
    if (!episodes.length) {
      const byId = await store.getEpisodeById(needle).catch(() => null);
      const bySlug = await store.getEpisode(DISNEY_SHOW_SLUG, needle).catch(() => null);
      episodes = [byId, bySlug].filter(Boolean);
    }
  } else {
    episodes = episodes.slice(0, args.limit);
  }

  console.log(`\nEpisodes (${episodes.length}) for ${DISNEY_SHOW_SLUG}:`);
  const rows = episodes.map(summarizeBoard);
  for (const row of rows) {
    console.log(
      JSON.stringify(
        {
          id: row.id,
          title: row.title,
          status: row.status,
          board_status: row.board_status,
          board_last_error: row.board_last_error,
          youtube_url: row.youtube_url,
          board_updated_at: row.board_updated_at,
          stills: `${row.stills_approved}/${row.stills_total}`,
        },
        null,
        0
      )
    );
  }

  if (!args.recover) {
    console.log('\nPass --recover to reset stuck boards and queue create-from-stills.');
    return;
  }

  if (args.dryRun) {
    console.log('\nDRY_RUN=true — skipping recover / queue.');
    return;
  }

  if (!cfg.youtubeEnabled) {
    console.warn('PODCASTS_YOUTUBE_ENABLED is not true in this process; create may skip.');
  }

  let aiText = null;
  try {
    aiText = require('../lib/aiText');
  } catch {
    aiText = null;
  }
  let ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';
  try {
    ffmpegPath = require('ffmpeg-static');
  } catch {
    /* keep env/default */
  }
  const videoPipeline = createVideoPipeline({
    store,
    cfg,
    supabase: client,
    aiText,
    ffmpegPath,
  });
  const stillsReview = createYoutubeStillsReview({ store, cfg, videoPipeline });
  const queued = [];

  // Force immediate recovery thresholds for this one-shot admin script.
  const recovered = await recoverStuckPodcastWork(store, {
    showSlug: DISNEY_SHOW_SLUG,
    recoverAudio: false,
    youtubeBuildingStaleMs: 0,
    youtubeRetryStaleMs: 0,
    youtubeGeneratingStaleMs: 0,
    onYoutubeRecovered: async (episode) => {
      const result = stillsReview.queueCreateVideo({ episode: { ...episode, status: 'published' } });
      queued.push({ id: episode.id, title: episode.title, queued: result.queued, reason: result.reason || null });
    },
  });

  // Also force-create for an explicit episode that is approved without URL,
  // even when last_error is empty (admin asked to retry).
  if (args.episode) {
    for (const episode of episodes) {
      const board = getStillsBoard(episode);
      if (board.youtube_url) continue;
      if (board.status === 'building_video' || (board.status === 'approved' && board.items.every((i) => i.status === 'approved' && i.public_url))) {
        if (!queued.some((q) => q.id === episode.id)) {
          const result = stillsReview.queueCreateVideo({ episode: { ...episode, status: 'published' } });
          queued.push({ id: episode.id, title: episode.title, queued: result.queued, reason: result.reason || null, forced: true });
        }
      }
    }
  }

  console.log('\nRecovery result:', recovered);
  console.log('Queued create-from-stills:', queued);

  // Give background queueCreateVideo a moment to flip board to building_video.
  await new Promise((r) => setTimeout(r, 2500));
  for (const item of queued) {
    const fresh = await store.getEpisodeById(item.id);
    console.log('After queue:', JSON.stringify(summarizeBoard(fresh)));
  }

  // Keep process alive long enough for setImmediate create to start heartbeats.
  // Full render can take 30–60+ minutes; default exit after kickoff unless KEEP_ALIVE=1.
  if (String(process.env.KEEP_ALIVE || '') === '1') {
    console.log('KEEP_ALIVE=1 — waiting for queued creates (Ctrl+C to stop).');
    await new Promise(() => {});
  } else {
    console.log('Exiting after kickoff. Set KEEP_ALIVE=1 to wait for upload completion in this process.');
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exitCode = 1;
});
