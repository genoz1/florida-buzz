'use strict';

/**
 * Durable once-per-slot ledger so a restarted dispatcher does not republish.
 * Uses post_log (already in production) with platform=job-ledger.
 */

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

async function hasCompletedSlot(client, key) {
  if (!client || !key) return false;
  const { data, error } = await client
    .from('post_log')
    .select('id')
    .eq('platform', 'job-ledger')
    .eq('status', 'success')
    .eq('detail', key)
    .limit(1);
  if (error) throw new Error(error.message);
  return Array.isArray(data) && data.length > 0;
}

async function markSlot(client, key, status = 'success') {
  if (!client || !key) return;
  const { error } = await client.from('post_log').insert({
    platform: 'job-ledger',
    status,
    detail: String(key).slice(0, 420),
  });
  if (error) throw new Error(error.message);
}

module.exports = { slotKey, hasCompletedSlot, markSlot };
