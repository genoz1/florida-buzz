'use strict';

const fs = require('fs');
const { spawn } = require('child_process');
const { endsClause, endsSentence, wordsOf } = require('./speechSplit');
const { allocateDurations, parseMarkedSegments, plainSpeech, wordWeight } = require('./videoPlan');

const FORCED_ALIGNMENT_URL = 'https://api.elevenlabs.io/v1/forced-alignment';

function normalizeWord(word) {
  return String(word || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function segmentWords(scriptText) {
  return parseMarkedSegments(scriptText).map((segment) => ({
    slug: segment.slug,
    segment,
    words: wordsOf(plainSpeech(segment.text)),
  }));
}

/** Map aligned words back onto script words, interpolating any gaps. */
function mapAlignedWords(scriptWords, aligned) {
  const heard = (aligned || [])
    .map((w) => ({ key: normalizeWord(w.text ?? w.word), start: Number(w.start) }))
    .filter((w) => w.key && Number.isFinite(w.start));
  const times = new Array(scriptWords.length).fill(null);
  let j = 0;
  let matched = 0;
  let wanted = 0;
  scriptWords.forEach((word, i) => {
    const key = normalizeWord(word);
    if (!key) return;
    wanted += 1;
    for (let k = j; k < Math.min(heard.length, j + 12); k += 1) {
      if (heard[k].key === key) {
        times[i] = heard[k].start;
        j = k + 1;
        matched += 1;
        break;
      }
    }
  });
  if (!wanted || matched / wanted < 0.8) return null;
  let prev = -1;
  for (let i = 0; i <= times.length; i += 1) {
    if (i < times.length && times[i] == null) continue;
    const from = prev >= 0 ? times[prev] : (i < times.length ? times[i] : 0);
    const to = i < times.length ? times[i] : from;
    for (let k = prev + 1; k < i; k += 1) times[k] = from + ((to - from) * (k - prev)) / (i - prev);
    prev = i;
  }
  for (let i = 1; i < times.length; i += 1) times[i] = Math.max(times[i], times[i - 1]);
  return times;
}

async function forcedAlignWords({ audioPath, text, apiKey, fetchImpl = fetch, timeoutMs = 120000 }) {
  const form = new FormData();
  form.append('file', new Blob([fs.readFileSync(audioPath)], { type: 'audio/mpeg' }), 'episode.mp3');
  form.append('text', text);
  const response = await fetchImpl(FORCED_ALIGNMENT_URL, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Forced alignment failed (${response.status})`);
  const body = await response.json();
  return Array.isArray(body.words) ? body.words : [];
}

function detectPauses(audioPath, ffmpegPath = 'ffmpeg') {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, ['-hide_banner', '-nostats', '-i', audioPath, '-af', 'silencedetect=noise=-35dB:d=0.2', '-f', 'null', '-']);
    let log = '';
    child.stderr.on('data', (chunk) => { log += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`Pause detection failed (${code})`));
      const pauses = [];
      let start = null;
      for (const m of log.matchAll(/silence_(start|end): (-?[\d.]+)/g)) {
        if (m[1] === 'start') start = Number(m[2]);
        else if (start != null) {
          pauses.push({ start, end: Number(m[2]) });
          start = null;
        }
      }
      resolve(pauses);
    });
  });
}

/** Spread words over [start, end], snapping sentence and clause breaks to nearby pauses. */
function alignToPauses(words, start, end, pauses = []) {
  if (!words.length) return [];
  const weights = words.map(wordWeight);
  const cum = [0];
  weights.forEach((w) => cum.push(cum[cum.length - 1] + w));
  const total = cum[words.length] || 1;
  const span = Math.max(0.1, end - start);
  const inside = pauses.filter((p) => p.end > start && p.end < end);
  const anchors = [{ index: 0, time: start }];
  let used = 0;
  let drift = 0;
  for (let i = 1; i < words.length; i += 1) {
    const sentence = endsSentence(words[i - 1]);
    if (!sentence && !endsClause(words[i - 1])) continue;
    const expected = start + (cum[i] / total) * span + drift;
    const window = sentence ? 1.6 : 0.6;
    let best = -1;
    let bestScore = Infinity;
    for (let p = used; p < inside.length; p += 1) {
      const pause = inside[p];
      if (pause.end < expected - window) continue;
      if (pause.end > expected + window) break;
      const length = pause.end - pause.start;
      if (!sentence && length < 0.3) continue;
      const score = Math.abs(pause.end - expected) - Math.min(0.6, length) * 0.8;
      if (score < bestScore) { bestScore = score; best = p; }
    }
    if (best < 0) continue;
    const time = inside[best].end;
    const last = anchors[anchors.length - 1];
    if (time <= last.time + 0.2) continue;
    anchors.push({ index: i, time });
    drift = Math.max(-4, Math.min(4, time - (start + (cum[i] / total) * span)));
    used = best + 1;
  }
  anchors.push({ index: words.length, time: end });
  const times = new Array(words.length);
  for (let a = 0; a < anchors.length - 1; a += 1) {
    const from = anchors[a];
    const to = anchors[a + 1];
    const weight = (cum[to.index] - cum[from.index]) || 1;
    for (let i = from.index; i < to.index; i += 1) {
      times[i] = from.time + ((cum[i] - cum[from.index]) / weight) * (to.time - from.time);
    }
  }
  return times;
}

function groupBySegment(parts, times) {
  const segments = {};
  let offset = 0;
  for (const part of parts) {
    segments[part.slug] = times.slice(offset, offset + part.words.length);
    offset += part.words.length;
  }
  return segments;
}

/** Segment lengths implied by aligned words, so scenes and captions share one clock. */
function durationsFromAlignment(parts, segments, { bumperSeconds, totalSeconds }) {
  const spoken = parts.filter((p) => p.words.length);
  const out = {};
  spoken.forEach((part, i) => {
    const start = i === 0 ? bumperSeconds : segments[part.slug][0];
    const next = spoken[i + 1];
    const end = next ? segments[next.slug][0] : totalSeconds;
    out[part.slug] = Math.max(0.1, end - start);
  });
  return out;
}

async function alignCaptions({
  scriptText,
  audioPath,
  totalSeconds,
  bumperSeconds = 0,
  segmentDurationsBySlug = null,
  elevenApiKey = null,
  ffmpegPath = 'ffmpeg',
  alignWords = forcedAlignWords,
  findPauses = detectPauses,
  log = () => {},
} = {}) {
  const parts = segmentWords(scriptText);
  const all = parts.flatMap((p) => p.words);
  if (!all.length) return null;
  const complete = parts.every((p) => p.words.length) && new Set(parts.map((p) => p.slug)).size === parts.length;
  if (!complete) return null;

  if (elevenApiKey) {
    try {
      const aligned = await alignWords({ audioPath, text: all.join(' '), apiKey: elevenApiKey });
      const times = mapAlignedWords(all, aligned);
      if (times && times[0] >= bumperSeconds - 1.5 && times[times.length - 1] <= totalSeconds + 1) {
        const segments = groupBySegment(parts, times);
        return {
          method: 'forced_alignment',
          segments,
          durationsBySlug: durationsFromAlignment(parts, segments, { bumperSeconds, totalSeconds }),
        };
      }
      log('Forced alignment did not match the script; using pause-based caption timing');
    } catch (err) {
      log(`Forced alignment unavailable (${err.message}); using pause-based caption timing`);
    }
  }

  let pauses = [];
  try {
    pauses = await findPauses(audioPath, ffmpegPath);
  } catch (err) {
    log(`Pause detection unavailable (${err.message}); using estimated caption timing`);
  }
  const timed = allocateDurations({
    segments: parts.map((p) => p.segment),
    totalSeconds,
    introSeconds: bumperSeconds,
    topicMeta: [],
    segmentDurationsBySlug,
  });
  const segments = {};
  let clock = Math.max(0, Number(bumperSeconds) || 0);
  parts.forEach((part, i) => {
    const duration = timed[i].durationSeconds;
    segments[part.slug] = alignToPauses(part.words, clock, clock + duration, pauses);
    clock += duration;
  });
  return { method: pauses.length ? 'pauses' : 'estimate', segments, durationsBySlug: null };
}

module.exports = { alignCaptions, alignToPauses, detectPauses, forcedAlignWords, mapAlignedWords };
