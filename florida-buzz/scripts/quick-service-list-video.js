#!/usr/bin/env node
'use strict';

/**
 * Render the quick-service Top 10 as locked Seedance video clips.
 * Runs on the Florida Buzz host, where FAL_KEY is set.
 *
 *   node scripts/quick-service-list-video.js
 *   node scripts/quick-service-list-video.js --generate
 */

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const { createFal } = require('../lib/reels/fal');
const { buildQuickServiceVideos } = require('../lib/listVideos/quickService');

const OUT_DIR = process.env.LIST_VIDEO_OUT_DIR || '/tmp/fb-quick-service-list';
const STATUS = path.join(OUT_DIR, 'status.json');

function writeStatus(payload) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(STATUS, JSON.stringify({ ...payload, at: new Date().toISOString() }, null, 2));
}

async function download(url, file) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !(u.hostname === 'fal.media' || u.hostname.endsWith('.fal.media'))) {
    throw new Error('Unexpected media host');
  }
  const res = await fetch(u, { redirect: 'error', signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw new Error(`Download failed ${res.status}`);
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
}

async function main() {
  const generate = process.argv.includes('--generate');
  const falKey = process.env.FAL_KEY;
  const shots = buildQuickServiceVideos(5);
  if (!falKey) {
    const payload = {
      ok: false,
      reason: 'FAL_KEY missing',
      shots: shots.map((shot) => ({ rank: shot.rank, name: shot.name, park: shot.park })),
    };
    writeStatus(payload);
    console.log(JSON.stringify(payload, null, 2));
    process.exitCode = 1;
    return;
  }

  writeStatus({ ok: true, phase: 'quoting', generate });
  const fal = createFal({ falKey, billingKey: process.env.FAL_BILLING_KEY || falKey });
  let quoteTotal = 0;
  const quotes = [];
  let quoteError = null;
  try {
    for (const shot of shots) {
      const quote = await fal.quote(shot.endpoint, Number(shot.input.duration));
      quoteTotal += quote.amount;
      quotes.push({ rank: shot.rank, name: shot.name, amount: quote.amount, unit: quote.unit });
    }
  } catch (err) {
    quoteError = err.message;
  }
  let balance = null;
  let balanceError = null;
  try {
    balance = await fal.balance();
  } catch (err) {
    balanceError = err.message;
  }
  const quoted = {
    ok: true,
    phase: generate ? 'quoted' : 'quoted-only',
    balance,
    balanceError,
    quoteTotal,
    quoteError,
    quotes,
    generate,
  };
  writeStatus(quoted);
  console.log(JSON.stringify(quoted, null, 2));
  if (!generate) {
    console.log('Pass --generate to spend fal credits and render the ten clips.');
    return;
  }
  if (Number.isFinite(balance) && quoteTotal > 0 && quoteTotal > balance) {
    writeStatus({ ok: false, phase: 'blocked', reason: 'Insufficient fal balance', balance, quoteTotal, quotes });
    throw new Error('Insufficient fal balance for the quick-service list');
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const saved = [];
  for (const shot of shots) {
    writeStatus({ ok: true, phase: 'rendering', rank: shot.rank, name: shot.name, balance, quoteTotal, saved });
    console.log(`Submitting ${shot.rank}. ${shot.name}…`);
    const submitted = await fal.submit(shot.endpoint, shot.input);
    let result = null;
    for (let i = 0; i < 90; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      const polled = await fal.poll(submitted);
      if (!polled) continue;
      if (polled.failed) throw new Error(`Shot ${shot.rank} failed${polled.refusal ? ' (refusal)' : ''}`);
      result = polled.result;
      break;
    }
    if (!result) throw new Error(`Timed out waiting for ${shot.name}`);
    const mediaUrl = result?.video?.url || result?.data?.video?.url;
    if (!mediaUrl) throw new Error(`No video URL for ${shot.name}`);
    const file = path.join(OUT_DIR, `${String(shot.rank).padStart(2, '0')}.mp4`);
    await download(mediaUrl, file);
    saved.push({ rank: shot.rank, name: shot.name, file, url: mediaUrl });
    writeStatus({ ok: true, phase: 'rendering', rank: shot.rank, name: shot.name, balance, quoteTotal, saved });
    console.log(JSON.stringify({ saved: shot.rank, name: shot.name, url: mediaUrl }));
  }
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({ saved }, null, 2));
  const done = { ok: true, phase: 'complete', outDir: OUT_DIR, count: saved.length, balance, quoteTotal, saved };
  writeStatus(done);
  console.log(JSON.stringify({ ok: true, outDir: OUT_DIR, count: saved.length }, null, 2));
}

main().catch((err) => {
  try {
    writeStatus({ ok: false, phase: 'failed', reason: err.message });
  } catch {}
  console.error(err.message);
  process.exitCode = 1;
});
