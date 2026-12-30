'use strict';

/**
 * Split spoken text into contiguous, ordered portions on sentence boundaries.
 * Every word lands in exactly one portion.
 */

const ABBREVIATION = /^(mr|mrs|ms|dr|st|jr|sr|vs|no|inc|co|u\.s|a\.m|p\.m|e\.g|i\.e|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.$/i;

function wordsOf(text) {
  return String(text || '').split(/\s+/).filter(Boolean);
}

function endsSentence(word) {
  const bare = String(word || '').replace(/["'”’)\]]+$/, '');
  if (!/[.!?…]$/.test(bare)) return false;
  if (ABBREVIATION.test(bare)) return false;
  if (/^[A-Z]\.$/.test(bare)) return false;
  return true;
}

function endsClause(word) {
  return /[,;:—–-]$/.test(String(word || '').replace(/["'”’)\]]+$/, ''));
}

/** Word indexes where a new sentence begins. */
function sentenceStarts(words) {
  const starts = [];
  for (let i = 1; i < words.length; i += 1) {
    if (endsSentence(words[i - 1])) starts.push(i);
  }
  return starts;
}

function clauseStarts(words) {
  const starts = [];
  for (let i = 1; i < words.length; i += 1) {
    if (endsSentence(words[i - 1]) || endsClause(words[i - 1])) starts.push(i);
  }
  return starts;
}

function nearest(candidates, target, low, high) {
  let best = -1;
  for (const index of candidates) {
    if (index < low || index > high) continue;
    if (best < 0 || Math.abs(index - target) < Math.abs(best - target)) best = index;
  }
  return best;
}

/**
 * Return `count` contiguous portions. `preferred` optionally gives a word index
 * for each cut (for example where a second subject begins). Cuts snap to the
 * nearest sentence start inside a window that keeps portions reasonably even.
 */
function splitSpeech(text, count, preferred = []) {
  const words = wordsOf(text);
  const parts = Math.max(1, Math.floor(Number(count) || 1));
  if (parts === 1 || words.length < parts) {
    return Array.from({ length: parts }, (_, i) => (i === 0 ? words.join(' ') : ''));
  }
  const sentences = sentenceStarts(words);
  const clauses = clauseStarts(words);
  const share = words.length / parts;
  const minShare = Math.max(1, Math.floor(share * 0.5));
  const cuts = [];
  let previous = 0;
  for (let i = 1; i < parts; i += 1) {
    const remaining = parts - i;
    const low = previous + minShare;
    const high = Math.min(words.length - remaining * minShare, previous + Math.ceil(share * 1.5));
    const even = Math.round(share * i);
    const wanted = Number.isFinite(preferred[i - 1]) ? preferred[i - 1] : even;
    const target = Math.min(high, Math.max(low, wanted));
    let cut = nearest(sentences, target, low, high);
    if (cut < 0) cut = nearest(clauses, target, low, high);
    if (cut < 0) cut = Math.min(words.length - remaining, Math.max(previous + 1, target));
    cuts.push(cut);
    previous = cut;
  }
  const bounds = [0, ...cuts, words.length];
  return bounds.slice(0, -1).map((start, i) => words.slice(start, bounds[i + 1]).join(' '));
}

module.exports = { endsClause, endsSentence, sentenceStarts, splitSpeech, wordsOf };
