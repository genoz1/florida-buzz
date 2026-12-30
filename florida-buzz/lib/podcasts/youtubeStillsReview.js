'use strict';

/**
 * Admin-gated YouTube stills review.
 * Publish podcast → generate stills for review → approve/reject (with direction)
 * → only then assemble and upload the YouTube video.
 */

const {
  buildSupportPack,
  isModerationKind,
} = require('../imageApiErrors');
const { REVIEW_VERSION } = require('./stillBriefs');
const { planStillsFromScript, reconcileStillsBoardItems } = require('./stillsScriptPlan');

function stillKey(segmentSlug, imageIndex) {
  return `${String(segmentSlug || 'story')}-${Number(imageIndex) || 0}`;
}

function attachSupportPack(episodeId, item) {
  if (!item?.support_needed && !(isModerationKind(item?.error_kind) && Number(item?.generation_diagnostics?.block_count) >= 2)) {
    return item;
  }
  return {
    ...item,
    support_needed: true,
    support_pack: buildSupportPack({
      episodeId,
      stillId: item.id,
      label: item.label,
      diagnostics: item.generation_diagnostics || {},
    }),
  };
}

function getStillsBoard(episode) {
  const outline = episode?.outline_json && typeof episode.outline_json === 'object' ? episode.outline_json : {};
  const board = outline.youtube_stills;
  if (!board || typeof board !== 'object') {
    return {
      status: 'idle',
      updated_at: null,
      items: [],
      youtube_url: null,
      last_error: null,
    };
  }
  return {
    status: board.status || 'idle',
    updated_at: board.updated_at || null,
    items: Array.isArray(board.items) ? board.items : [],
    youtube_url: board.youtube_url || null,
    last_error: board.last_error || null,
  };
}

async function saveStillsBoard(store, episode, board) {
  const outline =
    episode.outline_json && typeof episode.outline_json === 'object' ? { ...episode.outline_json } : {};
  const next = {
    status: board.status || 'idle',
    updated_at: new Date().toISOString(),
    items: Array.isArray(board.items) ? board.items : [],
    youtube_url: board.youtube_url || null,
    last_error: board.last_error || null,
  };
  outline.youtube_stills = next;
  const updated = await store.updateEpisode(episode.id, { outline_json: outline });
  return { episode: updated, board: next };
}

/** A picture passed by an earlier, looser reviewer and not yet approved by a person. */
function needsRecheck(item) {
  return item?.status === 'ready' && Boolean(item.public_url) && Number(item.review_version || 0) < REVIEW_VERSION;
}

/**
 * Put finished cards onto the newest saved board. Cards not rebuilt yet keep their
 * picture, and a card approved while the work was running stays approved.
 */
function mergeBuiltItems(latestItems, builtItems, startItems) {
  const built = new Map(builtItems.map((item) => [item.id, item]));
  const before = new Map(startItems.map((item) => [item.id, item]));
  const merged = latestItems.map((item) => {
    const next = built.get(item.id);
    built.delete(item.id);
    if (!next) return item;
    const approvedMeanwhile = item.status === 'approved' && item.public_url && before.get(item.id)?.status !== 'approved';
    return approvedMeanwhile ? item : next;
  });
  return [...merged, ...built.values()];
}

function allStillsApproved(board) {
  const items = board?.items || [];
  return items.length > 0 && items.every((item) => item.status === 'approved' && item.public_url);
}

function boardSummary(board) {
  const items = board?.items || [];
  const counts = {
    approved: 0,
    ready: 0,
    rejected: 0,
    failed: 0,
    pending: 0,
    generating: 0,
    regenerating: 0,
  };
  for (const item of items) {
    const key = counts[item.status] != null ? item.status : 'pending';
    counts[key] += 1;
  }
  return { total: items.length, ...counts, unchecked: items.filter(needsRecheck).length, allApproved: allStillsApproved(board) };
}

/**
 * Dashboard meter for YouTube stills → video pipeline.
 * percent is 0–100 for the progress bar; state drives panel color.
 */
function describeYoutubeProgress(episode, { now = Date.now() } = {}) {
  const board = getStillsBoard(episode);
  const summary = boardSummary(board);
  const updatedMs = board.updated_at ? Date.parse(board.updated_at) || 0 : 0;
  const ageMs = updatedMs ? Math.max(0, now - updatedMs) : null;
  const status = board.status || 'idle';

  if (status === 'video_published' && board.youtube_url) {
    return {
      state: 'done',
      phase: 'video_published',
      label: 'YouTube video published',
      detail: board.youtube_url,
      percent: 100,
      summary,
      youtube_url: board.youtube_url,
      ageMs,
      live: false,
    };
  }

  if (status === 'building_video') {
    const stale = ageMs != null && ageMs > 2 * 60 * 1000;
    return {
      state: stale ? 'uncertain' : 'live',
      phase: 'building_video',
      label: stale ? 'YouTube build heartbeat overdue' : 'Building YouTube video',
      detail: stale
        ? 'The renderer has stopped reporting. Interrupted builds are checked every minute and requeued after ~20 minutes without a heartbeat (PODCASTS_YOUTUBE_BUILDING_STALE_MS).'
        : 'Assembling approved stills with episode audio and uploading to YouTube. 85% identifies this stage, not frames completed. You can close this tab.',
      percent: 85,
      summary,
      youtube_url: board.youtube_url,
      ageMs,
      live: !stale,
    };
  }

  if (status === 'failed') {
    return {
      state: 'failed',
      phase: 'failed',
      label: 'YouTube stills / video failed',
      detail: board.last_error || 'Check stills below, then regenerate or create video again.',
      percent: summary.total ? Math.round((summary.approved / summary.total) * 70) : 0,
      summary,
      youtube_url: board.youtube_url,
      ageMs,
      live: false,
    };
  }

  if (status === 'generating' || summary.regenerating > 0) {
    const doneItems = summary.approved + summary.ready + summary.rejected + summary.failed;
    const denom = Math.max(summary.total, doneItems, 1);
    const base = Math.round((doneItems / denom) * 55);
    return {
      state: 'live',
      phase: summary.regenerating > 0 ? 'regenerating' : 'generating_stills',
      label: summary.regenerating > 0 ? 'Regenerating YouTube still(s)' : 'Generating YouTube stills',
      detail: summary.total
        ? `${doneItems}/${summary.total} stills ready so far`
          + (summary.regenerating ? ` · ${summary.regenerating} regenerating` : '')
          + '. Each still can take a few minutes.'
        : 'Planning topics and generating story-specific stills…',
      percent: Math.min(70, Math.max(8, base)),
      summary,
      youtube_url: board.youtube_url,
      ageMs,
      live: true,
    };
  }

  if (summary.allApproved || status === 'approved') {
    return {
      state: 'ready',
      phase: 'approved',
      label: board.last_error ? 'All stills approved — video needs a retry' : 'All stills approved — video queued',
      detail: board.last_error
        || 'Approving the final image starts the video automatically. Render + upload usually takes 30–60+ minutes.',
      percent: 75,
      summary,
      youtube_url: board.youtube_url,
      ageMs,
      live: false,
    };
  }

  if (summary.total > 0 || status === 'ready_for_review') {
    const pct = summary.total ? Math.round((summary.approved / summary.total) * 70) : 10;
    return {
      state: summary.failed || summary.rejected ? 'uncertain' : 'ready',
      phase: 'ready_for_review',
      label: 'YouTube stills ready for review',
      detail:
        `${summary.approved}/${summary.total} approved`
        + (summary.ready ? ` · ${summary.ready} waiting` : '')
        + (summary.rejected ? ` · ${summary.rejected} need a new picture` : '')
        + (summary.failed ? ` · ${summary.failed} failed` : '')
        + '. Approve every still before the video can be created.',
      percent: Math.max(15, pct),
      summary,
      youtube_url: board.youtube_url,
      ageMs,
      live: false,
    };
  }

  if (episode?.status === 'published') {
    return {
      state: 'idle',
      phase: 'idle',
      label: 'YouTube stills not started',
      detail: 'Click Generate stills for review (or publish queues this automatically).',
      percent: 0,
      summary,
      youtube_url: null,
      ageMs,
      live: false,
    };
  }

  return {
    state: 'idle',
    phase: 'idle',
    label: 'YouTube pipeline idle',
    detail: 'Publish the podcast to start YouTube stills review.',
    percent: 0,
    summary,
    youtube_url: null,
    ageMs,
    live: false,
  };
}

async function reconcileEpisodeStillsBoard(store, episode, sources = []) {
  const board = getStillsBoard(episode);
  if (!board.items.length) return { board, removed: [] };
  const planned = planStillsFromScript({
    scriptText: episode?.script_text || '',
    sources,
  });
  const { items, removed } = reconcileStillsBoardItems(board.items, planned.stills);
  if (!removed.length && items.length === board.items.length
    && items.every((item, index) => item.id === board.items[index]?.id && item.label === board.items[index]?.label)) {
    return { board, removed };
  }
  const nextStatus = items.length && items.every((item) => item.status === 'approved' && item.public_url)
    ? 'approved'
    : items.some((item) => item.public_url)
      ? 'ready_for_review'
      : 'idle';
  const saved = await saveStillsBoard(store, episode, {
    ...board,
    status: board.youtube_url ? board.status : nextStatus,
    items,
    last_error: removed.length
      ? `Removed ${removed.length} still(s) that are not in the finalized script`
      : board.last_error,
  });
  return { ...saved, removed };
}

async function reconcileIdleStillsBoard(store, episode, sources = []) {
  const board = getStillsBoard(episode);
  if (!board.items.length || !String(episode?.script_text || '').trim()) {
    return { episode, board, removed: [], reconciled: false };
  }
  if (board.status === 'generating' || board.status === 'building_video') {
    return { episode, board, removed: [], reconciled: false };
  }
  const result = await reconcileEpisodeStillsBoard(store, episode, sources);
  const fresh = typeof store.getEpisodeById === 'function'
    ? await store.getEpisodeById(episode.id)
    : episode;
  return {
    episode: fresh || episode,
    board: getStillsBoard(fresh || episode),
    removed: result.removed || [],
    reconciled: true,
  };
}

function createYoutubeStillsReview({ store, cfg, videoPipeline }) {
  const activeVideos = new Set();
  async function prepareStillsForReview(episode, { force = false } = {}) {
    if (!videoPipeline?.prepareStillsBoard) {
      throw new Error('Video pipeline stills board prepare is unavailable');
    }
    let { board } = await saveStillsBoard(store, episode, {
      ...getStillsBoard(episode),
      status: 'generating',
      last_error: null,
    });
    try {
      let fresh = await store.getEpisodeById(episode.id);
      const sources = typeof store.listSources === 'function'
        ? await store.listSources(fresh.id).catch(() => [])
        : [];
      // Drop stills that are no longer in the finalized script before any image generation.
      await reconcileEpisodeStillsBoard(store, fresh, sources);
      fresh = await store.getEpisodeById(episode.id);
      const startItems = getStillsBoard(fresh).items;
      const result = await videoPipeline.prepareStillsBoard(fresh, {
        force,
        existingBoard: getStillsBoard(fresh),
        onProgress: async ({ items, failedCount }) => {
          const latest = await store.getEpisodeById(episode.id);
          await saveStillsBoard(store, latest, {
            status: 'generating',
            items: mergeBuiltItems(getStillsBoard(latest).items, (items || []).map((item) => attachSupportPack(episode.id, item)), startItems),
            youtube_url: getStillsBoard(latest).youtube_url,
            last_error: failedCount
              ? `${failedCount} still(s) without a passing picture so far — others still generating`
              : null,
          });
        },
      });
      const latest = await store.getEpisodeById(episode.id);
      const planned = new Set((result.items || []).map((item) => item.id));
      ({ board } = await saveStillsBoard(store, latest, {
        status: 'ready_for_review',
        items: mergeBuiltItems(
          getStillsBoard(latest).items.filter((item) => planned.has(item.id)),
          (result.items || []).map((item) => attachSupportPack(episode.id, item)),
          startItems
        ),
        youtube_url: getStillsBoard(latest).youtube_url,
        last_error: result.failedCount
          ? `${result.failedCount} still(s) have no passing picture — redo those before creating the video`
          : null,
      }));
      console.log(
        `[podcasts] YouTube stills ready for review on episode ${episode.id}: ${result.items.length} item(s), ${result.failedCount} failed`
      );
      return board;
    } catch (err) {
      const fresh = await store.getEpisodeById(episode.id);
      await saveStillsBoard(store, fresh, {
        ...getStillsBoard(fresh),
        status: 'failed',
        last_error: err.message,
      });
      throw err;
    }
  }

  function queueStillsPrepare({ episode, force = false }) {
    if (!cfg?.youtubeEnabled) {
      console.warn(`[podcasts] YouTube stills not queued for episode ${episode.id}: youtube disabled`);
      return { queued: false, reason: 'youtube_disabled' };
    }
    setImmediate(() => {
      Promise.resolve()
        .then(() => prepareStillsForReview(episode, { force }))
        .then((board) => {
          console.log(
            `[podcasts] YouTube stills queue finished for episode ${episode.id}: status=${board.status} items=${board.items.length}`
          );
        })
        .catch((err) => {
          console.error(`[podcasts] YouTube stills prepare failed for episode ${episode.id}:`, err.message);
        });
    });
    return { queued: true };
  }

  async function saveApproval(episode, board) {
    const saved = await saveStillsBoard(store, episode, {
      ...board,
      status: board.youtube_url ? 'video_published' : board.status,
    });
    if (cfg.youtubeEnabled && !saved.board.youtube_url && saved.episode.status === 'published' && allStillsApproved(saved.board)) {
      queueCreateVideo({ episode: saved.episode });
    }
    return saved;
  }

  async function approveStill(episode, stillId) {
    // Approving one card by hand is a decision about that picture, so it may overrule the reviewer.
    return approveStillsBulk(episode, [stillId], { allowRejected: true });
  }

  async function approveStillsBulk(episode, stillIds, { allowRejected = false } = {}) {
    const ids = [
      ...new Set(
        (Array.isArray(stillIds) ? stillIds : [stillIds])
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      ),
    ];
    if (!ids.length) throw new Error('Select at least one still to approve');
    const board = getStillsBoard(episode);
    const selected = new Set(ids);
    for (const stillId of ids) {
      const item = board.items.find((entry) => entry.id === stillId);
      if (!item) throw new Error(`Still not found: ${stillId}`);
      if (!item.public_url || item.status === 'failed') {
        throw new Error(`Cannot approve "${item.label || stillId}" without an image — regenerate it first`);
      }
      if (item.status === 'rejected' && !allowRejected) {
        throw new Error(`"${item.label || stillId}" did not pass the picture check. Redo it, or approve it on its own card.`);
      }
    }
    const items = board.items.map((item) => {
      if (!selected.has(item.id)) return item;
      return { ...item, status: 'approved', rejection_note: item.rejection_note || '', error: null };
    });
    const nextStatus = items.every((item) => item.status === 'approved') ? 'approved' : 'ready_for_review';
    return saveApproval(episode, { ...board, status: nextStatus, items, last_error: null });
  }

  async function approveAllStills(episode) {
    const board = getStillsBoard(episode);
    const items = board.items.map((item) => {
      if (!item.public_url || item.status === 'failed') {
        throw new Error(`Cannot approve-all: "${item.label}" has no usable image`);
      }
      if (item.status === 'rejected') {
        throw new Error(`Cannot approve-all: "${item.label}" did not pass the picture check. Redo it, or approve it on its own card.`);
      }
      return { ...item, status: 'approved' };
    });
    if (!items.length) throw new Error('No stills to approve — prepare stills first');
    return saveApproval(episode, { ...board, status: 'approved', items, last_error: null });
  }

  /** The redo goes on with new pictures when story images cannot be placed. */
  async function placeStoryImages(episodeId, ids) {
    const none = { placed: new Map(), turnedDown: new Map() };
    if (!ids.length || !videoPipeline?.placeStoryImagesForReview) return none;
    try {
      return await videoPipeline.placeStoryImagesForReview(await store.getEpisodeById(episodeId), ids);
    } catch (err) {
      console.warn(`[podcasts] Story images skipped for ${episodeId}: ${err.message}`);
      return none;
    }
  }

  /** Rejecting one card always makes a new picture. */
  async function rejectStill(episode, stillId, note = '') {
    return rejectStillsBulk(episode, [stillId], note, {}, { storyImages: false });
  }

  function normalizeStillNotes(noteById = {}) {
    if (!noteById || typeof noteById !== 'object' || Array.isArray(noteById)) return {};
    const out = {};
    for (const [key, value] of Object.entries(noteById)) {
      const id = String(key || '').trim();
      const text = String(value || '').trim().slice(0, 800);
      if (id && text) out[id] = text;
    }
    return out;
  }

  /**
   * Redo the chosen cards. A story whose own image this board has never shown gets it
   * on one of them. Every other card, and any card with a direction, gets a new picture.
   */
  async function rejectStillsBulk(episode, stillIds, note = '', noteById = {}, { storyImages = true } = {}) {
    if (!videoPipeline?.regenerateStillForReview) {
      throw new Error('Still regeneration unavailable');
    }
    const ids = [
      ...new Set(
        (Array.isArray(stillIds) ? stillIds : [stillIds])
          .map((id) => String(id || '').trim())
          .filter(Boolean)
      ),
    ];
    if (!ids.length) throw new Error('Select at least one still to regenerate');

    const sharedDirection = String(note || '').trim().slice(0, 800);
    const perStillNotes = normalizeStillNotes(noteById);
    // The page may have been open for a while. Work from what is saved now.
    episode = (await store.getEpisodeById(episode.id)) || episode;
    const board = getStillsBoard(episode);
    // Empty note means "use the story title" — do NOT reuse a previous (often wrong) rejection_note.
    const directionFor = (item) =>
      sharedDirection || String(perStillNotes[item.id] || '').trim().slice(0, 800);

    for (const stillId of ids) {
      if (!board.items.some((item) => item.id === stillId)) {
        throw new Error(`Still not found: ${stillId}`);
      }
    }

    const selected = new Set(ids);
    let working = board.items.map((item) =>
      selected.has(item.id)
        ? {
            ...item,
            status: 'regenerating',
            rejection_note: directionFor(item),
            error: null,
          }
        : item
    );
    await saveStillsBoard(store, episode, {
      ...board,
      status: 'generating',
      items: working,
      last_error: null,
    });

    let lastError = null;
    const undirected = storyImages ? working.filter((item) => selected.has(item.id) && !item.rejection_note).map((item) => item.id) : [];
    const { placed, turnedDown } = await placeStoryImages(episode.id, undirected);
    if (placed.size || turnedDown.size) {
      const latest = await store.getEpisodeById(episode.id);
      const latestBoard = getStillsBoard(latest);
      working = latestBoard.items.map((item) => {
        if (placed.has(item.id)) return { ...item, ...placed.get(item.id), rejection_note: '' };
        return turnedDown.has(item.id) ? { ...item, story_image: turnedDown.get(item.id) } : item;
      });
      await saveStillsBoard(store, latest, { ...latestBoard, items: working });
    }
    for (const stillId of ids) {
      if (placed.has(stillId)) continue;
      const boardItem = working.find((item) => item.id === stillId) || board.items.find((item) => item.id === stillId);
      const direction = directionFor(boardItem || { id: stillId });
      const fresh = await store.getEpisodeById(episode.id);
      let regenerated;
      try {
        regenerated = await videoPipeline.regenerateStillForReview(fresh, stillId, { direction });
      } catch (err) {
        regenerated = {
          ...(boardItem || { id: stillId }),
          status: boardItem?.public_url ? 'rejected' : 'failed',
          error: err.message,
          review_note: boardItem?.public_url ? 'No new picture was made, so the earlier one was kept.' : '',
          public_url: boardItem?.public_url || null,
        };
      }
      regenerated = attachSupportPack(episode.id, regenerated);
      const latest = getStillsBoard(await store.getEpisodeById(episode.id));
      // Only this still is replaced. Successful siblings keep their current image and status.
      working = latest.items.map((item) => (item.id === stillId ? { ...item, ...regenerated } : item));
      if (['failed', 'rejected'].includes(regenerated.status)) lastError = regenerated.error || regenerated.review_note || lastError;
      const midStatus = working.every((item) => item.status === 'approved')
        ? 'approved'
        : working.some((item) => item.status === 'regenerating' || item.status === 'generating')
          ? 'generating'
          : 'ready_for_review';
      await saveStillsBoard(store, await store.getEpisodeById(episode.id), {
        ...latest,
        status: midStatus,
        items: working,
        last_error: lastError,
      });
    }

    const finalBoard = getStillsBoard(await store.getEpisodeById(episode.id));
    const nextStatus = finalBoard.items.every((item) => item.status === 'approved')
      ? 'approved'
      : 'ready_for_review';
    return saveStillsBoard(store, await store.getEpisodeById(episode.id), {
      ...finalBoard,
      status: nextStatus,
      last_error: lastError,
    });
  }

  /**
   * Run today's reviewer over pictures an older one passed. Makes no new pictures.
   * Approved cards are never opened, and a card whose check cannot finish is left as it was.
   */
  const rechecking = new Set();
  async function recheckOlderStills(episode) {
    if (rechecking.has(episode.id)) throw new Error('Older pictures are already being checked');
    rechecking.add(episode.id);
    try {
      return await runRecheck(episode);
    } finally {
      rechecking.delete(episode.id);
    }
  }

  async function runRecheck(episode) {
    if (!videoPipeline?.recheckStillForReview) throw new Error('Still checking is unavailable');
    episode = (await store.getEpisodeById(episode.id)) || episode;
    const before = getStillsBoard(episode);
    if (['generating', 'building_video'].includes(before.status)) throw new Error('Wait for the current stills or video work to finish');
    const result = { checked: 0, passed: 0, rejected: 0, unavailable: 0 };
    let lastError = null;
    for (const { id } of before.items.filter(needsRecheck)) {
      const fresh = await store.getEpisodeById(episode.id);
      const current = getStillsBoard(fresh).items.find((item) => item.id === id);
      if (!needsRecheck(current)) continue;
      let verdict;
      try {
        verdict = await videoPipeline.recheckStillForReview(fresh, id);
      } catch (err) {
        result.unavailable += 1;
        lastError = err.message;
        console.warn(`[podcasts] Older still ${id} could not be checked: ${err.message}`);
        continue;
      }
      const latest = await store.getEpisodeById(episode.id);
      const board = getStillsBoard(latest);
      const same = (item) => item.id === id && item.status === 'ready' && item.public_url === current.public_url;
      if (!board.items.some(same)) continue;
      result.checked += 1;
      result[verdict.status === 'ready' ? 'passed' : 'rejected'] += 1;
      await saveStillsBoard(store, latest, { ...board, items: board.items.map((item) => (same(item) ? { ...item, ...verdict } : item)) });
    }
    const latest = await store.getEpisodeById(episode.id);
    const saved = await saveStillsBoard(store, latest, {
      ...getStillsBoard(latest),
      last_error: result.unavailable ? `${result.unavailable} older picture(s) could not be checked and were left as they were: ${lastError}` : null,
    });
    return { ...saved, result };
  }

  async function createVideoFromApprovedStills(episode, { force = false } = {}) {
    if (activeVideos.has(episode.id)) return { skipped: true, reason: 'already_running' };
    activeVideos.add(episode.id);
    try {
      return await buildVideo(episode, { force });
    } finally {
      activeVideos.delete(episode.id);
    }
  }

  async function adoptExistingYoutubeUpload(episode, board, { force = false } = {}) {
    if (force) return null;
    if (board?.youtube_url) return { url: board.youtube_url };
    if (typeof store.getAssetByStoragePath !== 'function') return null;
    const existing = await store.getAssetByStoragePath(`youtube/${episode.id}`);
    if (!existing?.public_url) return null;
    await saveStillsBoard(store, episode, {
      ...board,
      status: 'video_published',
      youtube_url: existing.public_url,
      last_error: null,
    });
    console.log(
      `[podcasts] YouTube reused existing upload for episode ${episode.id}: ${existing.public_url}`
    );
    return {
      id: existing.checksum || null,
      url: existing.public_url,
      skipped: true,
      reason: 'already_uploaded',
    };
  }

  function buildingVideoIsFresh(board, now = Date.now()) {
    if (board?.status !== 'building_video') return false;
    const updatedMs = Date.parse(board.updated_at || '') || 0;
    if (!updatedMs) return false;
    const staleMs = Number(process.env.PODCASTS_YOUTUBE_BUILDING_STALE_MS || 20 * 60 * 1000);
    return now - updatedMs < staleMs;
  }

  async function buildVideo(episode, { force = false } = {}) {
    episode = await store.getEpisodeById(episode.id);
    const board = getStillsBoard(episode);
    if (board.youtube_url && !force) return { url: board.youtube_url };
    const adopted = await adoptExistingYoutubeUpload(episode, board, { force });
    if (adopted) return adopted;
    if (!force && buildingVideoIsFresh(board)) {
      return { skipped: true, reason: 'already_running' };
    }
    if (!allStillsApproved(board)) {
      throw new Error('Approve every YouTube still before creating the video');
    }
    await saveStillsBoard(store, episode, { ...board, status: 'building_video', last_error: null });
    // Refresh the board timestamp while rendering, so recovery cannot reset a live job.
    // Serialize writes and drain them before saving the final state.
    let heartbeatWrite = Promise.resolve();
    const heartbeat = setInterval(() => {
      heartbeatWrite = heartbeatWrite.then(async () => {
        const fresh = await store.getEpisodeById(episode.id);
        const current = getStillsBoard(fresh);
        if (current.status === 'building_video') {
          await saveStillsBoard(store, fresh, current);
        }
      }).catch((err) => console.warn('[podcasts] YouTube heartbeat failed:', err.message));
    }, 30000);
    heartbeat.unref?.();
    async function stopHeartbeat() {
      clearInterval(heartbeat);
      await heartbeatWrite;
    }
    try {
      const result = await videoPipeline.publishEpisode(
        { ...episode, status: 'published' },
        { force, approvedStillsBoard: board }
      );
      await stopHeartbeat();
      if (result?.skipped && !(result.reason === 'already_uploaded' && result.url)) {
        await saveStillsBoard(store, await store.getEpisodeById(episode.id), {
          ...getStillsBoard(await store.getEpisodeById(episode.id)),
          status: 'approved',
          last_error: `Video skipped: ${result.reason}`,
        });
        return result;
      }
      const url = result?.url || null;
      await saveStillsBoard(store, await store.getEpisodeById(episode.id), {
        ...getStillsBoard(await store.getEpisodeById(episode.id)),
        status: 'video_published',
        youtube_url: url,
        last_error: null,
      });
      return result;
    } catch (err) {
      await stopHeartbeat();
      await saveStillsBoard(store, await store.getEpisodeById(episode.id), {
        ...getStillsBoard(await store.getEpisodeById(episode.id)),
        status: 'approved',
        last_error: err.message,
      });
      throw err;
    }
  }

  const queuedVideos = new Set();
  function useInlineYoutubeRender() {
    // Tests / local debug can force in-process render. Production App Platform
    // must use a child worker so /healthz keeps answering during ffmpeg/Jimp.
    if (String(process.env.PODCASTS_YOUTUBE_INLINE || '').toLowerCase() === 'true') return true;
    if (String(process.env.NODE_ENV || '').toLowerCase() === 'test') return true;
    // node --test sets this even when NODE_ENV is unset.
    if (process.env.NODE_TEST_CONTEXT) return true;
    return false;
  }

  function queueCreateVideo({ episode, force = false } = {}) {
    if (queuedVideos.has(episode.id) || activeVideos.has(episode.id)) {
      return { queued: false, reason: 'already_running' };
    }
    // Web role must not start ffmpeg/Jimp. Leave the approved board for the
    // job dispatcher / recover path so a 2 GB web instance cannot OOM.
    if (String(process.env.FB_PROCESS_ROLE || '').toLowerCase() === 'web') {
      console.log(
        `[podcasts] YouTube create deferred for ${episode.id}: FB_PROCESS_ROLE=web (dispatcher will render)`
      );
      return { queued: true, mode: 'deferred' };
    }
    queuedVideos.add(episode.id);

    if (!useInlineYoutubeRender()) {
      try {
        const { spawn } = require('child_process');
        const path = require('path');
        const worker = path.join(__dirname, '../../scripts/podcast-youtube-render-worker.js');
        const childEnv = {
          ...process.env,
          // Leave CPU/headroom for the parent web process health checks.
          UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || '2',
          FFMPEG_THREADS: process.env.FFMPEG_THREADS || '1',
        };
        // Prefer nice(1) so ffmpeg encoding cannot starve /healthz.
        let child;
        try {
          child = spawn('nice', ['-n', '10', process.execPath, worker, episode.id], {
            detached: true,
            stdio: ['ignore', 'inherit', 'inherit'],
            env: childEnv,
          });
        } catch {
          child = spawn(process.execPath, [worker, episode.id], {
            detached: true,
            stdio: ['ignore', 'inherit', 'inherit'],
            env: childEnv,
          });
        }
        child.unref();
        console.log(
          `[podcasts] YouTube create-from-stills worker spawned for ${episode.id} (pid ${child.pid || 'n/a'})`
        );
        // Keep the in-process lock briefly so recovery/approve cannot spawn a second
        // worker in the same second. Worker itself refuses force-rebuild duplicates.
        const holdMs = Number(process.env.PODCASTS_YOUTUBE_QUEUE_HOLD_MS || 120000);
        setTimeout(() => queuedVideos.delete(episode.id), Math.max(5000, holdMs)).unref?.();
        return { queued: true, mode: 'worker', pid: child.pid || null };
      } catch (err) {
        console.warn(
          `[podcasts] YouTube worker spawn failed for ${episode.id} (${err.message}); falling back inline`
        );
      }
    }

    setImmediate(() => {
      Promise.resolve()
        .then(() => createVideoFromApprovedStills(episode, { force: Boolean(force) }))
        .then((result) => {
          if (result?.skipped) {
            console.warn(`[podcasts] YouTube create-from-stills skipped for ${episode.id}: ${result.reason}`);
            return;
          }
          console.log(`[podcasts] YouTube create-from-stills finished for ${episode.id}: ${result?.url || 'ok'}`);
        })
        .catch((err) => {
          console.error(`[podcasts] YouTube create-from-stills failed for ${episode.id}:`, err.message);
        })
        .finally(() => queuedVideos.delete(episode.id));
    });
    return { queued: true, mode: 'inline' };
  }

  return {
    getStillsBoard,
    saveStillsBoard,
    allStillsApproved,
    boardSummary,
    prepareStillsForReview,
    queueStillsPrepare,
    reconcileEpisodeStillsBoard: (episode, sources) => reconcileEpisodeStillsBoard(store, episode, sources),
    reconcileIdleStillsBoard: (episode, sources) => reconcileIdleStillsBoard(store, episode, sources),
    approveStill,
    approveStillsBulk,
    approveAllStills,
    rejectStill,
    rejectStillsBulk,
    recheckOlderStills,
    createVideoFromApprovedStills,
    queueCreateVideo,
  };
}

module.exports = {
  stillKey,
  getStillsBoard,
  needsRecheck,
  allStillsApproved,
  boardSummary,
  describeYoutubeProgress,
  createYoutubeStillsReview,
  reconcileEpisodeStillsBoard,
  reconcileIdleStillsBoard,
};
