#!/usr/bin/env node
'use strict';

/**
 * Attach Geno voice to the already-rendered Everest silent clips.
 * Does not submit new Seedance jobs.
 */

require('dotenv').config();

const fs = require('node:fs');
const path = require('node:path');
const { spokenLine } = require('../lib/listVideos/everestSample');
const { concatSilent, muxVoice } = require('../lib/listVideos/muxVoice');
const { config: podcastConfig } = require('../lib/podcasts/config');
const { createElevenTts } = require('../lib/podcasts/elevenTts');

const OUT_DIR = process.env.LIST_VIDEO_OUT_DIR || '/tmp/fb-everest-sample';
const STATUS = path.join(OUT_DIR, 'status.json');
const CLIPS = [
  {
    view: 'exterior',
    url: 'https://v3b.fal.media/files/b/0ab64a7e/z-oreTHH8m-CWXzt8ro2L_video.mp4',
  },
  {
    view: 'attraction',
    url: 'https://v3b.fal.media/files/b/0ab64a86/Yqz7Sh1JJbaGX6hTHfiE2_video.mp4',
  },
];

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
  const ttsCfg = { ...podcastConfig(process.env), generation: true };
  if (!ttsCfg.elevenApiKey || !ttsCfg.elevenVoiceGeno) {
    writeStatus({ ok: false, reason: 'ELEVENLABS Geno voice is missing' });
    process.exitCode = 1;
    return;
  }
  writeStatus({ ok: true, phase: 'quoted-only', generate, quoteTotal: 0, note: 'voice mux only' });
  if (!generate) return;

  const silentClips = [];
  for (const clip of CLIPS) {
    writeStatus({ ok: true, phase: 'downloading', view: clip.view });
    const file = path.join(OUT_DIR, `${clip.view}.mp4`);
    await download(clip.url, file);
    silentClips.push(file);
  }
  writeStatus({ ok: true, phase: 'voice' });
  const tts = createElevenTts(ttsCfg);
  const spoken = await tts.synthesizeText(spokenLine());
  const voiceFile = path.join(OUT_DIR, 'geno.mp3');
  fs.writeFileSync(voiceFile, spoken.buffer);
  const silent = path.join(OUT_DIR, 'silent.mp4');
  const master = path.join(OUT_DIR, 'everest-sample.mp4');
  concatSilent(silentClips, silent);
  muxVoice(silent, voiceFile, master);
  writeStatus({
    ok: true,
    phase: 'complete',
    master,
    voiceId: spoken.voiceId,
    spoken: spokenLine(),
  });
  console.log(JSON.stringify({ ok: true, master, voiceId: spoken.voiceId }));
}

main().catch((err) => {
  try { writeStatus({ ok: false, phase: 'failed', reason: err.message }); } catch {}
  console.error(err.message);
  process.exitCode = 1;
});
