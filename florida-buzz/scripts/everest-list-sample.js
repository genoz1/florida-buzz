#!/usr/bin/env node
'use strict';

/**
 * One ride-list sample: Expedition Everest exterior + attraction, Geno voice.
 *   node scripts/everest-list-sample.js --generate
 */

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const { createFal } = require('../lib/reels/fal');
const { buildEverestSample } = require('../lib/listVideos/everestSample');
const { concatSilent, muxVoice } = require('../lib/listVideos/muxVoice');
const { config: podcastConfig } = require('../lib/podcasts/config');
const { createElevenTts } = require('../lib/podcasts/elevenTts');

const OUT_DIR = process.env.LIST_VIDEO_OUT_DIR || '/tmp/fb-everest-sample';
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

async function renderShot(fal, shot, file) {
  const submitted = await fal.submit(shot.endpoint, shot.input);
  let result = null;
  for (let i = 0; i < 90; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    const polled = await fal.poll(submitted);
    if (!polled) continue;
    if (polled.failed) throw new Error(`${shot.view} failed${polled.refusal ? ' (refusal)' : ''}`);
    result = polled.result;
    break;
  }
  if (!result) throw new Error(`Timed out waiting for ${shot.view}`);
  const mediaUrl = result?.video?.url || result?.data?.video?.url;
  if (!mediaUrl) throw new Error(`No video URL for ${shot.view}`);
  await download(mediaUrl, file);
  return mediaUrl;
}

async function main() {
  const generate = process.argv.includes('--generate');
  const falKey = process.env.FAL_KEY;
  const shots = buildEverestSample(5);
  const ttsCfg = { ...podcastConfig(process.env), generation: true };
  if (!falKey || !ttsCfg.elevenApiKey || !ttsCfg.elevenVoiceGeno) {
    writeStatus({
      ok: false,
      reason: !falKey ? 'FAL_KEY missing' : 'ELEVENLABS Geno voice is missing',
    });
    process.exitCode = 1;
    return;
  }

  writeStatus({ ok: true, phase: 'quoting', generate, name: shots[0].name });
  const fal = createFal({ falKey, billingKey: process.env.FAL_BILLING_KEY || falKey });
  let quoteTotal = 0;
  let quoteError = null;
  try {
    for (const shot of shots) {
      const quote = await fal.quote(shot.endpoint, Number(shot.input.duration));
      quoteTotal += quote.amount;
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
  writeStatus({ ok: true, phase: generate ? 'quoted' : 'quoted-only', balance, balanceError, quoteTotal, quoteError, generate });
  console.log(JSON.stringify({ balance, quoteTotal, quoteError, balanceError, generate }));
  if (!generate) return;
  if (Number.isFinite(balance) && quoteTotal > 0 && quoteTotal > balance) {
    writeStatus({ ok: false, phase: 'blocked', reason: 'Insufficient fal balance', balance, quoteTotal });
    throw new Error('Insufficient fal balance for the Everest sample');
  }

  const tts = createElevenTts(ttsCfg);
  const silentClips = [];
  const saved = [];
  for (const shot of shots) {
    writeStatus({ ok: true, phase: 'rendering', view: shot.view, name: shot.name, balance, quoteTotal, saved });
    const file = path.join(OUT_DIR, `${shot.view}.mp4`);
    const url = await renderShot(fal, shot, file);
    silentClips.push(file);
    saved.push({ view: shot.view, file, url });
  }

  writeStatus({ ok: true, phase: 'voice', name: shots[0].name, balance, quoteTotal, saved });
  const spoken = await tts.synthesizeText(shots[0].spoken);
  const voiceFile = path.join(OUT_DIR, 'geno.mp3');
  fs.writeFileSync(voiceFile, spoken.buffer);
  const silent = path.join(OUT_DIR, 'silent.mp4');
  const master = path.join(OUT_DIR, 'everest-sample.mp4');
  concatSilent(silentClips, silent);
  muxVoice(silent, voiceFile, master);
  const done = {
    ok: true,
    phase: 'complete',
    master,
    voiceId: spoken.voiceId,
    spoken: shots[0].spoken,
    balance,
    quoteTotal,
    saved,
  };
  writeStatus(done);
  console.log(JSON.stringify({ ok: true, master, voiceId: spoken.voiceId, count: saved.length }));
}

main().catch((err) => {
  try { writeStatus({ ok: false, phase: 'failed', reason: err.message }); } catch {}
  console.error(err.message);
  process.exitCode = 1;
});
