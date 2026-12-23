'use strict';

/**
 * Cutover rules for the first dispatcher lookback.
 * Slots before FB_DISPATCH_CUTOVER_AT were owned by the web scheduler.
 * Completed work is reconciled into the ledger and is not executed again.
 * A slot is re-run only when completion evidence is absent.
 */

function parseCutoverAt(env = process.env) {
  const raw = String(env.FB_DISPATCH_CUTOVER_AT || '').trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new Error('FB_DISPATCH_CUTOVER_AT must be an ISO-8601 timestamp');
  }
  return ms;
}

function isPreCutover(slotMs, cutoverMs) {
  return Number.isFinite(cutoverMs) && slotMs < cutoverMs;
}

function nextSlotMs(job, slotMs, slotInstantMs) {
  const windows = {
    'article-automation': [[6, 0], [11, 0], [15, 0], [19, 0]],
    'evergreen-guides': [[7, 45], [12, 45], [17, 45], [22, 45]],
    'image-repair': [[2, 30], [6, 30], [10, 30], [14, 30], [18, 30], [22, 30]],
    'park-reel-tip': [[10, 30]],
    'park-reel-news': [[19, 0]],
    'park-reel-catchup-am': [[14, 0]],
    'park-reel-catchup-pm': [[20, 0]],
    'dining-directory': [[5, 0]],
  };
  const slots = windows[job.name];
  if (!slots || typeof slotInstantMs !== 'function') return slotMs + 6 * 60 * 60 * 1000;
  const index = slots.findIndex(([hour, minute]) => hour === job.slotHour && minute === job.slotMinute);
  if (index >= 0 && index < slots.length - 1) {
    const [hour, minute] = slots[index + 1];
    return slotInstantMs(job.dateStamp, hour, minute);
  }
  const nextDay = new Date(`${job.dateStamp}T12:00:00Z`);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const stamp = nextDay.toISOString().slice(0, 10);
  const [hour, minute] = slots[0];
  try {
    return slotInstantMs(stamp, hour, minute);
  } catch {
    return slotMs + 24 * 60 * 60 * 1000;
  }
}

async function hasRow(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return Array.isArray(data) ? data.length > 0 : Boolean(data);
}

async function defaultSlotCompleted(client, job, slotMs, windowEndMs) {
  if (!client) return null;
  const start = new Date(slotMs).toISOString();
  const end = new Date(windowEndMs).toISOString();

  if (job.name === 'podcast-weekly' || job.name === 'youtube-recover') {
    // These ticks are idempotent, but a quarter that started before cutover
    // belongs to the web scheduler. The next post-cutover tick covers it.
    return true;
  }

  if (job.name === 'article-automation') {
    return hasRow(
      client.from('articles')
        .select('id')
        .eq('is_evergreen', false)
        .gte('published_at', start)
        .lt('published_at', end)
        .limit(1)
    );
  }

  if (job.name === 'evergreen-guides') {
    return hasRow(
      client.from('articles')
        .select('id')
        .eq('is_evergreen', true)
        .gte('published_at', start)
        .lt('published_at', end)
        .limit(1)
    );
  }

  if (job.name === 'image-repair') {
    return hasRow(
      client.from('article_image_repairs')
        .select('article_id')
        .gte('updated_at', start)
        .lt('updated_at', end)
        .limit(1)
    );
  }

  if (job.name === 'dining-directory') {
    return hasRow(
      client.from('restaurants')
        .select('id')
        .eq('park', job.park)
        .gte('created_at', start)
        .lt('created_at', end)
        .limit(1)
    );
  }

  if (job.name === 'park-reel-tip' || job.name === 'park-reel-catchup-am' || job.name === 'park-reel-news' || job.name === 'park-reel-catchup-pm') {
    const mode = (job.name === 'park-reel-news' || job.name === 'park-reel-catchup-pm') ? 'disney-news' : 'tip';
    return hasRow(
      client.from('post_log')
        .select('id')
        .eq('platform', 'facebook')
        .eq('status', 'success')
        .like('detail', `park-reel:${mode}:%`)
        .gte('created_at', start)
        .limit(1)
    );
  }

  return null;
}

module.exports = {
  parseCutoverAt,
  isPreCutover,
  nextSlotMs,
  defaultSlotCompleted,
};
