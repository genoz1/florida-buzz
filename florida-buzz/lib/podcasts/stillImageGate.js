'use strict';

/**
 * Shared readiness gate for podcast YouTube stills.
 * A still may be marked READY only after the bytes decode, are large enough
 * to be a real photograph, and are not a blank or near-uniform frame.
 */

const MIN_STILL_WIDTH = 640;
const MIN_STILL_HEIGHT = 360;
const MIN_LUMA_VARIANCE = 18;
const FALLBACK_STILL_SOURCES = new Set([
  'article_ai_as_is',
  'reference_photo',
  'reference_photo_unverified',
  'ai_specific_subject_unverified',
  'ai_specific_subject_forced',
]);

function looksLikeNonImagePayload(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return true;
  const head = buffer.subarray(0, 32).toString('utf8').trim().toLowerCase();
  return head.startsWith('{') || head.startsWith('<') || head.startsWith('not found');
}

function sampleLumaVariance(img) {
  const { width, height, data } = img.bitmap;
  const stepX = Math.max(1, Math.floor(width / 48));
  const stepY = Math.max(1, Math.floor(height / 32));
  let count = 0;
  let sum = 0;
  let sumSq = 0;
  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (width * y + x) << 2;
      const luma = 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
      sum += luma;
      sumSq += luma * luma;
      count += 1;
    }
  }
  if (!count) return 0;
  const mean = sum / count;
  return Math.max(0, sumSq / count - mean * mean);
}

async function inspectStillBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    return { ok: false, reason: 'empty_image', width: 0, height: 0 };
  }
  if (looksLikeNonImagePayload(buffer)) {
    return { ok: false, reason: 'undecodable_image', width: 0, height: 0 };
  }
  try {
    const { Jimp } = require('jimp');
    const img = await Jimp.read(buffer);
    const width = Number(img.bitmap?.width) || 0;
    const height = Number(img.bitmap?.height) || 0;
    if (width < MIN_STILL_WIDTH || height < MIN_STILL_HEIGHT) {
      return { ok: false, reason: 'image_too_small', width, height };
    }
    const variance = sampleLumaVariance(img);
    if (variance < MIN_LUMA_VARIANCE) {
      return { ok: false, reason: 'blank_image', width, height, variance };
    }
    return { ok: true, reason: null, width, height, variance };
  } catch (err) {
    return {
      ok: false,
      reason: 'undecodable_image',
      width: 0,
      height: 0,
      error: err.message,
    };
  }
}

async function assertDecodableStill(buffer) {
  const inspected = await inspectStillBuffer(buffer);
  if (!inspected.ok) {
    const err = new Error(inspected.reason || 'undecodable_image');
    err.code = inspected.reason || 'undecodable_image';
    err.details = inspected;
    throw err;
  }
  return inspected;
}

function isFallbackStillSource(source) {
  return FALLBACK_STILL_SOURCES.has(String(source || ''));
}

function stillLooksReusable(item, { force = false } = {}) {
  if (force || !item) return false;
  if (item.status === 'approved' && item.public_url) return true;
  if (item.status === 'ready' && item.public_url && !isFallbackStillSource(item.source)) {
    return true;
  }
  return false;
}

module.exports = {
  FALLBACK_STILL_SOURCES,
  MIN_LUMA_VARIANCE,
  MIN_STILL_HEIGHT,
  MIN_STILL_WIDTH,
  assertDecodableStill,
  inspectStillBuffer,
  isFallbackStillSource,
  looksLikeNonImagePayload,
  stillLooksReusable,
};
