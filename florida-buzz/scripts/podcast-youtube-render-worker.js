#!/usr/bin/env node
'use strict';

/**
 * Child-process YouTube create-from-stills worker.
 *
 * App Platform health checks hit the parent Node server. Running the long
 * ffmpeg/Jimp render in-process blocked those probes and got the dyno killed
 * mid-build. This worker owns the render+upload while the parent stays responsive.
 *
 * Usage:
 *   node scripts/podcast-youtube-render-worker.js <episodeId>
 */

require('dotenv').config();

const { createClient } = require('@supabase/supabase-js');
const { config } = require('../lib/podcasts/config');
const { createStore } = require('../lib/podcasts/store');
const { createVideoPipeline } = require('../lib/podcasts/videoPipeline');
const { createYoutubeStillsReview, getStillsBoard } = require('../lib/podcasts/youtubeStillsReview');

async function main() {
  const episodeId = String(process.argv[2] || '').trim();
  if (!episodeId) {
    console.error('[youtube-worker] missing episodeId');
    process.exit(2);
  }

  const cfg = config(process.env);
  if (!cfg.youtubeEnabled) {
    console.error('[youtube-worker] PODCASTS_YOUTUBE_ENABLED is false');
    process.exit(3);
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error('[youtube-worker] missing Supabase credentials');
    process.exit(4);
  }

  const supabase = createClient(url, key);
  const store = createStore(supabase);
  let ffmpegPath = process.env.FFMPEG_PATH || '';
  if (!ffmpegPath) {
    try {
      ffmpegPath = require('ffmpeg-static');
    } catch {
      ffmpegPath = 'ffmpeg';
    }
  }
  console.log(`[youtube-worker] ffmpeg=${ffmpegPath}`);
  const videoPipeline = createVideoPipeline({
    cfg,
    store,
    supabase,
    aiText: null,
    ffmpegPath,
  });
  const stillsReview = createYoutubeStillsReview({ store, cfg, videoPipeline });

  const episode = await store.getEpisodeById(episodeId);
  if (!episode) {
    console.error(`[youtube-worker] episode not found: ${episodeId}`);
    process.exit(5);
  }

  const board = getStillsBoard(episode);
  console.log(
    `[youtube-worker] start episode=${episodeId} board=${board.status} ` +
      `approved=${(board.items || []).filter((i) => i.status === 'approved').length}`
  );

  // Never force-rebuild from the worker. A forced rebuild deleted the prior asset
  // row and uploaded a second YouTube video whenever recovery/queue raced a live job.
  const result = await stillsReview.createVideoFromApprovedStills(
    { ...episode, status: 'published' },
    { force: false }
  );

  if (result?.skipped) {
    console.warn(`[youtube-worker] skipped ${episodeId}: ${result.reason}`);
    process.exit(0);
  }
  console.log(`[youtube-worker] finished ${episodeId}: ${result?.url || 'ok'}`);
}

main().catch((err) => {
  console.error(`[youtube-worker] failed: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
