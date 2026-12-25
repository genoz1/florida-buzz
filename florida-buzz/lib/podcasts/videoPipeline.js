'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { generateValidatedImageResult } = require('../imageGen');
const {
  IMAGE_ERROR_KINDS,
  classifyImageApiFailure,
  describeImageApiError,
  diagnosticFieldsFrom,
  formatStillError,
  shouldReuseExistingStill,
  shouldStopAutomaticStillGeneration,
  stillFailureReason,
} = require('../imageApiErrors');
const { probeMp3DurationSec } = require('./audioPipeline');
const { buildScenePlan, storyHeadline } = require('./videoPlan');
const {
  planStillsFromScript,
  reconcileStillsBoardItems,
  stillMatchesPlan,
} = require('./stillsScriptPlan');
const {
  broadenVisualPrompt,
  buildSpecificSubjectPrompt,
  passageSceneDirection,
  promptFitsPassage,
  hardenPlacePrompt,
  PODCAST_YOUTUBE_REVIEW_INSTRUCTIONS,
} = require('./videoVisuals');
const {
  extractSpecificSubject,
  findPlaceReferencePhoto,
  looksLikePeoplePrimaryText,
  referenceMatchesSubject,
  referenceReviewQuestion,
  withReferencePrompt,
} = require('./placeReferencePhoto');
const {
  fitCoverFrame,
  renderAgendaCard,
  renderBrandCard,
  renderPartnerCard,
  renderCaptionOverlay,
  renderThumbnailFrame,
  renderTopicBackground,
  renderTopicOverlay,
} = require('./videoCards');
const { uploadThumbnail, uploadVideo, updateVideoSnippet, youtubeConfigured } = require('./youtubeClient');
const { stillKey } = require('./youtubeStillsReview');
const { buildYoutubeDescription } = require('./youtubeDescription');
const {
  inspectStillBuffer,
  isFallbackStillSource,
} = require('./stillImageGate');

/** Prefer a real probed MP3 length when episode.duration_seconds is missing or tiny. */
function resolveVideoTotalSeconds(episodeDurationSeconds, probedSeconds) {
  const stored = Number(episodeDurationSeconds);
  const probed = Number(probedSeconds);
  if (Number.isFinite(probed) && probed >= 30) {
    // Stored duration is often null after upload-only publishes; probe is source of truth.
    if (!Number.isFinite(stored) || stored < 30 || Math.abs(stored - probed) > 15) return probed;
    return stored;
  }
  if (Number.isFinite(stored) && stored >= 30) return stored;
  throw new Error(
    `Cannot build a YouTube video without a usable audio duration (stored=${episodeDurationSeconds}, probed=${probedSeconds})`
  );
}

const execFileAsync = promisify(execFile);

function safeSlug(value) {
  return String(value || 'visual').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'visual';
}

function stripHtml(value) {
  return String(value || '').replace(/<br\s*\/?\s*>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Slow continuous camera pan for the topic PHOTO only.
 *
 * Crop x/y are integers, so tiny travel (old ~8% overscan at 1080p) holds a few
 * frames then jumps a pixel. Pan at 2× with ~20% overscan and bilinear downscale
 * so each step is sub-pixel and looks smooth — without the 4K lanczos cost that
 * stalled App Platform renders for nearly an hour.
 *
 * Subject/caption chrome is a separate transparent overlay composited AFTER this
 * pan so the top-left box stays pinned while the photo moves.
 *
 * Long story clips finish the pan in ~24s then hold; dragging a tiny pan across
 * a full minute reintroduces stutter. No zoompan breathing.
 */
function topicPanChain({ durationSeconds, sceneIndex = 0 } = {}) {
  const duration = Math.max(0.8, Number(durationSeconds) || 1);
  const workW = 3840;
  const workH = 2160;
  const overscan = 1.2;
  const cropW = Math.round((1920 * 2) / overscan);
  const cropH = Math.round((1080 * 2) / overscan);
  const maxX = Math.max(1, workW - cropW);
  const maxY = Math.max(1, workH - cropH);
  const dirs = [
    { x0: 0, y0: Math.round(maxY * 0.18), x1: maxX, y1: Math.round(maxY * 0.82) },
    { x0: maxX, y0: Math.round(maxY * 0.22), x1: 0, y1: Math.round(maxY * 0.78) },
    { x0: Math.round(maxX * 0.08), y0: maxY, x1: Math.round(maxX * 0.92), y1: 0 },
    { x0: Math.round(maxX * 0.92), y0: 0, x1: Math.round(maxX * 0.08), y1: maxY },
  ];
  const dir = dirs[Math.abs(Number(sceneIndex) || 0) % dirs.length];
  // Keep ≥~1 work-px/frame so motion never plateaus; hold after the pan window.
  const panSeconds = Math.min(duration, 24);
  const progress = `min(1\\,t/${panSeconds.toFixed(3)})`;
  const xExpr = `${dir.x0}+(${dir.x1 - dir.x0})*${progress}`;
  const yExpr = `${dir.y0}+(${dir.y1 - dir.y0})*${progress}`;
  return (
    `fps=30,scale=${workW}:${workH}:flags=bilinear,` +
    `crop=${cropW}:${cropH}:'${xExpr}':'${yExpr}',` +
    `scale=1920:1080:flags=bilinear`
  );
}

/** Single-input pan+fade (tests / fallback). Prefer topicMotionOverlayFilter in render. */
function topicMotionFilter({ durationSeconds, sceneIndex = 0 } = {}) {
  const duration = Math.max(0.8, Number(durationSeconds) || 1);
  const fadeOut = Math.max(0, duration - 0.35).toFixed(3);
  return (
    `${topicPanChain({ durationSeconds: duration, sceneIndex })},` +
    `fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOut}:d=0.35`
  );
}

/** Pan input 0, then pin transparent chrome from input 1 (subject box + caption). */
function topicMotionOverlayFilter({ durationSeconds, sceneIndex = 0 } = {}) {
  const duration = Math.max(0.8, Number(durationSeconds) || 1);
  const fadeOut = Math.max(0, duration - 0.35).toFixed(3);
  const pan = topicPanChain({ durationSeconds: duration, sceneIndex });
  return (
    `[0:v]${pan}[bg];` +
    `[bg][1:v]overlay=0:0:format=auto,` +
    `fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOut}:d=0.35`
  );
}

/**
 * Pan photo (0) + always-on header chrome (1) + timed caption plates (2..N).
 * Caption inputs use enable=between so text advances with the spoken beats.
 */
function topicMotionTimedCaptionFilter({ durationSeconds, sceneIndex = 0, captionBeats = [] } = {}) {
  const duration = Math.max(0.8, Number(durationSeconds) || 1);
  const fadeOut = Math.max(0, duration - 0.35).toFixed(3);
  const pan = topicPanChain({ durationSeconds: duration, sceneIndex });
  const beats = Array.isArray(captionBeats) ? captionBeats.filter((b) => String(b?.text || '').trim()) : [];
  if (!beats.length) {
    return topicMotionOverlayFilter({ durationSeconds: duration, sceneIndex });
  }

  let filter = `[0:v]${pan}[bg];[bg][1:v]overlay=0:0:format=auto[h]`;
  let last = 'h';
  beats.forEach((beat, index) => {
    const inputIdx = index + 2;
    const start = Math.max(0, Number(beat.start) || 0).toFixed(3);
    const end = Math.min(duration, Math.max(Number(beat.end) || duration, Number(beat.start) || 0)).toFixed(3);
    const out = index === beats.length - 1 ? 'vout' : `c${index}`;
    filter += `;[${last}][${inputIdx}:v]overlay=0:0:enable='between(t\\,${start}\\,${end})':format=auto[${out}]`;
    last = out;
  });
  filter += `;[${last}]fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOut}:d=0.35[v]`;
  return filter;
}

function stationaryFilter(durationSeconds) {
  const duration = Math.max(0.8, Number(durationSeconds) || 1);
  const fadeOut = Math.max(0, duration - 0.35).toFixed(3);
  return `fps=30,fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOut}:d=0.35`;
}

async function fetchBuffer(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(120000) });
  if (!response.ok) throw new Error(`Could not download ${url} (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

function parseJsonObject(value) {
  let text = String(value || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('Topic planner returned no JSON object');
  text = text.slice(start, end + 1)
    // Common model slips that break JSON.parse
    .replace(/,\s*([}\]])/g, '$1')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ');
  try {
    return JSON.parse(text);
  } catch (firstError) {
    // Escape raw newlines inside string values (another common model slip).
    let inString = false;
    let escaped = '';
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (ch === '"' && text[i - 1] !== '\\') inString = !inString;
      if (inString && (ch === '\n' || ch === '\r')) {
        escaped += '\\n';
        continue;
      }
      escaped += ch;
    }
    try {
      return JSON.parse(escaped);
    } catch {
      throw firstError;
    }
  }
}

function promptForRejectedStill(scene, direction = '') {
  const passage = String(scene?.passage || scene?.caption || '').replace(/\s+/g, ' ').trim();
  const note = String(direction || '').replace(/\s+/g, ' ').trim();
  return buildSpecificSubjectPrompt({
    label: scene?.label || '',
    category: scene?.category || '',
    direction: note,
    prompt: scene?.prompt || '',
    narration: passage,
  });
}

function groundedTitle(candidate, passage, fallback) {
  const title = storyHeadline(candidate, '');
  if (!title) return fallback;
  const hay = String(passage || '').toLowerCase();
  const words = title.toLowerCase().split(/\s+/).filter((word) => word.length > 3);
  if (words.length && words.every((word) => hay.includes(word))) return title;
  return fallback;
}

async function planTopicVisuals({ episode, aiText, sources = [], imagesPerTopic = 2 }) {
  const planned = planStillsFromScript({
    scriptText: episode.script_text || '',
    sources,
    imagesPerTopic,
  });
  const fallbackTopics = () => planned.topics;
  if (!planned.topics.length || !aiText?.generateText) return fallbackTopics();
  // The script plan is the source of truth. The model may only refine titles
  // and prompts for subjects already found in the narration.
  const evidence = planned.stills.map((still) => ({
    slug: still.segmentSlug,
    imageIndex: still.imageIndex,
    subject: still.subject,
    transcript: String(still.passage || '').slice(0, 700),
  }));
  const system = `You plan accurate cinematic illustrated visuals for the Florida Buzz Disney World news podcast YouTube episode.
Return strict JSON only (no markdown): {"topics":[{"slug":"story-1","title":"short on-screen topic title","description":"max 5 words, under 32 characters","category":"stable-reusable-category","prompts":["prompt 1","prompt 2"]}]}.
Each title is a 2-6 word headline of the place or subject already named in that still's transcript. Never introduce a subject that is absent from the transcript, even if it appeared in research notes or a mismatched headline.
Keep each description to at most 5 words and 32 characters so it fits one agenda-menu line. End on a real noun or verb — never on for/to/the/a/of. Use one prompt per planned still. Each prompt is ONE sentence naming the ONE real Walt Disney World subject from that narration passage, as a plainer park scene. Prefer the story's specific product, holiday display, food, merchandise, attraction, or resort setting — never substitute a generic Magic Kingdom Christmas postcard, Main Street train station, entrance turnstiles, or Cinderella Castle when the story is about something more specific (e.g. a gingerbread giraffe display, Animal Kingdom evening safari hours). Never people panels, crowds of identifiable guests, or costumes as the central subject. Style: photorealistic travel photo intent, natural daylight unless the passage is at night, NO yellow cast. Never celebrities/named characters/unknown panelists. Never mashups or invented attractions. No readable text. Escape all quotes inside strings. Use the transcript only as evidence.
Geography locks: Magic Kingdom ticket machines are at the entrance before the railroad bridge — never on Main Street with the castle. BoardWalk is pedestrian wood only. runDisney on park paths only. Contemporary monorail THROUGH the A-frame.`;
  const user = JSON.stringify({ episodeTitle: episode.title, stills: evidence });
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const raw = await aiText.generateText(system, user, attempt === 1 ? 2200 : 1600);
      const parsed = parseJsonObject(raw);
      const topics = Array.isArray(parsed.topics) ? parsed.topics : [];
      if (!topics.length) throw new Error('Topic planner returned empty topics');
      return planned.topics.map((topic) => {
        const aiTopic = topics.find((entry) => entry && entry.slug === topic.slug) || {};
        const topicPassage = planned.stills
          .filter((still) => still.segmentSlug === topic.slug)
          .map((still) => still.passage)
          .join(' ');
        const topicStills = planned.stills.filter((still) => still.segmentSlug === topic.slug);
        const prompts = Array.isArray(aiTopic.prompts) ? aiTopic.prompts.filter(Boolean) : [];
        return {
          ...topic,
          title: groundedTitle(aiTopic.title, topicPassage, topic.title),
          description: String(aiTopic.description || topic.description || '').replace(/\s+/g, ' ').trim(),
          category: String(aiTopic.category || topic.category || 'disney-world-news').trim() || 'disney-world-news',
          prompts: topic.prompts.map((prompt, index) => {
            const stillPassage = topicStills[index]?.passage || topicPassage;
            const candidate = prompts[index] || prompt;
            return promptFitsPassage(candidate, stillPassage) ? candidate : prompt;
          }),
        };
      });
    } catch (err) {
      console.warn(`[podcasts] Topic visual planner attempt ${attempt} failed: ${err.message}`);
      if (attempt === 2) {
        console.warn('[podcasts] Continuing YouTube render with script-derived story titles (planner JSON unusable)');
        return fallbackTopics();
      }
    }
  }
  return fallbackTopics();
}

function createVideoPipeline({
  cfg,
  store,
  supabase,
  aiText,
  ffmpegPath,
  deps = {},
} = {}) {
  const generateValidated = deps.generateValidatedImageResult || generateValidatedImageResult;
  const lookupReference = deps.findPlaceReferencePhoto || findPlaceReferencePhoto;
  const validateImage = deps.validateGeneratedImage || null;
  const generateStillImage = deps.generateImage || null;
  const editStillImage = deps.editImageFromReference || null;
  const resolveScenePlan = deps.resolveScenePlan || null;
  async function findAsset(storagePath) {
    if (!supabase) return null;
    const { data, error } = await supabase.from('podcast_assets').select('*').eq('storage_path', storagePath).limit(1);
    if (error) throw new Error(error.message);
    return data?.[0] || null;
  }

  async function saveVisual(buffer, storagePath) {
    // Always upload bytes so a later accepted still can replace a prior candidate.
    const publicUrl = await store.uploadBytes(cfg.artworkBucket, storagePath, buffer, 'image/png');
    const existing = await findAsset(storagePath);
    if (existing?.public_url) return publicUrl || existing.public_url;
    await store.createAsset({
      kind: 'youtube_image',
      storage_path: storagePath,
      public_url: publicUrl,
      content_type: 'image/png',
      byte_size: buffer.length,
      checksum: crypto.createHash('sha256').update(buffer).digest('hex'),
    });
    return publicUrl;
  }

  async function applyStillColorFix(buffer) {
    const { Jimp } = require('jimp');
    const { coolYellowCast } = require('../coolYellowCast');
    const img = await Jimp.read(buffer);
    coolYellowCast(img, 0.72);
    return img.getBuffer('image/png');
  }

  async function reviewStillBuffer(buffer, scene, reference) {
    const { validateGeneratedImage, assertCompletedReview } = require('../imageValidation');
    const validate = validateImage || validateGeneratedImage;
    try {
      const review = assertCompletedReview(
        await validate(buffer, {
          title: scene.label,
          subject: scene.label,
          location: 'Walt Disney World Resort',
          slug: scene.visualKey,
          reviewInstructions: PODCAST_YOUTUBE_REVIEW_INSTRUCTIONS,
          reviewQuestion: referenceReviewQuestion({
            label: scene.label,
            category: scene.category,
            reference,
            narration: scene.caption || scene.prompt || '',
          }),
        })
      );
      const ok = review?.acceptable === true && Array.isArray(review.issues) && review.issues.length === 0;
      return {
        ok,
        correction: String(review?.correction || review?.issues?.join('; ') || '').slice(0, 500),
      };
    } catch (err) {
      return { ok: false, correction: `review_unavailable: ${err.message}` };
    }
  }

  async function finalizeGeneratedStill(buffer, source) {
    const decoded = await inspectStillBuffer(buffer);
    if (!decoded.ok) {
      return {
        rejected: true,
        correction: decoded.reason,
        errorKind: IMAGE_ERROR_KINDS.IMAGE_RELEVANCE,
      };
    }
    const photo = await applyStillColorFix(buffer);
    const ready = await inspectStillBuffer(photo);
    if (!ready.ok) {
      return {
        rejected: true,
        correction: ready.reason,
        errorKind: IMAGE_ERROR_KINDS.IMAGE_RELEVANCE,
      };
    }
    return { buffer: photo, source };
  }

  async function referenceMayInformGeneration(reference, scene) {
    if (!reference?.buffer) return null;
    if (
      reference.subjectKind === 'people'
      || looksLikePeoplePrimaryText(reference.title, reference.query, reference.credit, scene.label)
    ) {
      console.warn(`[podcasts] Reference photo is people-primary for ${scene.label}; generating from the story instead`);
      return null;
    }
    const decoded = await inspectStillBuffer(reference.buffer);
    if (!decoded.ok) {
      console.warn(`[podcasts] Reference photo failed decode for ${scene.label}: ${decoded.reason}`);
      return null;
    }
    const reviewed = await reviewStillBuffer(reference.buffer, scene, reference);
    if (!reviewed.ok) {
      console.warn(
        `[podcasts] Reference photo cannot inform ${scene.label}: ${reviewed.correction || 'failed review'}`
      );
      return null;
    }
    return reference;
  }

  async function tryGenerateTopicStill(prompt, scene, reference) {
    if (!reference?.buffer) {
      return { rejected: true, correction: 'no_place_reference' };
    }
    let captured = null;
    const { PODCAST_YOUTUBE_PHOTOREAL_STYLE } = require('./videoVisuals');
    const editImageFromReference = editStillImage || require('../openai').editImageFromReference;
    const lockedPrompt = withReferencePrompt(
      hardenPlacePrompt(prompt, {
        label: scene.label,
        category: scene.category,
      }),
      reference
    );
    const result = await generateValidated(
      lockedPrompt,
      { title: scene.label, slug: scene.visualKey, subject: scene.label, location: 'Walt Disney World Resort' },
      {
        styleRequirements: PODCAST_YOUTUBE_PHOTOREAL_STYLE,
        reviewInstructions: PODCAST_YOUTUBE_REVIEW_INSTRUCTIONS,
        reviewQuestion: referenceReviewQuestion({
          label: scene.label,
          category: scene.category,
          reference,
          narration: scene.caption || '',
        }),
        maxAttempts: 1,
        generate: (text) =>
          editImageFromReference(text, reference.buffer, {
            quality: 'high',
            mimeType: reference.mimeType || 'image/png',
            inputFidelity: 'high',
          }),
        validate: validateImage || undefined,
        store: async (buffer) => {
          captured = buffer;
          return `memory://candidate`;
        },
      }
    );
    if (result.status === 'accepted' && captured) {
      return finalizeGeneratedStill(captured, 'ai_from_reference');
    }
    const classified = result.diagnostics || classifyImageApiFailure({
      message: result.error || result.correction || result.status,
      kind: result.status === 'rejected' ? IMAGE_ERROR_KINDS.IMAGE_RELEVANCE : undefined,
    });
    if (result.status === 'rejected' && !result.diagnostics) {
      classified.kind = IMAGE_ERROR_KINDS.IMAGE_RELEVANCE;
    }
    return {
      rejected: true,
      correction: result.correction || result.error || result.status,
      errorKind: classified.kind,
      diagnostics: classified,
    };
  }

  /**
   * Generate an original photoreal still for the story subject.
   * Review must pass and the bytes must decode. Unverified or forced images
   * are never returned as READY candidates.
   */
  async function tryGenerateSpecificSubjectStill(scene, {
    direction = '',
  } = {}) {
    let captured = null;
    const { PODCAST_YOUTUBE_PHOTOREAL_STYLE, isWeakGenericDirection } = require('./videoVisuals');
    const generateImage = generateStillImage || require('../openai').generateImage;
    const effectiveDirection = isWeakGenericDirection(direction) ? '' : String(direction || '').trim();
    const specificPrompt = buildSpecificSubjectPrompt({
      label: scene.label,
      category: scene.category,
      direction: effectiveDirection,
      prompt: scene.prompt,
      narration: scene.caption || '',
    });
    const subject =
      passageSceneDirection({
        passage: scene.caption || scene.passage || '',
        label: '',
        prompt: scene.prompt,
      })
      || extractSpecificSubject(effectiveDirection, scene.caption || scene.passage || '', scene.prompt)
      || scene.label
      || 'story subject';
    let result;
    try {
      result = await generateValidated(
        specificPrompt,
        { title: scene.label, slug: scene.visualKey, subject, location: 'Walt Disney World Resort' },
        {
          styleRequirements: String(PODCAST_YOUTUBE_PHOTOREAL_STYLE)
            .replace(/A real reference photograph[\s\S]*?not in the reference\.\s*/i, '')
            .replace(/Tight subject lock[\s\S]*?preserving that subject\.\s*/i, (
              'Tight subject lock (CRITICAL): the hero must be the exact story/admin subject — '
              + 'not a substitute landmark.\n\n'
            )),
          reviewInstructions: PODCAST_YOUTUBE_REVIEW_INSTRUCTIONS,
          reviewQuestion:
            `Podcast story title: ${String(scene.label || '').slice(0, 180)}\n`
            + `Required subject: ${String(subject).slice(0, 180)}\n`
            + (scene.caption ? `Narration segment: ${String(scene.caption).slice(0, 280)}\n` : '')
            + (effectiveDirection ? `Admin direction: ${String(effectiveDirection).slice(0, 240)}\n` : '')
            + 'PASS only if the still clearly depicts that specific subject (product/display/place/food/restaurant/venue), '
            + 'looks photorealistic with neutral daylight (no yellow wash), is not blank, and is NOT a generic '
            + 'Main Street train station / Cinderella Castle / Spaceship Earth substitute. '
            + 'Do not accept an unknown guest as the central subject. '
            + 'A close photoreal view of the named holiday display/product/restaurant is acceptable even without a stock reference photo.',
          maxAttempts: 2,
          generate: (text) => generateImage(text, { quality: 'high' }),
          validate: validateImage || undefined,
          store: async (buffer) => {
            captured = buffer;
            return `memory://candidate`;
          },
        }
      );
    } catch (err) {
      const diagnostics = describeImageApiError(err);
      result = {
        status: 'generation_failed',
        error: err.message,
        correction: err.message,
        errorKind: diagnostics.kind,
        diagnostics,
      };
    }
    if (result.status === 'accepted' && captured) {
      return finalizeGeneratedStill(captured, 'ai_specific_subject');
    }
    const classified = result.diagnostics || classifyImageApiFailure({
      message: result.error || result.correction || result.status,
      kind: result.status === 'rejected' ? IMAGE_ERROR_KINDS.IMAGE_RELEVANCE : undefined,
    });
    if (result.status === 'rejected' && !result.diagnostics) {
      classified.kind = IMAGE_ERROR_KINDS.IMAGE_RELEVANCE;
    }
    if (result.status === 'review_failed') {
      classified.kind = IMAGE_ERROR_KINDS.IMAGE_RELEVANCE;
    }
    return {
      rejected: true,
      correction: result.correction || result.error || result.status,
      errorKind: classified.kind,
      diagnostics: classified,
    };
  }

  function failedStillResult(scene, storagePath, specificAi, fallbackReason) {
    const classified = specificAi?.diagnostics || classifyImageApiFailure({
      message: specificAi?.correction || fallbackReason,
      kind: specificAi?.errorKind,
    });
    if (specificAi?.errorKind) classified.kind = specificAi.errorKind;
    const reason = classified.kind && classified.kind !== IMAGE_ERROR_KINDS.GENERATION_FAILED
      ? stillFailureReason(classified)
      : fallbackReason;
    return {
      ok: false,
      reason,
      label: scene.label,
      storagePath,
      correction: formatStillError(classified, specificAi?.correction || fallbackReason),
      errorKind: classified.kind,
      diagnostics: classified,
    };
  }

  async function acceptGeneratedStill(scene, storagePath, generated, reference = null) {
    if (!Buffer.isBuffer(generated?.buffer)) return null;
    const decoded = await inspectStillBuffer(generated.buffer);
    if (!decoded.ok) {
      return failedStillResult(scene, storagePath, {
        correction: decoded.reason,
        errorKind: IMAGE_ERROR_KINDS.IMAGE_RELEVANCE,
      }, decoded.reason);
    }
    await saveVisual(generated.buffer, storagePath);
    return {
      ok: true,
      buffer: generated.buffer,
      storagePath,
      source: generated.source,
      reference,
      reviewWarning: null,
    };
  }

  /**
   * Build one original story still. Reference photographs may inform accuracy,
   * but they never become the published still. A card is READY only after the
   * generated image decodes and passes subject review.
   */
  async function buildVerifiedTopicStill(scene, {
    episode,
    force = false,
    forReview = false,
    direction = '',
    storagePath: storagePathOverride = null,
  } = {}) {
    const storagePath =
      storagePathOverride
      || `youtube-visuals/v6/episodes/${safeSlug(episode.id)}/${safeSlug(scene.segmentSlug)}-${Number(scene.imageIndex) || 0}.png`;
    if (!force) {
      const existing = await findAsset(storagePath);
      if (existing?.public_url) {
        try {
          const cached = await fetchBuffer(existing.public_url);
          const decoded = await inspectStillBuffer(cached);
          if (decoded.ok) {
            if (forReview) {
              const reviewed = await reviewStillBuffer(cached, scene, null);
              if (!reviewed.ok) {
                console.warn(
                  `[podcasts] Cached still failed subject review for ${storagePath}: ${reviewed.correction}`
                );
              } else {
                console.log(`[podcasts] Reusing verified YouTube still ${storagePath}`);
                return { ok: true, buffer: cached, storagePath, source: 'cached' };
              }
            } else {
              console.log(`[podcasts] Reusing verified YouTube still ${storagePath}`);
              return { ok: true, buffer: cached, storagePath, source: 'cached' };
            }
          }
          console.warn(`[podcasts] Cached still failed decode for ${storagePath}: ${decoded.reason}`);
        } catch (err) {
          console.warn(`[podcasts] Cached still unavailable for ${storagePath}: ${err.message}`);
        }
      }
    }

    const note = String(direction || '').trim();
    console.log(
      `[podcasts] Building original YouTube still ${storagePath} for ${scene.label}`
      + (note ? ` (admin direction: ${note.slice(0, 120)})` : '')
    );
    let reference = await lookupReference({
      label: scene.label,
      category: scene.category,
      prompt: scene.prompt,
      direction: note,
      episodeId: episode.id,
      store,
      supabase,
    });
    if (
      reference?.buffer
      && !referenceMatchesSubject(reference, {
        label: scene.label,
        prompt: scene.prompt,
        direction: note,
        category: scene.category,
      })
    ) {
      console.warn(
        `[podcasts] Discarding mismatched reference for ${scene.label}: ${reference.title || reference.imageUrl}`
      );
      reference = null;
    }
    reference = await referenceMayInformGeneration(reference, scene);

    if (reference?.buffer) {
      console.log(
        `[podcasts] Using reference only to inform generation for ${scene.label}: ${reference.source}`
        + (reference.imageOrigin ? `/${reference.imageOrigin}` : '')
        + ` — ${reference.title || reference.imageUrl}`
      );
      const directedPrompt = note
        ? `Admin-requested YouTube still. Follow this direction exactly: ${note}. `
          + `Show that subject clearly. Original story context: ${scene.label}.`
        : `${scene.prompt || scene.label}. Narration: ${String(scene.caption || '').slice(0, 280)}`;
      const ai = await tryGenerateTopicStill(directedPrompt, scene, reference);
      const accepted = await acceptGeneratedStill(scene, storagePath, ai, reference);
      if (accepted) {
        console.log(`[podcasts] Verified original still from reference guidance for ${scene.label}`);
        return accepted;
      }
      if (shouldStopAutomaticStillGeneration(ai.diagnostics || ai.errorKind)) {
        console.error(
          `[podcasts] STILL BLOCKED for ${scene.label}: ${ai.errorKind || 'moderation'}`
          + (ai.diagnostics?.requestId ? ` request_id=${ai.diagnostics.requestId}` : '')
        );
        return failedStillResult(scene, storagePath, ai, ai.errorKind || 'output_moderation');
      }
      console.warn(
        `[podcasts] Reference-informed generation missed ${scene.label}; generating from the story subject (${ai.correction || 'rejected'})`
      );
    } else {
      console.warn(
        `[podcasts] No usable accuracy reference for ${scene.label}; generating an original story still`
      );
    }

    const specificAi = await tryGenerateSpecificSubjectStill(scene, { direction: note });
    const acceptedSpecific = await acceptGeneratedStill(scene, storagePath, specificAi, null);
    if (acceptedSpecific) {
      console.log(`[podcasts] Original story still generated for ${scene.label}`);
      return acceptedSpecific;
    }
    console.error(
      `[podcasts] STILL BLOCKED for ${scene.label}: ${specificAi.errorKind || specificAi.correction || 'generation_failed'}`
      + (specificAi.diagnostics?.requestId ? ` request_id=${specificAi.diagnostics.requestId}` : '')
    );
    return failedStillResult(
      scene,
      storagePath,
      specificAi,
      specificAi.correction || 'no_matching_subject_image'
    );
  }

  async function prepareAllTopicStills(plan, { episode, force = false } = {}) {
    const topicScenes = plan.scenes.filter((scene) => scene.kind === 'topic');
    const prepared = new Map();
    const failures = [];
    for (const scene of topicScenes) {
      const key = `${scene.segmentSlug}:${Number(scene.imageIndex) || 0}`;
      const result = await buildVerifiedTopicStill(scene, { episode, force });
      if (!result.ok) {
        failures.push({
          key,
          label: scene.label,
          reason: result.reason,
          correction: result.correction || null,
        });
        continue;
      }
      prepared.set(key, result);
    }
    return { prepared, failures, topicCount: topicScenes.length };
  }

  function stillItemFromScene(scene, result = {}) {
    const id = stillKey(scene.segmentSlug, scene.imageIndex);
    return {
      id,
      segment_slug: scene.segmentSlug,
      image_index: Number(scene.imageIndex) || 0,
      label: scene.label,
      subject: scene.subject || scene.label,
      category: scene.category || '',
      prompt: scene.prompt || '',
      caption: scene.caption || scene.passage || '',
      passage: scene.passage || scene.caption || '',
      source_title: scene.sourceTitle || '',
      visual_key: scene.visualKey || '',
      public_url: result.public_url || null,
      storage_path: result.storagePath || result.storage_path || null,
      source: result.source || null,
      status: result.status || 'pending',
      rejection_note: result.rejection_note || '',
      error: result.error || null,
      reference_credit: result.reference?.credit || result.reference_credit || null,
      error_kind: result.error_kind || result.errorKind || null,
      openai_request_id: result.openai_request_id || result.diagnostics?.requestId || null,
      openai_model: result.openai_model || result.diagnostics?.model || null,
      moderation_stage: result.moderation_stage || result.diagnostics?.moderationStage || null,
      openai_categories: result.openai_categories || result.diagnostics?.categories || null,
      error_at: result.error_at || result.diagnostics?.timestamp || null,
      generation_diagnostics: result.generation_diagnostics || result.diagnostics || null,
      support_needed: Boolean(result.support_needed),
      support_pack: result.support_pack || null,
    };
  }

  async function plannedTopicMeta(episode) {
    const sources = typeof store.listSources === 'function'
      ? await store.listSources(episode.id).catch(() => [])
      : [];
    return planTopicVisuals({
      episode,
      aiText,
      sources,
      imagesPerTopic: cfg.youtubeImagesPerTopic,
    });
  }

  async function resolvePlanForEpisode(episode, opts = {}) {
    if (typeof resolveScenePlan === 'function') {
      return resolveScenePlan(episode, opts);
    }
    return buildScenePlanForEpisode(episode, opts);
  }

  async function buildScenePlanForEpisode(episode, { forcePlan = false } = {}) {
    if (!episode.audio_url) throw new Error('Episode has no permanent audio URL');
    const show = await store.getShowById(episode.show_id);
    if (!show) throw new Error(`Show not found for episode ${episode.id}`);
    const [audioBuffer, topicMeta] = await Promise.all([
      fetchBuffer(episode.audio_url),
      plannedTopicMeta(episode),
    ]);
    const probedSeconds = await probeMp3DurationSec(audioBuffer, ffmpegPath);
    const totalSeconds = resolveVideoTotalSeconds(episode.duration_seconds, probedSeconds);
    if (
      forcePlan ||
      !Number(episode.duration_seconds) ||
      Math.abs(Number(episode.duration_seconds) - totalSeconds) > 1
    ) {
      if (typeof store.updateEpisode === 'function') {
        await store.updateEpisode(episode.id, { duration_seconds: Math.round(totalSeconds) }).catch((err) => {
          console.warn(`[podcasts] Could not backfill duration_seconds for ${episode.id}: ${err.message}`);
        });
      }
    }
    const sources = typeof store.listSources === 'function'
      ? await store.listSources(episode.id).catch(() => [])
      : [];
    const stillPlan = planStillsFromScript({
      scriptText: episode.script_text,
      sources,
      imagesPerTopic: cfg.youtubeImagesPerTopic,
    });
    const plan = buildScenePlan({
      scriptText: episode.script_text,
      totalSeconds,
      bumperSeconds: cfg.youtubeIntroSeconds,
      topicMeta,
      imagesPerTopic: cfg.youtubeImagesPerTopic,
      episodeId: episode.id,
      stillPlan,
      sources,
    });
    return { plan, show, totalSeconds, topicMeta, stillPlan };
  }

  /**
   * Generate (or reuse) every story still for admin review. Does not assemble video.
   */
  async function prepareStillsBoard(episode, { force = false, existingBoard = null, onProgress = null } = {}) {
    const { plan } = await resolvePlanForEpisode(episode);
    const topicScenes = plan.scenes.filter((scene) => scene.kind === 'topic');
    const reconciled = reconcileStillsBoardItems(existingBoard?.items || [], topicScenes);
    const prior = new Map(reconciled.items.map((item) => [item.id, item]));
    const items = [];
    let failedCount = 0;
    for (const scene of topicScenes) {
      const id = stillKey(scene.segmentSlug, scene.imageIndex);
      const previous = prior.get(id);
      if (shouldReuseExistingStill(previous, { force }) && stillMatchesPlan(previous, scene)) {
        if (previous.status === 'failed') failedCount += 1;
        items.push({
          ...stillItemFromScene(scene, previous),
          status: previous.status,
          public_url: previous.public_url || null,
          storage_path: previous.storage_path || previous.storagePath || null,
          source: previous.source || previous.status,
          rejection_note: previous.rejection_note || '',
          error: previous.error || null,
        });
        continue;
      }
      const result = await buildVerifiedTopicStill(scene, {
        episode,
        force: force || Boolean(previous?.rejection_note) || isFallbackStillSource(previous?.source),
        forReview: true,
      });
      const decoded = result.ok ? await inspectStillBuffer(result.buffer) : { ok: false, reason: result.reason };
      if (!result.ok || !decoded.ok) {
        failedCount += 1;
        const diagnostics = diagnosticFieldsFrom(result.diagnostics || classifyImageApiFailure({
          message: result.correction || decoded.reason || result.reason,
          kind: result.errorKind,
        }), previous || {});
        items.push(
          stillItemFromScene(scene, {
            status: 'failed',
            storagePath: result.storagePath,
            error: `${result.reason || decoded.reason}${result.correction ? `: ${result.correction}` : ''}`,
            rejection_note: previous?.rejection_note || '',
            ...diagnostics,
          })
        );
        // Persist partial progress so the dashboard fills in while later stories generate.
        if (typeof onProgress === 'function') {
          await onProgress({ items: [...items], failedCount, topicCount: topicScenes.length });
        }
        continue;
      }
      const asset = await findAsset(result.storagePath);
      const publicUrl = asset?.public_url || (await saveVisual(result.buffer, result.storagePath));
      if (!publicUrl) {
        failedCount += 1;
        items.push(
          stillItemFromScene(scene, {
            status: 'failed',
            storagePath: result.storagePath,
            error: 'image_unavailable',
            rejection_note: previous?.rejection_note || '',
          })
        );
        continue;
      }
      items.push(
        stillItemFromScene(scene, {
          status: 'ready',
          public_url: publicUrl,
          storagePath: result.storagePath,
          source: result.source,
          reference: result.reference,
          rejection_note: '',
          error: null,
        })
      );
      if (typeof onProgress === 'function') {
        await onProgress({ items: [...items], failedCount, topicCount: topicScenes.length });
      }
    }
    return { items, failedCount, topicCount: topicScenes.length };
  }

  /**
   * Rebuild one rejected still using optional admin direction text.
   * Approved siblings on the board are untouched — only this stillId is rebuilt.
   */
  async function regenerateStillForReview(episode, stillId, { direction = '' } = {}) {
    const { plan } = await resolvePlanForEpisode(episode);
    const scene = plan.scenes.find(
      (entry) => entry.kind === 'topic' && stillKey(entry.segmentSlug, entry.imageIndex) === stillId
    );
    if (!scene) throw new Error(`Still scene not found for ${stillId}`);
    const { isWeakGenericDirection } = require('./videoVisuals');
    // Ignore sticky generic "Magic Kingdom Christmas" notes — use the story label instead.
    const note = isWeakGenericDirection(direction) ? '' : String(direction || '').trim();
    const passage = scene.passage || scene.caption || '';
    const passagePrompt = promptForRejectedStill(scene, note);
    const directedScene = {
      ...scene,
      // Rejected stills follow the spoken passage and ask for a plainer park scene.
      // A concrete admin direction can refine the shot without replacing the narration.
      prompt: passagePrompt,
      caption: passage,
      passage,
    };
    // New storage path every regen so CDN/browser cache cannot show the previous still.
    const storagePath =
      `youtube-visuals/v5/episodes/${safeSlug(episode.id)}/`
      + `${safeSlug(scene.segmentSlug)}-${Number(scene.imageIndex) || 0}-r${Date.now().toString(36)}.png`;
    const result = await buildVerifiedTopicStill(directedScene, {
      episode,
      force: true,
      forReview: true,
      direction: note,
      storagePath,
    });
    const decoded = result.ok ? await inspectStillBuffer(result.buffer) : { ok: false, reason: result.reason };
    if (!result.ok || !decoded.ok) {
      const previous = (episode.outline_json?.youtube_stills?.items || []).find((item) => item.id === stillId) || {};
      const diagnostics = diagnosticFieldsFrom(result.diagnostics || classifyImageApiFailure({
        message: result.correction || decoded.reason || result.reason,
        kind: result.errorKind,
      }), previous);
      return stillItemFromScene(scene, {
        status: 'failed',
        storagePath: result.storagePath,
        error: `${result.reason || decoded.reason}${result.correction ? `: ${result.correction}` : ''}`,
        rejection_note: note,
        ...diagnostics,
      });
    }
    const asset = await findAsset(result.storagePath);
    const publicUrl = asset?.public_url || (await saveVisual(result.buffer, result.storagePath));
    if (!publicUrl) {
      return stillItemFromScene(scene, {
        status: 'failed',
        storagePath: result.storagePath,
        error: 'image_unavailable',
        rejection_note: note,
      });
    }
    return stillItemFromScene(scene, {
      status: 'ready',
      public_url: publicUrl,
      storagePath: result.storagePath,
      source: result.source,
      reference: result.reference,
      rejection_note: note,
      error: null,
    });
  }

  async function loadApprovedStillsMap(board, plannedScenes = []) {
    const prepared = new Map();
    const failures = [];
    const planned = Array.isArray(plannedScenes) ? plannedScenes.filter((scene) => scene.kind === 'topic') : [];
    const items = planned.length
      ? planned.map((scene) => {
        const match = (board?.items || []).find((item) => stillMatchesPlan(item, scene));
        return match || {
          segment_slug: scene.segmentSlug,
          image_index: scene.imageIndex,
          label: scene.label,
          status: 'missing',
          public_url: null,
        };
      })
      : (board?.items || []);
    for (const item of items) {
      const key = `${item.segment_slug}:${Number(item.image_index) || 0}`;
      if (item.status !== 'approved' || !item.public_url) {
        failures.push({
          key,
          label: item.label,
          reason: item.status === 'failed' ? 'failed' : item.status === 'missing' ? 'not_in_script_plan' : 'not_approved',
          correction: item.error || item.rejection_note || null,
        });
        continue;
      }
      try {
        const buffer = await fetchBuffer(item.public_url);
        prepared.set(key, {
          ok: true,
          buffer,
          storagePath: item.storage_path,
          source: item.source || 'approved_board',
        });
      } catch (err) {
        failures.push({ key, label: item.label, reason: 'download_failed', correction: err.message });
      }
    }
    return { prepared, failures };
  }

  async function runFfmpeg(args) {
    // Cap threads so the App Platform web process can still answer /healthz
    // while a create-from-stills worker is encoding.
    await execFileAsync(
      ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-threads',
        '1',
        '-filter_threads',
        '1',
        '-filter_complex_threads',
        '1',
        ...args,
      ],
      {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 20 * 60 * 1000,
        killSignal: 'SIGKILL',
      }
    );
  }

  function yieldEventLoop() {
    return new Promise((resolve) => setImmediate(resolve));
  }

  async function renderVideo({ episode, show, force = false, approvedStillsBoard = null } = {}) {
    if (!episode.audio_url) throw new Error('Episode has no permanent audio URL');
    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'florida-buzz-youtube-'));
    try {
      console.log(`[podcasts] YouTube render fetch start for episode ${episode.id}`);
      const [audioBuffer, coverBuffer, topicMeta] = await Promise.all([
        fetchBuffer(episode.audio_url),
        fetchBuffer(episode.artwork_url || show.cover_url),
        plannedTopicMeta(episode),
      ]);
      await yieldEventLoop();
      console.log(
        `[podcasts] YouTube render fetch done for episode ${episode.id} ` +
          `(audio=${audioBuffer.length}B cover=${coverBuffer.length}B)`
      );
      const audioPath = path.join(workDir, 'episode.mp3');
      await fs.promises.writeFile(audioPath, audioBuffer);
      const probedSeconds = await probeMp3DurationSec(audioBuffer, ffmpegPath);
      const totalSeconds = resolveVideoTotalSeconds(episode.duration_seconds, probedSeconds);
      if (!Number(episode.duration_seconds) || Math.abs(Number(episode.duration_seconds) - totalSeconds) > 1) {
        console.warn(
          `[podcasts] YouTube timing uses probed audio duration ${totalSeconds.toFixed(1)}s ` +
            `(episode.duration_seconds=${episode.duration_seconds == null ? 'null' : episode.duration_seconds})`
        );
        if (typeof store.updateEpisode === 'function') {
          await store.updateEpisode(episode.id, { duration_seconds: Math.round(totalSeconds) }).catch((err) => {
            console.warn(`[podcasts] Could not backfill duration_seconds for ${episode.id}: ${err.message}`);
          });
        }
      }
      const segmentDurationsBySlug =
        episode?.outline_json?.audio_section_timings
        && typeof episode.outline_json.audio_section_timings === 'object'
          ? episode.outline_json.audio_section_timings
          : null;
      const sourcesForPlan = typeof store.listSources === 'function'
        ? await store.listSources(episode.id).catch(() => [])
        : [];
      const stillPlan = planStillsFromScript({
        scriptText: episode.script_text,
        sources: sourcesForPlan,
        imagesPerTopic: cfg.youtubeImagesPerTopic,
      });
      const plan = buildScenePlan({
        scriptText: episode.script_text,
        totalSeconds,
        bumperSeconds: cfg.youtubeIntroSeconds,
        topicMeta,
        imagesPerTopic: cfg.youtubeImagesPerTopic,
        episodeId: episode.id,
        segmentDurationsBySlug,
        stillPlan,
        sources: sourcesForPlan,
      });
      if (segmentDurationsBySlug) {
        console.log(`[podcasts] YouTube scene timing using stored TTS section durations for ${episode.id}`);
      } else {
        console.warn(
          `[podcasts] YouTube scene timing using word-count estimates for ${episode.id} ` +
            `(no outline_json.audio_section_timings yet — regenerate preview audio to improve sync)`
        );
      }
      const agendaFooter = episode.published_at
        ? `FLORIDA BUZZ: DISNEY - ${new Date(episode.published_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}`
        : 'FLORIDA BUZZ: DISNEY WORLD';
      const topicCount = plan.scenes.filter((scene) => scene.kind === 'topic').length;
      let prepared;
      let failures;
      if (approvedStillsBoard) {
        // Admin-approved board is the only still source when creating the video.
        ({ prepared, failures } = await loadApprovedStillsMap(approvedStillsBoard, plan.scenes));
        if (failures.length || prepared.size < topicCount) {
          const summary = failures.map((f) => `${f.label} (${f.reason})`).join('; ') || 'incomplete approved still set';
          const err = new Error(`YouTube stills not fully approved — refusing to render/publish: ${summary}`);
          err.code = 'STILLS_INCOMPLETE';
          err.failures = failures;
          console.error(`[podcasts] ${err.message}`);
          throw err;
        }
        console.log(
          `[podcasts] Using ${prepared.size} admin-approved story stills for episode ${episode.id}; assembling video`
        );
      } else {
        // Legacy path: generate + verify stills inline (blocked for normal publish; admin review required).
        ({ prepared, failures } = await prepareAllTopicStills(plan, { episode, force }));
        if (failures.length || prepared.size < topicCount) {
          const summary = failures.map((f) => `${f.label} (${f.reason})`).join('; ') || 'incomplete still set';
          const err = new Error(`YouTube stills incomplete — refusing to render/publish: ${summary}`);
          err.code = 'STILLS_INCOMPLETE';
          err.failures = failures;
          console.error(`[podcasts] ${err.message}`);
          throw err;
        }
        console.log(`[podcasts] All ${prepared.size} story stills verified for episode ${episode.id}; assembling video`);
      }

      const agendaBuffer = await renderAgendaCard({ coverBuffer, topics: plan.topics, footer: agendaFooter });
      const brandBuffer = await renderBrandCard({
        coverBuffer,
        label: 'Florida Buzz Disney Podcast',
        cta: 'Like & Subscribe',
      });
      const partnerBuffer = await renderPartnerCard({ coverBuffer });
      // Square podcast artwork must letterbox into 16:9 — never crop FLORIDA BUZZ off the top.
      const coverFrame = await fitCoverFrame(coverBuffer);
      const sceneClips = [];
      let thumbnailBuffer = null;
      let topicMotionIndex = 0;
      for (let i = 0; i < plan.scenes.length; i += 1) {
        const scene = plan.scenes[i];
        const imagePath = path.join(workDir, `scene-${String(i).padStart(3, '0')}.png`);
        const overlayPath = path.join(workDir, `overlay-${String(i).padStart(3, '0')}.png`);
        const clipPath = path.join(workDir, `clip-${String(i).padStart(3, '0')}.mp4`);
        const duration = Math.max(0.8, Number(scene.durationSeconds) || 1);
        const startedAt = Date.now();
        console.log(
          `[podcasts] Rendering YouTube clip ${i + 1}/${plan.scenes.length} kind=${scene.kind} ` +
            `dur=${duration.toFixed(1)}s label=${String(scene.label || scene.kind).slice(0, 60)}`
        );

        if (scene.kind === 'topic') {
          const key = `${scene.segmentSlug}:${Number(scene.imageIndex) || 0}`;
          const still = prepared.get(key);
          if (!still?.buffer) {
            const err = new Error(`Missing verified still for ${scene.label}`);
            err.code = 'STILLS_INCOMPLETE';
            throw err;
          }
          // Pan the photo; pin header chrome; advance caption plates with speech beats.
          const captionBeats = Array.isArray(scene.captionBeats) && scene.captionBeats.length
            ? scene.captionBeats
            : [{ text: scene.caption || '', start: 0, end: duration }];
          const timedBeats = captionBeats.filter((beat) => String(beat?.text || '').trim());
          const useTimedCaptions = timedBeats.length > 1;

          const [background, overlay] = await Promise.all([
            renderTopicBackground(still.buffer),
            renderTopicOverlay({
              label: scene.label,
              category: scene.category,
              // Header-only when timed plates will cycle; otherwise burn one caption in.
              caption: useTimedCaptions ? '' : (timedBeats[0]?.text || scene.caption || ''),
              aiLabel: false,
            }),
          ]);
          await Promise.all([
            fs.promises.writeFile(imagePath, background),
            fs.promises.writeFile(overlayPath, overlay),
          ]);

          const ffmpegInputs = ['-loop', '1', '-i', imagePath, '-loop', '1', '-i', overlayPath];
          if (useTimedCaptions) {
            for (let beatIndex = 0; beatIndex < timedBeats.length; beatIndex += 1) {
              const captionPath = path.join(
                workDir,
                `caption-${String(i).padStart(3, '0')}-${String(beatIndex).padStart(2, '0')}.png`
              );
              await fs.promises.writeFile(captionPath, await renderCaptionOverlay(timedBeats[beatIndex].text));
              ffmpegInputs.push('-loop', '1', '-i', captionPath);
            }
          }

          if (!thumbnailBuffer) {
            thumbnailBuffer = await renderThumbnailFrame(still.buffer, {
              label: scene.label,
              category: scene.category,
            });
          }
          const filterComplex = useTimedCaptions
            ? topicMotionTimedCaptionFilter({
              durationSeconds: duration,
              sceneIndex: topicMotionIndex++,
              captionBeats: timedBeats,
            })
            : topicMotionOverlayFilter({
              durationSeconds: duration,
              sceneIndex: topicMotionIndex++,
            });
          const ffmpegArgs = [
            ...ffmpegInputs,
            '-filter_complex', filterComplex,
            '-t', duration.toFixed(3), '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
            '-pix_fmt', 'yuv420p', '-r', '30', '-threads', '1',
          ];
          if (useTimedCaptions) {
            ffmpegArgs.push('-map', '[v]');
          }
          ffmpegArgs.push(clipPath);
          await runFfmpeg(ffmpegArgs);
          // Drop decoded still bytes once this topic clip is on disk.
          if (still?.buffer) still.buffer = null;
        } else {
          const imageBuffer =
            scene.kind === 'agenda'
              ? agendaBuffer
              : scene.kind === 'partner'
                ? partnerBuffer
                : scene.kind === 'brand'
                  ? brandBuffer
                  : coverFrame;
          await fs.promises.writeFile(imagePath, imageBuffer);
          await runFfmpeg([
            '-loop', '1', '-i', imagePath,
            '-vf', stationaryFilter(duration),
            '-t', duration.toFixed(3), '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
            '-pix_fmt', 'yuv420p', '-r', '30', '-threads', '1', clipPath,
          ]);
        }
        console.log(
          `[podcasts] YouTube clip ${i + 1}/${plan.scenes.length} done in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`
        );
        sceneClips.push(clipPath);
        // Keep the HTTP event loop responsive for App Platform health checks.
        await yieldEventLoop();
      }
      const concatList = path.join(workDir, 'clips.txt');
      await fs.promises.writeFile(concatList, sceneClips.map((file) => `file '${file.replace(/'/g, "'\\''")}'`).join('\n'));
      const silentVideo = path.join(workDir, 'silent.mp4');
      await runFfmpeg(['-f', 'concat', '-safe', '0', '-i', concatList, '-c', 'copy', silentVideo]);
      const outputPath = path.join(workDir, 'florida-buzz-podcast.mp4');
      await runFfmpeg([
        '-i', silentVideo, '-i', audioPath,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
        '-shortest', '-movflags', '+faststart', outputPath,
      ]);
      return { outputPath, workDir, plan, thumbnailBuffer };
    } catch (error) {
      await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  async function publishEpisode(episode, { force = false, approvedStillsBoard = null } = {}) {
    const episodeId = episode?.id || 'unknown';
    if (!cfg.youtubeEnabled) {
      console.warn(`[podcasts] YouTube skipped for episode ${episodeId}: disabled`);
      return { skipped: true, reason: 'disabled' };
    }
    if (!youtubeConfigured(cfg)) {
      console.warn(`[podcasts] YouTube skipped for episode ${episodeId}: oauth_not_configured`);
      return { skipped: true, reason: 'oauth_not_configured' };
    }
    if (!approvedStillsBoard) {
      console.warn(
        `[podcasts] YouTube skipped for episode ${episodeId}: stills_review_required (approve stills on the podcast dashboard first)`
      );
      return { skipped: true, reason: 'stills_review_required' };
    }
    const key = `youtube/${episode.id}`;
    const existing = await findAsset(key);
    if (existing?.public_url && !force) {
      console.log(`[podcasts] YouTube skipped for episode ${episodeId}: already_uploaded ${existing.public_url}`);
      return { skipped: true, reason: 'already_uploaded', url: existing.public_url };
    }
    if (force && existing?.public_url) {
      console.warn(`[podcasts] YouTube force rebuild for episode ${episodeId}; prior upload was ${existing.public_url}`);
      if (typeof store.deleteAssetByStoragePath === 'function') {
        await store.deleteAssetByStoragePath(key).catch((err) => {
          console.warn(`[podcasts] Could not clear prior YouTube asset row: ${err.message}`);
        });
      }
    }
    console.log(`[podcasts] YouTube job started for episode ${episodeId}${force ? ' (force)' : ''} (approved stills)`);
    const show = await store.getShowById(episode.show_id);
    if (!show) throw new Error(`Show not found for episode ${episodeId}`);
    let rendered;
    try {
      rendered = await renderVideo({ episode, show, force, approvedStillsBoard });
    } catch (err) {
      if (err?.code === 'STILLS_INCOMPLETE') {
        console.error(`[podcasts] YouTube NOT published for episode ${episodeId}: stills_incomplete`);
        return {
          skipped: true,
          reason: 'stills_incomplete',
          failures: err.failures || [],
          error: err.message,
        };
      }
      throw err;
    }
    try {
      // Long renders race recovery/queue. Re-check right before upload so we do not
      // publish a second YouTube video when another worker already finished.
      if (!force) {
        const raced = await findAsset(key);
        if (raced?.public_url) {
          console.log(
            `[podcasts] YouTube skipped for episode ${episodeId}: already_uploaded_after_render ${raced.public_url}`
          );
          return { skipped: true, reason: 'already_uploaded', url: raced.public_url, id: raced.checksum || null };
        }
      }
      console.log(`[podcasts] YouTube video rendered for episode ${episodeId}; uploading`);
      let sources = [];
      if (typeof store.listSources === 'function') {
        sources = await store.listSources(episode.id).catch(() => []);
      }
      const description = buildYoutubeDescription({
        episode,
        show,
        site: cfg.site,
        sources,
      });
      const uploaded = await uploadVideo({
        cfg,
        filePath: rendered.outputPath,
        title: episode.title,
        description,
        tags: ['Florida Buzz', 'Disney World', 'Disney World news', 'Florida travel', 'podcast', 'like and subscribe'],
        privacyStatus: cfg.youtubePrivacyStatus,
        madeForKids: false,
      });
      if (rendered.thumbnailBuffer) {
        try {
          await uploadThumbnail({
            cfg,
            videoId: uploaded.id,
            imageBuffer: rendered.thumbnailBuffer,
            token: uploaded.token,
          });
          console.log(`[podcasts] YouTube custom thumbnail set for episode ${episodeId}`);
        } catch (thumbErr) {
          console.warn(`[podcasts] YouTube thumbnail upload failed for episode ${episodeId}: ${thumbErr.message}`);
        }
      }
      await store.createAsset({ kind: 'youtube', storage_path: key, public_url: uploaded.url, content_type: 'video/youtube', byte_size: null, duration_seconds: episode.duration_seconds || null, checksum: uploaded.id });
      console.log(`[podcasts] YouTube upload complete for episode ${episodeId}: ${uploaded.url}`);
      return uploaded;
    } finally {
      await fs.promises.rm(rendered.workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function updatePublishedDescription(episode) {
    const episodeId = episode?.id || 'unknown';
    if (!youtubeConfigured(cfg)) throw new Error('YouTube OAuth credentials are not configured');
    const key = `youtube/${episode.id}`;
    const existing = await findAsset(key);
    const url = existing?.public_url || getStillsBoardYoutubeUrl(episode);
    const videoId = youtubeIdFromUrl(url) || existing?.checksum;
    if (!videoId) throw new Error('No YouTube video id found for this episode');
    const show = await store.getShowById(episode.show_id);
    if (!show) throw new Error(`Show not found for episode ${episodeId}`);
    let sources = [];
    if (typeof store.listSources === 'function') {
      sources = await store.listSources(episode.id).catch(() => []);
    }
    const description = buildYoutubeDescription({ episode, show, site: cfg.site, sources });
    const result = await updateVideoSnippet({
      cfg,
      videoId,
      title: episode.title,
      description,
      tags: ['Florida Buzz', 'Disney World', 'Disney World news', 'Florida travel', 'podcast', 'like and subscribe'],
    });
    console.log(`[podcasts] YouTube description updated for episode ${episodeId}: https://youtu.be/${videoId}`);
    return { id: videoId, url: `https://youtu.be/${videoId}`, description, result };
  }

  return {
    planTopicVisuals,
    publishEpisode,
    renderVideo,
    prepareAllTopicStills,
    buildVerifiedTopicStill,
    prepareStillsBoard,
    regenerateStillForReview,
    buildScenePlanForEpisode,
    updatePublishedDescription,
  };
}

function youtubeIdFromUrl(url) {
  const text = String(url || '');
  const m =
    text.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/) ||
    text.match(/[?&]v=([a-zA-Z0-9_-]{6,})/) ||
    text.match(/youtube\.com\/embed\/([a-zA-Z0-9_-]{6,})/);
  return m ? m[1] : null;
}

function getStillsBoardYoutubeUrl(episode) {
  const outline = episode?.outline_json && typeof episode.outline_json === 'object' ? episode.outline_json : {};
  return outline.youtube_stills?.youtube_url || null;
}

module.exports = {
  createVideoPipeline,
  fetchBuffer,
  parseJsonObject,
  planTopicVisuals,
  planStillsFromScript,
  resolveVideoTotalSeconds,
  stripHtml,
  topicMotionFilter,
  topicMotionOverlayFilter,
  topicMotionTimedCaptionFilter,
  topicPanChain,
  stationaryFilter,
  broadenVisualPrompt,
};
