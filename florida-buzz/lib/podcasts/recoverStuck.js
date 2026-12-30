'use strict';

/**
 * Gateway timeouts / redeploys leave orphan rows:
 * - generation_runs stuck at "running" with no episode link
 * - episodes stuck at "generating_audio" with no finished master
 * - youtube_stills boards stuck at "building_video" after process death mid-render
 * - youtube_stills boards left "approved" with last_error after a failed create/upload
 * - youtube_stills boards stuck at "generating" after process death mid-stills
 * - boards missing youtube_url when podcast_assets already has youtube/<episodeId>
 *   (adopt the URL — do not upload a second video)
 *
 * Recover those so admin can open the episode and retry (or auto-retry video create).
 */

const { getStillsBoard } = require('./youtubeStillsReview');

function cloneOutline(episode) {
  return episode.outline_json && typeof episode.outline_json === 'object'
    ? { ...episode.outline_json }
    : {};
}

/** A redo that was cut off gives its card back: with the earlier picture, or as a failure. */
function releaseInterrupted(items) {
  return items.map((item) => (['regenerating', 'generating'].includes(item.status)
    ? {
      ...item,
      status: item.public_url ? 'rejected' : 'failed',
      ...(item.public_url
        ? { review_note: 'The redo was interrupted, so the earlier picture was kept.' }
        : { error: 'The redo was interrupted before a picture was made.' }),
    }
    : item));
}

async function recoverStuckPodcastWork(store, {
  showSlug,
  onYoutubeRecovered,
  recoverAudio = true,
  now = new Date(),
  staleMs = Number(process.env.PODCASTS_RUNNING_STALE_MS || 15 * 60 * 1000),
  // Heartbeat refreshes every 30s while rendering. UI marks overdue after 2m.
  // Recover after ~20m without a heartbeat so a dead process does not sit for hours,
  // while still allowing a healthy long ffmpeg/upload to finish.
  youtubeBuildingStaleMs = Number(
    process.env.PODCASTS_YOUTUBE_BUILDING_STALE_MS || 20 * 60 * 1000
  ),
  // Failed create-from-stills leaves status=approved + last_error. Retry those.
  youtubeRetryStaleMs = Number(
    process.env.PODCASTS_YOUTUBE_RETRY_STALE_MS || 10 * 60 * 1000
  ),
  // Stills generation with no heartbeat / update → mark failed for manual regen.
  youtubeGeneratingStaleMs = Number(
    process.env.PODCASTS_YOUTUBE_GENERATING_STALE_MS || 45 * 60 * 1000
  ),
} = {}) {
  const recovered = {
    runs: 0,
    episodes: 0,
    youtubeBoards: 0,
    youtubeRetries: 0,
    youtubeGenerating: 0,
  };
  if (!store) return recovered;

  const runs = typeof store.listGenerationRuns === 'function'
    ? await store.listGenerationRuns(showSlug, null, 40)
    : [];
  for (const run of runs) {
    if (!recoverAudio || run.status !== 'running') continue;
    const startedMs = Date.parse(run.updated_at || run.created_at || '') || 0;
    if (!startedMs || now.getTime() - startedMs < staleMs) continue;
    await store.updateGenerationRun(run.id, {
      status: 'failed',
      error_detail:
        'Marked failed: weekly draft was still running too long (likely gateway timeout during script/audio). Open an existing episode and use Save / generate script or Generate private preview.',
    });
    recovered.runs += 1;
  }

  const show = typeof store.getShow === 'function' ? await store.getShow(showSlug) : null;
  const episodes = show && typeof store.listEpisodesForRecovery === 'function'
    ? await store.listEpisodesForRecovery(show.id)
    : (show && typeof store.listEpisodes === 'function' ? await store.listEpisodes(show.id) : []);
  for (const episode of episodes) {
    if (recoverAudio && episode.status === 'generating_audio') {
      const updatedMs = Date.parse(episode.updated_at || '') || 0;
      if (updatedMs && now.getTime() - updatedMs >= staleMs) {
        // Prefer setStatus when transitions allow; fall back to patch.
        try {
          await store.setStatus(episode.id, 'script_ready');
        } catch {
          await store.updateEpisode(episode.id, { status: 'script_ready' });
        }
        await store.updateEpisode(episode.id, {
          last_error:
            'Audio generation was interrupted (likely gateway timeout). Script is kept — click Generate private preview (fal TTS) to retry. Do not Approve until preview audio finishes.',
        });
        recovered.episodes += 1;

        if (episode.generation_run_id && typeof store.updateGenerationRun === 'function') {
          await store.updateGenerationRun(episode.generation_run_id, {
            status: 'draft_ready',
            episode_id: episode.id,
            error_detail: null,
          }).catch(() => {});
        }
      }
    }

    const board = getStillsBoard(episode);
    const boardUpdatedMs = Date.parse(board.updated_at || episode.updated_at || '') || 0;
    const ageMs = boardUpdatedMs ? now.getTime() - boardUpdatedMs : null;

    // Upload finished but board never got youtube_url (crash after createAsset).
    // Adopt the existing asset instead of uploading a duplicate video.
    if (!board.youtube_url && typeof store.getAssetByStoragePath === 'function') {
      const existing = await store.getAssetByStoragePath(`youtube/${episode.id}`).catch(() => null);
      if (existing?.public_url) {
        const outline = cloneOutline(episode);
        outline.youtube_stills = {
          ...board,
          status: 'video_published',
          youtube_url: existing.public_url,
          updated_at: now.toISOString(),
          last_error: null,
        };
        await store.updateEpisode(episode.id, { outline_json: outline });
        recovered.youtubeBoards += 1;
        console.log(
          `[podcasts] Recovered YouTube board for ${episode.id} from existing asset ${existing.public_url}`
        );
        continue;
      }
    }

    // Interrupted mid-render (process death / redeploy): reset to approved and requeue.
    if (board.status === 'building_video' && !board.youtube_url) {
      if (boardUpdatedMs && ageMs >= youtubeBuildingStaleMs) {
        const outline = cloneOutline(episode);
        outline.youtube_stills = {
          ...board,
          status: 'approved',
          updated_at: now.toISOString(),
          last_error:
            'YouTube video build was interrupted (redeploy or process restart). Approved stills are kept — click Create YouTube video to retry.',
        };
        const updated = await store.updateEpisode(episode.id, { outline_json: outline });
        recovered.youtubeBoards += 1;
        if (onYoutubeRecovered) await onYoutubeRecovered(updated);
      }
      continue;
    }

    // Create/upload failed earlier and left approved + last_error with no URL.
    // Auto-retry after a short cooldown so a one-off OOM / API blip self-heals.
    if (
      board.status === 'approved'
      && board.last_error
      && !board.youtube_url
      && Array.isArray(board.items)
      && board.items.length > 0
      && board.items.every((item) => item.status === 'approved' && item.public_url)
    ) {
      if (boardUpdatedMs && ageMs >= youtubeRetryStaleMs) {
        const outline = cloneOutline(episode);
        const prior = String(board.last_error).slice(0, 400);
        outline.youtube_stills = {
          ...board,
          status: 'approved',
          updated_at: now.toISOString(),
          last_error: `Auto-retrying YouTube create after prior failure: ${prior}`,
        };
        const updated = await store.updateEpisode(episode.id, { outline_json: outline });
        recovered.youtubeRetries += 1;
        if (onYoutubeRecovered) await onYoutubeRecovered(updated);
      }
      continue;
    }

    // Older recoveries left single cards marked as regenerating, which blocks selecting them.
    const stuck = (Array.isArray(board.items) ? board.items : []).some((item) => ['regenerating', 'generating'].includes(item.status));
    if (stuck && board.status !== 'generating' && boardUpdatedMs && ageMs >= youtubeGeneratingStaleMs) {
      const outline = cloneOutline(episode);
      outline.youtube_stills = { ...board, items: releaseInterrupted(board.items), updated_at: now.toISOString() };
      await store.updateEpisode(episode.id, { outline_json: outline });
      recovered.youtubeGenerating += 1;
      continue;
    }

    // Stills generation died mid-flight — surface a clear failure for manual regen.
    if ((board.status === 'generating' || board.status === 'failed') && !board.youtube_url) {
      if (board.status === 'generating' && boardUpdatedMs && ageMs >= youtubeGeneratingStaleMs) {
        const outline = cloneOutline(episode);
        const items = Array.isArray(board.items) ? board.items : [];
        const hasReady = items.some((item) => item.public_url);
        outline.youtube_stills = {
          ...board,
          items: releaseInterrupted(items),
          status: hasReady ? 'ready_for_review' : 'failed',
          updated_at: now.toISOString(),
          last_error:
            'YouTube stills generation was interrupted (redeploy or process restart). Regenerate stills or approve any that finished.',
        };
        await store.updateEpisode(episode.id, { outline_json: outline });
        recovered.youtubeGenerating += 1;
      }
    }
  }

  return recovered;
}

module.exports = { recoverStuckPodcastWork };
