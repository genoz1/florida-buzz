'use strict';

/**
 * Classify OpenAI image-generation failures for podcast stills.
 * Distinguishes input moderation, output moderation, image-relevance
 * failures, and temporary API errors. Does not retry or rewrite prompts.
 */

const IMAGE_ERROR_KINDS = Object.freeze({
  INPUT_MODERATION: 'input_moderation',
  OUTPUT_MODERATION: 'output_moderation',
  MODERATION_UNKNOWN: 'moderation_unknown',
  IMAGE_RELEVANCE: 'image_relevance',
  TEMPORARY_API: 'temporary_api',
  GENERATION_FAILED: 'generation_failed',
});

const LICENSE_OK =
  /public domain|cc0|cc[- ]?by|creative commons attribution|pdm|pd[- ]old|no rights reserved/i;

class ImageApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ImageApiError';
    this.kind = details.kind || IMAGE_ERROR_KINDS.GENERATION_FAILED;
    this.httpStatus = details.httpStatus ?? null;
    this.code = details.code || null;
    this.type = details.type || null;
    this.requestId = details.requestId || null;
    this.model = details.model || null;
    this.moderationStage = details.moderationStage || null;
    this.categories = Array.isArray(details.categories) ? details.categories : [];
    this.timestamp = details.timestamp || new Date().toISOString();
    this.endpoint = details.endpoint || null;
    this.body = details.body || null;
  }
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get(name) || headers.get(name.toLowerCase()) || null;
  }
  const key = Object.keys(headers).find((entry) => entry.toLowerCase() === name.toLowerCase());
  return key ? headers[key] : null;
}

function parseErrorBody(text) {
  const raw = String(text || '');
  try {
    return JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function extractApiError(parsed) {
  if (!parsed || typeof parsed !== 'object') return {};
  if (parsed.error && typeof parsed.error === 'object') return parsed.error;
  return parsed;
}

function moderationStageFrom(details, text) {
  const stage = String(
    details?.moderation_stage
    || details?.moderationStage
    || ''
  ).trim().toLowerCase();
  if (stage === 'input' || stage === 'output' || stage === 'unknown') return stage;
  const hay = String(text || '');
  const fromText = hay.match(/moderation_stage["'\s:=]+["']?(input|output|unknown)/i);
  return fromText ? fromText[1].toLowerCase() : null;
}

function categoriesFrom(details, text) {
  if (Array.isArray(details?.categories)) {
    return details.categories.map((entry) => String(entry)).filter(Boolean);
  }
  const match = String(text || '').match(/"categories"\s*:\s*\[([^\]]*)\]/);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((entry) => entry.replace(/["'\s]/g, ''))
    .filter(Boolean);
}

function kindFromModerationStage(stage) {
  if (stage === 'input') return IMAGE_ERROR_KINDS.INPUT_MODERATION;
  if (stage === 'output') return IMAGE_ERROR_KINDS.OUTPUT_MODERATION;
  return IMAGE_ERROR_KINDS.MODERATION_UNKNOWN;
}

function isTemporaryStatus(status) {
  const code = Number(status);
  return code === 408 || code === 409 || code === 425 || code === 429 || code >= 500;
}

function looksTemporary(text, status) {
  if (isTemporaryStatus(status)) return true;
  return /timeout|timed out|temporar|rate limit|unavailable|econnreset|enotfound|socket hang up|503|502|504|429/i.test(
    String(text || '')
  );
}

function looksRelevanceFailure(text) {
  return /no_matching_subject_image|reference_failed_verification|reference_is_people|relevance|wrong subject|does not depict|subject mismatch|generic (?:magic kingdom|park)|failed visual review/i.test(
    String(text || '')
  );
}

function classifyImageApiFailure(input = {}) {
  if (input instanceof ImageApiError) {
    return describeImageApiError(input);
  }
  const err = input.error || input;
  if (err instanceof ImageApiError) return describeImageApiError(err);

  const message = String(input.message || err?.message || input.error || input || '');
  const parsed = parseErrorBody(input.body || message);
  const apiError = extractApiError(parsed);
  const status = Number(input.httpStatus || err?.httpStatus || err?.status || 0) || null;
  const code = String(input.code || err?.code || apiError.code || '').trim() || null;
  const type = String(input.type || err?.type || apiError.type || '').trim() || null;
  const details = apiError.moderation_details || apiError.moderationDetails || input.moderation_details || {};
  const stage = moderationStageFrom(details, message) || input.moderationStage || err?.moderationStage || null;
  const categories = categoriesFrom(details, message);
  const requestId =
    input.requestId
    || err?.requestId
    || apiError.request_id
    || parsed?.request_id
    || (message.match(/\breq_[a-zA-Z0-9]+\b/) || [])[0]
    || null;
  const timestamp = input.timestamp || err?.timestamp || new Date().toISOString();
  const model = input.model || err?.model || null;

  let kind = IMAGE_ERROR_KINDS.GENERATION_FAILED;
  if (code === 'moderation_blocked' || /moderation_blocked/i.test(message)) {
    kind = kindFromModerationStage(stage);
  } else if (looksRelevanceFailure(message) || input.kind === IMAGE_ERROR_KINDS.IMAGE_RELEVANCE) {
    kind = IMAGE_ERROR_KINDS.IMAGE_RELEVANCE;
  } else if (looksTemporary(message, status) || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
    kind = IMAGE_ERROR_KINDS.TEMPORARY_API;
  }

  return {
    kind,
    httpStatus: status,
    code,
    type,
    requestId,
    model,
    moderationStage: stage,
    categories,
    timestamp,
    message,
    endpoint: input.endpoint || err?.endpoint || null,
  };
}

function describeImageApiError(err) {
  if (!err) {
    return classifyImageApiFailure({ message: 'unknown image error' });
  }
  if (err instanceof ImageApiError) {
    return {
      kind: err.kind,
      httpStatus: err.httpStatus,
      code: err.code,
      type: err.type,
      requestId: err.requestId,
      model: err.model,
      moderationStage: err.moderationStage,
      categories: err.categories || [],
      timestamp: err.timestamp,
      message: err.message,
      endpoint: err.endpoint,
    };
  }
  return classifyImageApiFailure(err);
}

function isModerationKind(kind) {
  return (
    kind === IMAGE_ERROR_KINDS.INPUT_MODERATION
    || kind === IMAGE_ERROR_KINDS.OUTPUT_MODERATION
    || kind === IMAGE_ERROR_KINDS.MODERATION_UNKNOWN
  );
}

function isModerationFailure(value) {
  const classified = value?.kind ? value : classifyImageApiFailure(value);
  return isModerationKind(classified.kind);
}

function shouldStopAutomaticStillGeneration(value) {
  return isModerationFailure(value);
}

function stillFailureReason(classified) {
  if (!classified) return IMAGE_ERROR_KINDS.GENERATION_FAILED;
  if (classified.kind === IMAGE_ERROR_KINDS.IMAGE_RELEVANCE) return 'image_relevance';
  return classified.kind || IMAGE_ERROR_KINDS.GENERATION_FAILED;
}

function formatStillError(classified, fallback = '') {
  const info = classified?.kind ? classified : classifyImageApiFailure(classified || fallback);
  const parts = [stillFailureReason(info)];
  if (info.moderationStage) parts.push(`stage=${info.moderationStage}`);
  if (info.categories?.length) parts.push(`categories=${info.categories.join(',')}`);
  if (info.requestId) parts.push(`request_id=${info.requestId}`);
  if (info.model) parts.push(`model=${info.model}`);
  if (info.timestamp) parts.push(`at=${info.timestamp}`);
  const detail = String(info.message || fallback || '').replace(/\s+/g, ' ').trim();
  if (detail && !parts.join(' ').includes(detail.slice(0, 40))) {
    parts.push(detail.slice(0, 400));
  }
  return parts.join(' · ');
}

function mergeStillDiagnostics(previous = {}, next = {}) {
  const priorIds = Array.isArray(previous.request_ids) ? previous.request_ids : [];
  const nextId = next.requestId || next.request_id || null;
  const requestIds = [...priorIds];
  if (nextId && !requestIds.includes(nextId)) requestIds.push(nextId);
  const priorCount = Number(previous.block_count || previous.moderation_block_count || 0);
  const moderation = isModerationKind(next.kind);
  const blockCount = moderation ? priorCount + 1 : priorCount;
  return {
    kind: next.kind || previous.kind || null,
    request_id: nextId || previous.request_id || previous.openai_request_id || null,
    request_ids: requestIds,
    model: next.model || previous.model || previous.openai_model || null,
    moderation_stage: next.moderationStage || next.moderation_stage || previous.moderation_stage || null,
    categories: next.categories?.length ? next.categories : previous.categories || previous.openai_categories || [],
    http_status: next.httpStatus ?? previous.http_status ?? null,
    code: next.code || previous.code || null,
    type: next.type || previous.type || null,
    timestamp: next.timestamp || previous.timestamp || previous.error_at || new Date().toISOString(),
    endpoint: next.endpoint || previous.endpoint || null,
    block_count: blockCount,
    support_needed: moderation && blockCount >= 2,
  };
}

function buildSupportPack({
  episodeId = '',
  stillId = '',
  label = '',
  diagnostics = {},
} = {}) {
  const requestIds = Array.isArray(diagnostics.request_ids) && diagnostics.request_ids.length
    ? diagnostics.request_ids
    : diagnostics.request_id
      ? [diagnostics.request_id]
      : [];
  return [
    'OpenAI image moderation support details',
    `episode_id: ${episodeId || 'unknown'}`,
    `still_id: ${stillId || 'unknown'}`,
    `label: ${label || 'unknown'}`,
    `model: ${diagnostics.model || 'unknown'}`,
    `moderation_stage: ${diagnostics.moderation_stage || 'unknown'}`,
    `categories: ${(diagnostics.categories || []).join(', ') || 'none'}`,
    `request_ids: ${requestIds.join(', ') || 'none'}`,
    `latest_timestamp: ${diagnostics.timestamp || 'unknown'}`,
    `http_status: ${diagnostics.http_status ?? 'unknown'}`,
    `error_code: ${diagnostics.code || 'unknown'}`,
    `error_type: ${diagnostics.type || 'unknown'}`,
    `block_count: ${diagnostics.block_count || 0}`,
    'The blocked image was not returned. Prompts were not rewritten to evade moderation.',
    'Please review these request IDs for a possible false positive.',
  ].join('\n');
}

function diagnosticFieldsFrom(classified, previousItem = {}) {
  const merged = mergeStillDiagnostics(previousItem.generation_diagnostics || previousItem, classified);
  return {
    error_kind: classified.kind,
    openai_request_id: merged.request_id,
    openai_model: merged.model,
    moderation_stage: merged.moderation_stage,
    openai_categories: merged.categories,
    error_at: merged.timestamp,
    generation_diagnostics: merged,
    support_needed: merged.support_needed,
  };
}

function createImageApiError({
  status,
  bodyText,
  headers,
  model,
  endpoint,
  timestamp = new Date().toISOString(),
} = {}) {
  const parsed = parseErrorBody(bodyText);
  const apiError = extractApiError(parsed);
  const requestId =
    headerValue(headers, 'x-request-id')
    || headerValue(headers, 'openai-request-id')
    || apiError.request_id
    || parsed?.request_id
    || null;
  const classified = classifyImageApiFailure({
    httpStatus: status,
    body: bodyText,
    message: bodyText,
    code: apiError.code,
    type: apiError.type,
    requestId,
    model,
    endpoint,
    timestamp,
    moderation_details: apiError.moderation_details,
  });
  const prefix = endpoint && String(endpoint).includes('/edits')
    ? 'OpenAI image edit API error'
    : 'OpenAI image API error';
  const message = `${prefix} ${status}: ${String(bodyText || '').slice(0, 2000)}`;
  return new ImageApiError(message, {
    ...classified,
    requestId,
    model,
    endpoint,
    timestamp,
    body: String(bodyText || '').slice(0, 4000),
  });
}

function licenseLooksAcceptable(license) {
  const hay = String(license || '').trim();
  if (!hay) return false;
  if (/fair use|noncommercial|no derivative|all rights reserved/i.test(hay) && !LICENSE_OK.test(hay)) {
    return false;
  }
  return LICENSE_OK.test(hay) || /public domain/i.test(hay) || /^cc/i.test(hay);
}

function assertLicensedStillReplacement({
  file,
  license,
  credit,
  sourceUrl,
  subjectNote,
  rightsConfirmed,
  maxBytes = 8 * 1024 * 1024,
} = {}) {
  if (!file || !Buffer.isBuffer(file.buffer) || !file.buffer.length) {
    throw new Error('A replacement image file is required');
  }
  const type = String(file.mimetype || '').toLowerCase();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
    throw new Error('Replacement still must be JPEG, PNG, or WebP');
  }
  if (file.size > maxBytes || file.buffer.length > maxBytes) {
    throw new Error('Replacement still exceeds size limit');
  }
  if (!licenseLooksAcceptable(license)) {
    throw new Error('Replacement still needs a proper license such as CC BY, CC0, or public domain');
  }
  if (!String(credit || '').trim()) {
    throw new Error('Replacement still needs a photo credit');
  }
  const source = String(sourceUrl || '').trim();
  if (!/^https?:\/\//i.test(source)) {
    throw new Error('Replacement still needs a source URL');
  }
  if (!String(subjectNote || '').trim()) {
    throw new Error('Describe how the replacement image matches this story');
  }
  const confirmed = rightsConfirmed === true || rightsConfirmed === 'true' || rightsConfirmed === '1' || rightsConfirmed === 'on';
  if (!confirmed) {
    throw new Error('Confirm you have the right to use this licensed image');
  }
  return true;
}

function shouldReuseExistingStill(previous, { force = false } = {}) {
  if (force || !previous) return false;
  // Approved stills stay on the board even when a sibling is rebuilt.
  if (previous.public_url && previous.status === 'approved') {
    return true;
  }
  if (previous.public_url && previous.status === 'ready') {
    const { stillLooksReusable } = require('./podcasts/stillImageGate');
    return stillLooksReusable(previous, { force });
  }
  if (
    previous.status === 'failed'
    && isModerationKind(previous.error_kind || previous.generation_diagnostics?.kind)
  ) {
    return true;
  }
  return false;
}

module.exports = {
  IMAGE_ERROR_KINDS,
  ImageApiError,
  LICENSE_OK,
  assertLicensedStillReplacement,
  buildSupportPack,
  classifyImageApiFailure,
  createImageApiError,
  describeImageApiError,
  diagnosticFieldsFrom,
  formatStillError,
  isModerationFailure,
  isModerationKind,
  licenseLooksAcceptable,
  mergeStillDiagnostics,
  parseErrorBody,
  shouldReuseExistingStill,
  shouldStopAutomaticStillGeneration,
  stillFailureReason,
};
