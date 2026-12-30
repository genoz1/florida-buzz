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
  isModerationKind,
  shouldReuseExistingStill,
  shouldStopAutomaticStillGeneration,
  stillFailureReason,
} = require('../imageApiErrors');
const { probeMp3DurationSec } = require('./audioPipeline');
const { buildScenePlan } = require('./videoPlan');
const {
  planStillsFromScript,
  reconcileStillsBoardItems,
  stillMatchesPlan,
} = require('./stillsScriptPlan');
const {
  BRIEF_VERSION,
  REVIEW_CHECKS,
  REVIEW_VERSION,
  STILL_REVIEW_INSTRUCTIONS,
  STILL_SIZE,
  STILL_STYLE,
  animalCarvings,
  arrangeShots,
  overlap,
  recheckShot,
  reviewQuestion,
  safeCorrection,
  safeShot,
  sameSubject,
  settingShots,
  shotCharacters,
  shotCost,
  shotPrompt,
  shotsForStill,
  storyCharacters,
  storyTopic,
  writeAlternateShots,
  writeDirectedShots,
  writeStoryBrief,
} = require('./stillBriefs');
const { withArticleText } = require('./stillArticles');
const {
  FIGURE, closestPictures, hintsAtCharacter, isAboutOrdering, isIncidentalMark, isShapeless, isUnknownBuilding, objectsToCharacter,
  repeatLevel, repeatsHeldPhone, repeatsScene, showsOrder, showsUnknownBuilding, wantsCharacter,
} = require('./stillRules');
const { attractionsIn, charactersIn, maskCharacters } = require('./stillSubjects');
const {
  STORY_IMAGE_CHECKS, STORY_IMAGE_INSTRUCTIONS, fitStoryImage, mentionsGarbledText, storyImageKind, storyImageQuestion,
} = require('./storyImages');
const { imageIdentity } = require('../articleImages');
const { alignCaptions } = require('./captionAlignment');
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

const MAX_STILL_ATTEMPTS = 5;

function briefKeyOf(scene) {
  return scene.briefKey || scene.storyKey || `${scene.segmentSlug}:${scene.planLabel || scene.label || ''}`;
}

function storyOf(scene) {
  const story = String(scene.story || scene.passage || scene.caption || '').trim();
  const label = String(scene.planLabel || scene.label || '').trim();
  if (scene.story) return story;
  return [label, story].filter(Boolean).join('. ');
}

function usableBrief(brief, scene, { anyVersion = false } = {}) {
  return Boolean(brief && (anyVersion || brief.version === BRIEF_VERSION) && brief.story_key === briefKeyOf(scene)
    && Array.isArray(brief.shots) && brief.shots.length);
}

/** `anyVersion` keeps older approved titles when only the text is needed, as in rendering. */
function storedBriefs(items = [], { anyVersion = false } = {}) {
  const briefs = new Map();
  briefs.anyVersion = anyVersion;
  for (const item of items || []) {
    const brief = item?.visual_brief;
    if (brief?.story_key && (anyVersion || brief.version === BRIEF_VERSION) && brief.shots?.length) briefs.set(brief.story_key, brief);
  }
  return briefs;
}

async function briefForScene(scene, { aiText, episode, briefs, used = [] }) {
  const key = briefKeyOf(scene);
  const known = briefs?.get(key);
  if (usableBrief(known, scene, { anyVersion: briefs?.anyVersion }) && (known.origin !== 'fallback' || !aiText?.generateText || briefs.fresh?.has(key))) return known;
  const brief = await writeStoryBrief({
    aiText,
    story: storyOf(scene),
    sources: scene.storySources || [],
    storyKey: key,
    episodeTitle: episode?.title || '',
    passages: scene.briefPassages?.length ? scene.briefPassages : [scene.passage || storyOf(scene)],
    used,
  });
  if (briefs) {
    briefs.set(key, brief);
    briefs.fresh = briefs.fresh || new Set();
    briefs.fresh.add(key);
  }
  return brief;
}

/** Menu headlines and descriptions for each story, from the stored or newly written briefs. */
async function planTopicVisuals({ episode, aiText, sources = [], imagesPerTopic = 2, stillPlan = null, briefs = new Map() }) {
  const planned = stillPlan || planStillsFromScript({
    scriptText: episode.script_text || '',
    sources,
    imagesPerTopic,
  });
  const topics = [];
  for (const topic of planned.topics) {
    const stills = planned.stills.filter((still) => still.segmentSlug === topic.slug);
    const written = [];
    for (const still of stills) written.push(await briefForScene(still, { aiText, episode, briefs }));
    const lead = written[0];
    if (lead?.origin === 'fallback' && aiText?.generateText) {
      console.warn(`[podcasts] Continuing YouTube render with script-derived story titles for ${topic.slug}`);
    }
    topics.push({
      ...topic,
      title: lead?.headline || topic.title,
      description: lead?.description || '',
      fromBrief: true,
      prompts: stills.map((still, i) => {
        const shot = shotsForStill(written[i], still.shotIndex ?? still.imageIndex)[0];
        return shot ? shotPrompt(shot) : still.prompt;
      }),
    });
  }
  return topics;
}

function isFatalImageError(diagnostics) {
  const status = Number(diagnostics?.httpStatus || 0);
  const text = `${diagnostics?.code || ''} ${diagnostics?.type || ''} ${diagnostics?.message || ''}`;
  return status === 401 || status === 403 || /insufficient_quota|billing|invalid_api_key|incorrect api key/i.test(text);
}

function isUnsupportedSize(diagnostics) {
  return Number(diagnostics?.httpStatus) === 400 && /\bsize\b/i.test(`${diagnostics?.code || ''} ${diagnostics?.message || ''}`);
}

function triedSubjects(item) {
  return (item?.generation_attempts || []).map((attempt) => attempt.subject).filter(Boolean);
}

function blockedSubjects(item) {
  return (item?.generation_attempts || [])
    .filter((attempt) => isModerationKind(attempt.outcome))
    .map((attempt) => attempt.subject);
}

/** Only the characters named in requests an image service refused. Every other one can still be tried. */
function refusedCharactersOf(item) {
  return (item?.generation_attempts || [])
    .filter((attempt) => isModerationKind(attempt.outcome))
    .flatMap((attempt) => (attempt.characters?.length ? attempt.characters : charactersIn(attempt.subject, { venues: true })));
}

const failedChecks = (checks) => Object.keys(STORY_IMAGE_CHECKS).filter((name) => checks?.[name] === false);

/** Short reason an editor can act on. */
function rejectionReason({ checks = null, correction = '', unavailable = false } = {}) {
  if (unavailable) return 'The picture could not be checked.';
  const reasons = failedChecks(checks).map((name) => STORY_IMAGE_CHECKS[name]);
  return (reasons.length ? reasons.join(' ') : String(correction || 'The picture did not pass the check.')).slice(0, 300);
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
  const validateImage = deps.validateGeneratedImage || null;
  const generateStillImage = deps.generateImage || null;
  const downloadImage = deps.fetchBuffer || fetchBuffer;
  const resolveScenePlan = deps.resolveScenePlan || null;
  const alignAudio = deps.alignCaptions || alignCaptions;
  const retryDelayMs = deps.retryDelayMs ?? (deps.generateValidatedImageResult ? 0 : 4000);
  const wait = (ms) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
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

  /** What the reviewer needs to judge one picture against its own part of the story. */
  function reviewInputs(scene, shot, { headline = '', siblings = [], others = [], characters = [] } = {}) {
    return {
      question: reviewQuestion(shot, {
        headline: headline || scene.label,
        passage: scene.passage || scene.caption || '',
        siblings: siblings.map((sibling) => sibling.subject || ''),
        others: others.map((other) => other.subject || ''),
        direction: shot.direction || '',
        article: (scene.storySources || []).map((source) => source.article || '').join(' '),
        characters,
      }),
      context: { reviewChecks: REVIEW_CHECKS, compareImages: [...siblings, ...others].map((picture) => picture.buffer) },
    };
  }

  /**
   * Apply the rules a reviewer applies unevenly, going by its own description:
   * tiny marks and missing characters are never faults, characters from the story
   * are never extra, and the same scene twice in one story is always a repeat. So are
   * a shapeless product, a little-known ride building, and food ordering with no sign of it.
   */
  function settleReview(review, shot, { siblings = [], used = [], characters = [], headline = '', evidence = '' } = {}) {
    if (!review?.checks) return review;
    const checks = { ...review.checks };
    const named = Object.values(STORY_IMAGE_CHECKS);
    const listed = review.issues.filter((issue) => !named.includes(issue));
    const aboutCharacters = (issue) => wantsCharacter(issue) || objectsToCharacter(issue, characters);
    const about = `${shot.subject}. ${shot.story || ''}. ${headline}`;
    const shapeless = FIGURE.test(about) && isShapeless(review.shows, evidence);
    // The product still has to be there. Only which figure it shows is left open.
    const thing = maskCharacters(shot.subject, charactersIn(shot.subject));
    const present = overlap(thing, review.shows) >= 0.4 || (FIGURE.test(about) && FIGURE.test(review.shows));
    const real = listed.filter((issue) => !isIncidentalMark(issue) && !(present && aboutCharacters(issue)));
    if (present && listed.length && !real.length && listed.some(aboutCharacters)) {
      for (const name of ['matches_story', 'matches_passage', 'shows_subject', 'true_to_article']) checks[name] = true;
    }
    const seen = charactersIn(`${review.shows} ${listed.join(' ')}`);
    if (checks.no_added_character === false && seen.length && seen.every((name) => characters.includes(name))) checks.no_added_character = true;
    const repeats = !shot.direction && (repeatsHeldPhone(review.shows, [...siblings, ...used]) || repeatsScene(review.shows, siblings));
    const found = [
      repeats && ['not_duplicate', 'Show a different object, place or moment from the story.'],
      shapeless && ['finished_object', 'Show one finished carving with a clear shape anyone could name, such as an animal.'],
      !shot.direction && showsUnknownBuilding(review.shows) && ['no_invented_original', 'Show an object or an interior from the story, not the outside of the building.'],
      !shot.direction && review.shows && isAboutOrdering(about) && !showsOrder(review.shows)
        && ['shows_service', 'Add plain paper food bags waiting on the counter, clearly visible.'],
    ].filter((entry) => entry && checks[entry[0]] !== false);
    for (const [name] of found) checks[name] = false;
    const failed = failedChecks(checks);
    const forgiven = real.length < listed.length || failedChecks(review.checks).some((name) => checks[name]);
    if (!forgiven && !found.length) return review;
    const fine = !failed.length && !real.length;
    return {
      ...review,
      acceptable: fine,
      relevanceAcceptable: fine,
      issues: [...failed.map((name) => STORY_IMAGE_CHECKS[name]), ...real],
      correction: fine ? '' : found.map(([, fix]) => fix)[0] || review.correction,
      checks,
    };
  }

  const evidenceOf = (scene, note = '') => [note, storyOf(scene), ...(scene.storySources || []).map((source) => `${source.title || ''} ${source.summary || ''} ${source.article || ''}`)].join(' ');

  async function reviewStillBuffer(buffer, scene, shot, about = {}) {
    const { validateGeneratedImage, assertCompletedReview } = require('../imageValidation');
    const validate = validateImage || validateGeneratedImage;
    const { question, context } = reviewInputs(scene, shot, about);
    try {
      const review = settleReview(assertCompletedReview(
        await validate(buffer, {
          title: scene.label,
          subject: shot.subject,
          location: shot.location,
          slug: scene.visualKey,
          reviewInstructions: STILL_REVIEW_INSTRUCTIONS,
          reviewQuestion: question,
          ...context,
        })
      ), shot, about);
      const ok = review?.acceptable === true && Array.isArray(review.issues) && review.issues.length === 0;
      return {
        ok,
        checks: review.checks || null,
        shows: String(review.shows || '').slice(0, 300),
        correction: String(review?.correction || review?.issues?.join('; ') || '').slice(0, 500),
      };
    } catch (err) {
      return { ok: false, unavailable: true, correction: `review_unavailable: ${err.message}` };
    }
  }

  /**
   * Judge a story's own image with the checks every picture gets, plus a few of its own.
   * `scenes` are the cards it could go on. Returns the one whose passage it fits best.
   */
  async function reviewStoryImage(buffer, scenes, { kind = 'ai', siblings = [], used = [], others = [] } = {}) {
    const { validateGeneratedImage, assertCompletedReview } = require('../imageValidation');
    const validate = validateImage || validateGeneratedImage;
    const [scene] = scenes;
    const sources = scene.storySources || [];
    const topic = storyTopic({ story: storyOf(scene), sources, headline: scene.label });
    const shot = { ...recheckShot({ shots: [], topic, headline: scene.label }, 0), location: 'a place the passages or the article name' };
    const characters = storyCharacters(storyOf(scene), sources);
    const passages = scenes.map((entry) => entry.passage || entry.caption || '');
    const ask = async () => assertCompletedReview(await validate(buffer, {
      title: scene.label,
      subject: shot.subject,
      slug: scene.visualKey,
      reviewInstructions: STORY_IMAGE_INSTRUCTIONS,
      reviewQuestion: storyImageQuestion(shot, {
        kind,
        passages,
        headline: scene.label,
        siblings: siblings.map((picture) => picture.subject || ''),
        others: others.map((picture) => picture.subject || ''),
        article: sources.map((source) => source.article || '').join(' '),
        characters,
      }),
      reviewChecks: STORY_IMAGE_CHECKS,
      passageCount: passages.length,
      compareImages: [...siblings, ...others].map((picture) => picture.buffer),
    }));
    let raw;
    try {
      raw = await ask().catch(async () => { await wait(retryDelayMs); return ask(); });
    } catch (err) {
      return { ok: false, unavailable: true, correction: `review_unavailable: ${err.message}` };
    }
    const checks = { ...raw.checks };
    if (raw.bestPassage === 0) checks.matches_passage = false;
    if (mentionsGarbledText(`${raw.shows}. ${raw.issues.join('. ')}`)) checks.clean_lettering = false;
    const rides = attractionsIn(raw.shows);
    if (siblings.some((picture) => attractionsIn(`${picture.shows || ''}. ${picture.subject || ''}`).some((ride) => rides.includes(ride)))) checks.not_duplicate = false;
    const review = settleReview({ ...raw, checks }, shot, { siblings, used, characters, headline: scene.label, evidence: evidenceOf(scene) });
    const fit = (entry) => overlap(raw.shows, entry.passage || entry.caption || '');
    const best = scenes[raw.bestPassage - 1] || [...scenes].sort((a, b) => fit(b) - fit(a))[0];
    return {
      ok: review.acceptable === true && !review.issues.length && !failedChecks(checks).length,
      scene: best,
      checks: review.checks,
      shows: String(review.shows || '').slice(0, 300),
      correction: String(review.correction || review.issues.join('; ') || '').slice(0, 500),
    };
  }

  /**
   * Put each story's own image on one of the cards about to be made, the one it fits best.
   * It is offered once per board. After it was shown or turned down, a redo makes a new picture.
   * `ids` are the cards being made. Everything else on the board is kept and compared with.
   * Returns finished cards, and why an image was turned down for the cards that still need one.
   */
  async function placeStoryImages(episode, topicScenes, items, ids, { briefs = storedBriefs(items) } = {}) {
    const placed = new Map();
    const turnedDown = new Map();
    const making = new Set(ids);
    const idOf = (scene) => stillKey(scene.segmentSlug, scene.imageIndex);
    const stories = new Map();
    for (const scene of topicScenes) {
      if (!making.has(idOf(scene)) || !storyImageKind(scene.storyImageUrl, { photos: cfg.youtubeStoryPhotos })) continue;
      const story = `${briefKeyOf(scene)}|${imageIdentity(scene.storyImageUrl)}`;
      stories.set(story, [...(stories.get(story) || []), scene]);
    }
    const shown = new Set(items.filter((item) => item.story_image?.used).map((item) => imageIdentity(item.story_image.url)));
    for (const scenes of stories.values()) {
      const [scene] = scenes;
      const url = scene.storyImageUrl;
      const identity = imageIdentity(url);
      const before = items.filter((item) => scenes.some((entry) => idOf(entry) === item.id));
      if (shown.has(identity) || before.some((item) => item.story_image && imageIdentity(item.story_image.url) === identity)) continue;
      const about = { url, article_url: scene.sourceUrl || '', title: scene.sourceTitle || '' };
      const refuse = (reason) => {
        console.warn(`[podcasts] Story image not used for ${scene.label}: ${reason}`);
        for (const entry of scenes) turnedDown.set(idOf(entry), { ...about, used: false, reason });
      };
      try {
        const kind = storyImageKind(url, { photos: cfg.youtubeStoryPhotos });
        const fitted = await fitStoryImage(await downloadImage(url));
        if (!fitted.ok) { refuse(fitted.reason); continue; }
        const decoded = await inspectStillBuffer(fitted.buffer);
        if (!decoded.ok) { refuse('The story image is blank or could not be read.'); continue; }
        const kept = await describeKept(items.filter((item) => !making.has(item.id)), scene);
        const pictures = episodePictures(scene, [...kept, ...placed.values()]);
        const siblings = await loadSiblings(pictures.siblings);
        const others = await loadClosest({ subject: scene.label }, pictures.used);
        const reviewed = await reviewStoryImage(fitted.buffer, scenes, { kind, siblings, used: pictures.used, others });
        // No verdict is not a refusal, so the image can still be offered next time.
        if (reviewed.unavailable) { console.warn(`[podcasts] Story image for ${scene.label} could not be checked: ${reviewed.correction}`); continue; }
        if (!reviewed.ok) { refuse(rejectionReason(reviewed)); continue; }
        const target = reviewed.scene;
        const previous = items.find((item) => item.id === idOf(target)) || {};
        const mark = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 10);
        const storagePath = `youtube-visuals/v6/episodes/${safeSlug(episode.id)}/${safeSlug(target.segmentSlug)}-${Number(target.imageIndex) || 0}-story-${mark}.png`;
        const publicUrl = await saveVisual(fitted.buffer, storagePath);
        if (!publicUrl) throw new Error('The story image could not be saved');
        const picture = { subject: reviewed.shows.split(/(?<=[.!?])\s/)[0].slice(0, 200) || scene.label, shows: reviewed.shows, sameStory: true };
        const brief = await briefForScene(target, { aiText, episode, briefs, used: [picture, ...sameStoryPictures(pictures.siblings), ...pictures.used] });
        shown.add(identity);
        placed.set(idOf(target), stillItemFromScene(target, {
          brief,
          shot: { subject: picture.subject, location: '', lighting: '' },
          prompt: 'The image already on this story. Nothing was generated.',
          attempts: previous.visual_brief?.story_key === brief.story_key ? previous.generation_attempts : [],
          status: 'ready',
          public_url: publicUrl,
          storagePath,
          source: 'story_image',
          story_image: { ...about, used: true },
          review_version: REVIEW_VERSION,
          review_shows: reviewed.shows,
        }));
      } catch (err) {
        // The story image is a saving, never a reason for a card to fail.
        console.warn(`[podcasts] Story image unavailable for ${scene.label}: ${err.message}`);
      }
    }
    return { placed, turnedDown };
  }

  /** Story images for cards chosen to be redone. See placeStoryImages. */
  async function placeStoryImagesForReview(episode, ids) {
    const { plan } = await resolvePlanForEpisode(episode);
    const topicScenes = plan.scenes.filter((scene) => scene.kind === 'topic');
    return placeStoryImages(episode, topicScenes, episode.outline_json?.youtube_stills?.items || [], ids);
  }

  /**
   * The other pictures already used for this story, with their bytes for comparison.
   * A picture that is gone cannot be repeated. One that cannot be read right now stops
   * the work before any image is paid for, because repeats could not be caught.
   */
  async function loadSiblings(items) {
    const loaded = [];
    for (const item of items) {
      if (!['ready', 'approved'].includes(item?.status) || !(item.buffer || item.public_url)) continue;
      const picture = describePicture(item);
      if (item.buffer) { loaded.push({ ...picture, buffer: item.buffer }); continue; }
      for (let attempt = 1; ; attempt += 1) {
        try {
          loaded.push({ ...picture, buffer: await downloadImage(item.public_url) });
          break;
        } catch (err) {
          if (/\((404|410)\)/.test(err.message)) break;
          if (attempt >= 3) throw new Error(`Could not open the other picture for this story to compare (${err.message})`);
          await wait(retryDelayMs * attempt);
        }
      }
    }
    return loaded;
  }

  const described = new Map();
  /**
   * What kept pictures really show. A card from an older version names a subject its
   * picture may not have, so the picture itself is described once. The card is not changed.
   */
  async function describeKept(items, scene) {
    const out = [];
    for (const item of items) {
      const matters = item?.segment_slug === scene.segmentSlug || item?.status === 'approved';
      if (!matters || item.review_shows || !['ready', 'approved'].includes(item?.status) || !item.public_url) { out.push(item); continue; }
      if (!described.has(item.public_url)) {
        try {
          const validate = validateImage || require('../imageValidation').validateGeneratedImage;
          const seen = await validate(item.buffer || await downloadImage(item.public_url), {
            title: item.label || '',
            reviewInstructions: STILL_REVIEW_INSTRUCTIONS,
            reviewQuestion: 'This picture is already used in the video and is not being judged. Fill in "shows" with what it really shows, main object first. Leave comparison empty, answer true to every check, and list no issues.',
            reviewChecks: REVIEW_CHECKS,
          });
          described.set(item.public_url, String(seen?.shows || '').slice(0, 300));
        } catch (err) {
          console.warn(`[podcasts] Could not describe the kept picture ${item.id}, using its subject: ${err.message}`);
        }
      }
      const shows = described.get(item.public_url) || '';
      out.push(shows ? { ...item, review_shows: shows, seen_subject: shows.split(/(?<=[.!?])\s/)[0].slice(0, 200) } : item);
    }
    return out;
  }

  /** The closest pictures from other stories. One that cannot be opened is left out. */
  async function loadClosest(shot, pictures) {
    const loaded = [];
    for (const picture of closestPictures(shot, pictures)) {
      try {
        picture.buffer = picture.buffer || await downloadImage(picture.public_url);
        loaded.push(picture);
      } catch (err) {
        console.warn(`[podcasts] Could not open a picture from another story to compare: ${err.message}`);
      }
    }
    return loaded;
  }

  async function finalizeGeneratedStill(buffer, source, shot) {
    const decoded = await inspectStillBuffer(buffer);
    if (!decoded.ok) {
      return {
        rejected: true,
        correction: decoded.reason,
        errorKind: IMAGE_ERROR_KINDS.IMAGE_RELEVANCE,
      };
    }
    const photo = shot?.lighting === 'daylight' ? await applyStillColorFix(buffer) : buffer;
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

  /** Generate and review one shot exactly once. */
  async function tryGenerateShot(scene, shot, { correction = '', size = STILL_SIZE, about = {} } = {}) {
    let captured = null;
    let seen = null;
    const { question, context } = reviewInputs(scene, shot, about);
    const validate = validateImage || require('../imageValidation').validateGeneratedImage;
    const generateImage = generateStillImage || require('../openai').generateImage;
    const prompt = shotPrompt(shot, { correction });
    let result;
    try {
      result = await generateValidated(
        prompt,
        { title: scene.label, slug: scene.visualKey, subject: shot.subject, location: shot.location, ...context },
        {
          styleRequirements: STILL_STYLE,
          reviewInstructions: STILL_REVIEW_INSTRUCTIONS,
          reviewQuestion: question,
          maxAttempts: 1,
          generate: (text) => generateImage(text, { quality: 'high', size }),
          validate: async (buffer, input) => {
            seen = settleReview(await validate(buffer, input), shot, about);
            return seen;
          },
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
    const requestId = captured?.openaiRequestId || result.diagnostics?.requestId || null;
    if (result.status === 'review_failed' && captured) {
      // The image exists; only the review call failed. Review the same bytes again.
      await wait(retryDelayMs);
      const again = await reviewStillBuffer(captured, scene, shot, about);
      if (!again.unavailable) seen = again;
      if (again.ok) result = { ...result, status: 'accepted' };
      else if (!again.unavailable) result = { ...result, status: 'rejected', correction: again.correction };
    }
    if (result.status === 'accepted' && captured) {
      const finished = await finalizeGeneratedStill(captured, 'ai_specific_subject', shot);
      return { ...finished, prompt, requestId, shows: seen?.shows || '' };
    }
    const classified = result.diagnostics || classifyImageApiFailure({
      message: result.error || result.correction || result.status,
      kind: result.status === 'rejected' ? IMAGE_ERROR_KINDS.IMAGE_RELEVANCE : undefined,
    });
    if (result.status === 'rejected' && !result.diagnostics) {
      classified.kind = IMAGE_ERROR_KINDS.IMAGE_RELEVANCE;
    }
    if (result.status === 'review_failed') {
      classified.kind = IMAGE_ERROR_KINDS.TEMPORARY_API;
    }
    return {
      rejected: true,
      correction: result.correction || result.error || result.status,
      errorKind: classified.kind,
      diagnostics: classified,
      prompt,
      requestId,
      checks: seen?.checks || null,
      shows: seen?.shows || '',
      image: captured,
      unavailable: result.status === 'review_failed',
    };
  }

  /** Save the nearest miss for an editor to look at. It never counts as ready. */
  async function saveCandidate(candidate, storagePath) {
    if (!candidate) return null;
    const finished = await finalizeGeneratedStill(candidate.image, 'needs_check', candidate.shot);
    if (finished.rejected) return null;
    const candidatePath = storagePath.replace(/\.png$/, `-check-${Date.now().toString(36)}.png`);
    return {
      storagePath: candidatePath,
      public_url: await saveVisual(finished.buffer, candidatePath),
      shot: candidate.shot,
      prompt: candidate.prompt,
      reason: rejectionReason(candidate),
      shows: candidate.shows,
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

  async function acceptGeneratedStill(scene, storagePath, generated) {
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
      reference: null,
      reviewWarning: null,
    };
  }

  /**
   * Build one original story still from its visual brief.
   * A rejected shot gets one corrected retry, unless the subject itself was wrong.
   * A blocked or twice-rejected shot is dropped and the next distinct subject from
   * the same story is tried. The last attempt is a simple view of a plain object.
   * What an editor typed is always tried first, once, even after an earlier block.
   * `directionNote` says when the picture is not what was typed, and why.
   * `siblings` are the loaded pictures of this story, `used` those of the other stories.
   */
  async function buildVerifiedTopicStill(scene, {
    episode,
    force = false,
    forReview = false,
    direction = '',
    storagePath: storagePathOverride = null,
    brief: givenBrief = null,
    skip = [],
    blocked: blockedBefore = [],
    refusedCharacters = [],
    siblings = [],
    used = [],
  } = {}) {
    const storagePath =
      storagePathOverride
      || `youtube-visuals/v6/episodes/${safeSlug(episode.id)}/${safeSlug(scene.segmentSlug)}-${Number(scene.imageIndex) || 0}.png`;
    const brief = givenBrief || await briefForScene(scene, { aiText, episode, briefs: new Map() });
    const story = storyOf(scene);
    const sources = scene.storySources || [];
    const note = String(direction || '').trim();
    const index = Number(scene.shotIndex ?? scene.imageIndex) || 0;
    const passage = scene.passage || scene.caption || '';
    const characters = [...new Set([...storyCharacters(story, sources), ...charactersIn(note)])];
    const about = { headline: brief.headline || scene.label, siblings, used, characters, evidence: evidenceOf(scene, note) };
    const taken = [...siblings.map((picture) => ({ ...picture, sameStory: true })), ...used];
    const blocked = [...blockedBefore];
    const attempts = [];
    const refusedNames = new Set(refusedCharacters);
    let refusedHere = false;
    // Image services refuse most characters, so a card asks for one at most once.
    let characterTried = false;
    // After a refusal on this card, its last two attempts show no character, so the card still finishes.
    const withoutCharacters = () => refusedHere && attempts.length >= MAX_STILL_ATTEMPTS - 2;
    /** The same request again, or a refused character under its own name or in other words. */
    const isBlocked = (shot) => {
      if (blocked.some((subject) => sameSubject(subject, shot.subject, brief.topic))) return true;
      if (characterTried && shotCharacters(shot).length) return true;
      if (!refusedNames.size) return false;
      const names = shotCharacters(shot, { places: true });
      if (names.length) return withoutCharacters() || names.some((name) => refusedNames.has(name));
      return hintsAtCharacter(`${shot.subject} ${shot.prompt} ${shot.facts || ''}`);
    };

    let queue = shotsForStill(brief, index, { skip, used: taken, blocked }).filter((shot) => !isBlocked(shot));
    let typed = null;
    let directionFailed = '';
    if (note) {
      const directed = await writeDirectedShots({ aiText, direction: note, brief, story, sources, passage });
      typed = directed[0] || null;
      queue = [...directed, ...queue.filter((shot) => !directed.some((d) => d.subject === shot.subject))];
    }
    /** What the card says when the picture is not, or not fully, what the editor typed. */
    const directionNote = (shown) => {
      if (!note) return '';
      const quoted = `“${note.length > 140 ? `${note.slice(0, 140).trim()}…` : note}”`;
      if (!typed) return `Your direction ${quoted} was not used, because real people and characters from outside Disney are never shown.`;
      if (!shown?.direction && directionFailed) return `${directionFailed.replace('%', () => quoted)} This picture shows something else from the story.`;
      return typed.leftOut
        ? `Real people are never shown, so the picture follows the rest of your direction ${quoted}.` : '';
    };

    if (!force && queue[0]) {
      const existing = await findAsset(storagePath);
      if (existing?.public_url) {
        try {
          const cached = await downloadImage(existing.public_url);
          const decoded = await inspectStillBuffer(cached);
          if (decoded.ok) {
            const reviewed = forReview
              ? await reviewStillBuffer(cached, scene, queue[0], { ...about, others: await loadClosest(queue[0], used) })
              : { ok: true };
            if (reviewed.ok) {
              console.log(`[podcasts] Reusing verified YouTube still ${storagePath}`);
              return { ok: true, buffer: cached, storagePath, source: 'cached', brief, shot: queue[0], prompt: shotPrompt(queue[0]), attempts: [], shows: reviewed.shows || '' };
            }
            console.warn(`[podcasts] Cached still failed subject review for ${storagePath}: ${reviewed.correction}`);
          } else {
            console.warn(`[podcasts] Cached still failed decode for ${storagePath}: ${decoded.reason}`);
          }
        } catch (err) {
          console.warn(`[podcasts] Cached still unavailable for ${storagePath}: ${err.message}`);
        }
      }
    }

    console.log(
      `[podcasts] Building original YouTube still ${storagePath} for ${scene.label}`
      + (note ? ` (admin direction: ${note.slice(0, 120)})` : '')
    );
    const tried = [];
    let askedForMore = false;
    let carvingsAdded = false;
    let size = STILL_SIZE;
    let last = null;
    let shot = null;
    let correction = '';
    let repeats = 0;
    let nearest = null;
    let refused = 0;
    const misread = new Set();
    const usedShots = [];
    const isRepeat = (s) => repeatLevel(s, taken) === 2;
    /** The other card of this story already shows this, so the picture would always be turned down. */
    const repeatsSibling = (s) => !s.direction && repeatLevel(s, siblings.map((picture) => ({ ...picture, sameStory: true }))) === 2;
    const misses = (check) => attempts.filter((a) => a.failed_checks?.includes(check)).length;
    /** Unnamed figures came out shapeless twice, or once with a single attempt left, or an unknown building was invented. */
    const comesOutWrong = (s) => (FIGURE.test(s.subject) && !shotCharacters(s).length
        && misses('finished_object') >= (attempts.length === MAX_STILL_ATTEMPTS - 1 ? 1 : 2))
      || (isUnknownBuilding(s.subject) && misses('no_invented_original') > 0);
    // Only wrong or refused pictures so far, so a simple view of a plain object can still save the card.
    const lastChance = () => {
      if (attempts.length !== MAX_STILL_ATTEMPTS - 1 || (note && !directionFailed)
        || !attempts.every((a) => a.outcome === IMAGE_ERROR_KINDS.IMAGE_RELEVANCE || isModerationKind(a.outcome))) return null;
      const plain = [...usedShots.filter((s) => !misread.has(s.subject)), ...queue]
        .find((s) => !s.direction && !isBlocked(s) && !isRepeat(s) && !comesOutWrong(s));
      return plain ? safeShot(plain) : null;
    };
    const askForMore = async () => {
      askedForMore = true;
      const more = await writeAlternateShots({
        aiText, brief, story, sources, passage, blocked, used: taken,
        refusedNames: [...refusedNames], withoutCharacters: characterTried || withoutCharacters(),
        at: planned ? index : null, tried: [...tried, ...blockedBefore, ...skip],
      });
      queue.push(...more.filter((candidate) => !isBlocked(candidate) && !comesOutWrong(candidate) && !queue.some((q) => q.subject === candidate.subject)));
      queue = arrange(queue);
    };
    const planned = queue.some((s) => Number.isInteger(s.passage));
    const arrange = (shots) => arrangeShots(shots, { index: planned ? index : null, used: taken, blocked });
    /** The best shot left is a repeat, a screen, refused in part, or belongs to another part of the story. */
    const needsBetter = () => !queue.length || (!queue[0].direction && (shotCost(queue[0], { used: taken, blocked }) >= 1
      || (planned && Number.isInteger(queue[0].passage) && queue[0].passage !== index)));

    while (attempts.length < MAX_STILL_ATTEMPTS) {
      const plain = lastChance();
      if (plain) { shot = plain; correction = ''; repeats = 1; }
      if (!shot) {
        queue = queue.filter((candidate) => (candidate === typed && !attempts.length) || (!isBlocked(candidate) && !comesOutWrong(candidate)));
        if (!carvingsAdded && (characterTried || !queue.length)) {
          carvingsAdded = true;
          const carvings = animalCarvings({ brief, sources }).filter((candidate) => !isBlocked(candidate) && !comesOutWrong(candidate) && !isRepeat(candidate));
          queue = [...carvings, ...queue];
        }
        // Ask for new subjects when only repeats, screens or refused ones are left.
        if (!askedForMore && (needsBetter() || refused >= 2)) {
          await askForMore();
          if (!queue.length && !attempts.length) {
            queue.push(...shotsForStill(brief, index + 1).filter((candidate) => !isBlocked(candidate)));
          }
        }
        if (askedForMore) queue = queue.filter((candidate) => !repeatsSibling(candidate));
        // Refusals and rejections may use up every subject a story has. Where it happens can always be photographed.
        if (!queue.length) queue.push(...settingShots({ brief, story, sources }).filter((s) => !isBlocked(s) && !tried.includes(s.subject) && !isRepeat(s)));
        shot = queue.shift() || null;
        if (!shot) break;
        tried.push(shot.subject);
        usedShots.push(shot);
        correction = '';
        repeats = 0;
      }
      const result = await tryGenerateShot(scene, shot, { correction, size, about: { ...about, others: await loadClosest(shot, used) } });
      attempts.push({
        subject: shot.subject,
        location: shot.location,
        lighting: shot.lighting,
        outcome: result.rejected ? result.errorKind || IMAGE_ERROR_KINDS.GENERATION_FAILED : 'accepted',
        detail: result.rejected ? String(result.correction || '').slice(0, 300) : '',
        ...(failedChecks(result.checks).length ? { failed_checks: failedChecks(result.checks) } : {}),
        ...(result.shows ? { shows: result.shows } : {}),
        ...(shotCharacters(shot, { places: true }).length ? { characters: shotCharacters(shot, { places: true }) } : {}),
        request_id: result.requestId || null,
        at: new Date().toISOString(),
      });
      if (shotCharacters(shot).length) characterTried = true;
      if (!result.rejected) {
        const accepted = await acceptGeneratedStill(scene, storagePath, result);
        if (accepted?.ok) {
          console.log(`[podcasts] Original story still generated for ${scene.label}: ${shot.subject}`);
          return { ...accepted, brief, shot, prompt: result.prompt, attempts, shows: result.shows, directionNote: directionNote(shot) };
        }
        return { ...(accepted || failedStillResult(scene, storagePath, result, 'image_unavailable')), brief, shot, prompt: result.prompt, attempts, directionNote: directionNote(shot) };
      }
      last = { ...result, shot };
      if (shot.direction && !directionFailed.startsWith('OpenAI blocked')) {
        directionFailed = isModerationKind(result.errorKind) ? 'OpenAI blocked your direction %. It was tried once and not reworded.'
          : result.checks ? `The picture made for your direction % did not pass the check: ${rejectionReason(result)}`
            : 'No picture could be made for your direction %.';
      }
      if (result.image && (result.unavailable || result.errorKind === IMAGE_ERROR_KINDS.IMAGE_RELEVANCE)) {
        const missed = result.checks ? failedChecks(result.checks).length : Object.keys(REVIEW_CHECKS).length;
        if (!nearest || missed <= nearest.missed) nearest = { ...result, shot, missed };
      }
      const kind = result.errorKind;
      if (isFatalImageError(result.diagnostics)) break;
      if (size === STILL_SIZE && isUnsupportedSize(result.diagnostics)) {
        size = '1536x1024';
        continue;
      }
      if (shouldStopAutomaticStillGeneration(result.diagnostics || kind)) {
        // Never resend a blocked subject. Move to a different subject from the story.
        console.warn(`[podcasts] Still subject blocked for ${scene.label}: ${shot.subject} (${kind})`);
        const dropped = shot.subject;
        blocked.push(dropped);
        refused += 1;
        const names = shotCharacters(shot, { places: true });
        if (names.length) {
          refusedHere = true;
          names.forEach((name) => refusedNames.add(name));
        }
        // Another view of a refused direction would be the same request in other words.
        queue = arrange(queue.filter((candidate) => !isBlocked(candidate) && !(shot.direction && candidate.direction)));
        shot = null;
        continue;
      }
      if (kind === IMAGE_ERROR_KINDS.IMAGE_RELEVANCE) {
        const fix = safeCorrection(result.correction, brief.avoid, shotCharacters(shot));
        const missed = failedChecks(result.checks);
        // The subject cannot be fixed by drawing it again when it tells the wrong story or repeats a picture.
        if (missed.some((name) => ['matches_story', 'matches_passage', 'not_duplicate'].includes(name))
          || comesOutWrong(shot) || shotCharacters(shot).length) {
          misread.add(shot.subject);
          shot = null;
          continue;
        }
        if (repeats === 0 && missed.includes('right_place') && safeShot(shot)) {
          repeats += 1;
          shot = { ...safeShot(shot), ...(shot.direction ? { direction: shot.direction } : {}) };
          correction = fix;
          continue;
        }
        if (repeats === 0 && fix) {
          repeats += 1;
          correction = fix;
          continue;
        }
        shot = null;
        continue;
      }
      if (kind === IMAGE_ERROR_KINDS.TEMPORARY_API && repeats < 2) {
        repeats += 1;
        await wait(retryDelayMs * repeats);
        continue;
      }
      shot = null;
    }

    const failure = last || { correction: 'no_matching_subject_image', errorKind: IMAGE_ERROR_KINDS.IMAGE_RELEVANCE };
    console.error(
      `[podcasts] STILL BLOCKED for ${scene.label}: ${failure.errorKind || failure.correction || 'generation_failed'}`
      + (failure.diagnostics?.requestId ? ` request_id=${failure.diagnostics.requestId}` : '')
    );
    return {
      ...failedStillResult(scene, storagePath, failure, failure.correction || 'no_matching_subject_image'),
      brief,
      shot: failure.shot || null,
      prompt: failure.prompt || '',
      attempts,
      nearest,
      reviewReason: nearest ? rejectionReason(nearest) : '',
      directionNote: directionNote(nearest?.shot),
    };
  }

  async function prepareAllTopicStills(plan, { episode, force = false } = {}) {
    const topicScenes = plan.scenes.filter((scene) => scene.kind === 'topic');
    const prepared = new Map();
    const failures = [];
    const briefs = new Map();
    for (const scene of topicScenes) {
      const key = `${scene.segmentSlug}:${Number(scene.imageIndex) || 0}`;
      const brief = await briefForScene(scene, { aiText, episode, briefs });
      const result = await buildVerifiedTopicStill(scene, { episode, force, brief });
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
    const brief = result.brief || result.visual_brief || null;
    const shot = result.shot || result.visual_shot || null;
    return {
      id,
      segment_slug: scene.segmentSlug,
      image_index: Number(scene.imageIndex) || 0,
      label: brief?.headline || result.label || scene.label,
      subject: shot?.subject || result.subject || scene.subject || scene.label,
      plan_label: scene.planLabel || scene.label,
      story_key: scene.storyKey || '',
      visual_brief: brief,
      visual_shot: shot,
      generation_attempts: result.attempts || result.generation_attempts || [],
      category: scene.category || '',
      prompt: result.prompt || scene.prompt || '',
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
      review_version: Number(result.review_version) || 0,
      review_note: result.review_note || '',
      review_shows: result.review_shows || '',
      story_image: result.story_image || null,
    };
  }

  const describePicture = (item) => ({
    subject: item.seen_subject || item.visual_shot?.subject || item.subject || item.label || '',
    shows: item.review_shows || '',
  });

  /**
   * Pictures already in the episode, built in this run or kept from before: the
   * cards of this story, and what usable cards of the other stories show.
   */
  function episodePictures(scene, built, planned = []) {
    const id = stillKey(scene.segmentSlug, scene.imageIndex);
    const done = new Set(built.map((item) => item.id));
    const all = [...built, ...planned.filter((item) => !done.has(item.id))].filter((item) => item.id !== id);
    return {
      siblings: all.filter((item) => item.segment_slug === scene.segmentSlug),
      used: all.filter((item) => item.segment_slug !== scene.segmentSlug && ['ready', 'approved'].includes(item.status) && item.public_url)
        .map((item) => ({ id: item.id, ...describePicture(item), public_url: item.public_url })),
    };
  }

  const sameStoryPictures = (items) => items.filter((item) => ['ready', 'approved'].includes(item.status) && item.public_url)
    .map((item) => ({ ...describePicture(item), sameStory: true }));

  async function listEpisodeSources(episode) {
    const sources = typeof store.listSources === 'function'
      ? await store.listSources(episode.id).catch(() => [])
      : [];
    return withArticleText(supabase, sources);
  }

  function bumperSecondsFor(episode) {
    const measured = episode?.outline_json?.audio_intro_seconds;
    return typeof measured === 'number' && measured >= 0 ? measured : cfg.youtubeIntroSeconds;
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
    const audioBuffer = await fetchBuffer(episode.audio_url);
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
    const sources = await listEpisodeSources(episode);
    const stillPlan = planStillsFromScript({
      scriptText: episode.script_text,
      sources,
      imagesPerTopic: cfg.youtubeImagesPerTopic,
    });
    const plan = buildScenePlan({
      scriptText: episode.script_text,
      totalSeconds,
      bumperSeconds: bumperSecondsFor(episode),
      imagesPerTopic: cfg.youtubeImagesPerTopic,
      episodeId: episode.id,
      stillPlan,
      sources,
    });
    return { plan, show, totalSeconds, stillPlan };
  }

  /**
   * Generate (or reuse) every story still for admin review. Does not assemble video.
   */
  async function prepareStillsBoard(episode, { force = false, existingBoard = null, onProgress = null } = {}) {
    const { plan } = await resolvePlanForEpisode(episode);
    const topicScenes = plan.scenes.filter((scene) => scene.kind === 'topic');
    const reconciled = reconcileStillsBoardItems(existingBoard?.items || [], topicScenes);
    const prior = new Map(reconciled.items.map((item) => [item.id, item]));
    const briefs = storedBriefs(reconciled.items);
    const items = [];
    let failedCount = 0;
    const progress = async () => {
      // Persist partial progress so the dashboard fills in while later stories generate.
      if (typeof onProgress === 'function') {
        await onProgress({ items: [...items], failedCount, topicCount: topicScenes.length });
      }
    };
    const keeps = (previous, scene) => {
      // Failures from the earlier prompt design get one pass through the brief path.
      const legacyFailure = previous?.status === 'failed' && !previous.visual_brief;
      return !legacyFailure && shouldReuseExistingStill(previous, { force }) && stillMatchesPlan(previous, scene);
    };
    const staying = topicScenes.map((scene) => prior.get(stillKey(scene.segmentSlug, scene.imageIndex)))
      .filter((item, i) => item?.public_url && keeps(item, topicScenes[i]));
    const making = topicScenes.map((scene) => [stillKey(scene.segmentSlug, scene.imageIndex), scene])
      .filter(([id, scene]) => !keeps(prior.get(id), scene) && !prior.get(id)?.rejection_note).map(([id]) => id);
    const { placed, turnedDown } = await placeStoryImages(episode, topicScenes, [...prior.values()], making, { briefs });
    staying.push(...placed.values());
    for (const [id, record] of turnedDown) prior.set(id, { ...prior.get(id), story_image: record });
    const buffers = new Map();
    for (const scene of topicScenes) {
      const id = stillKey(scene.segmentSlug, scene.imageIndex);
      const previous = prior.get(id);
      if (placed.has(id)) {
        items.push(placed.get(id));
        await progress();
        continue;
      }
      if (keeps(previous, scene)) {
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
      let item;
      try {
        const { siblings: others, used } = episodePictures(scene, await describeKept(items, scene), await describeKept(staying, scene));
        const brief = await briefForScene(scene, { aiText, episode, briefs, used: [...sameStoryPictures(others), ...used] });
        const skip = [
          ...others.map((other) => other.visual_shot?.subject).filter(Boolean),
          ...(previous?.visual_brief ? triedSubjects(previous) : []),
        ];
        const blocked = [...others, previous].filter(Boolean).flatMap(blockedSubjects);
        const result = await buildVerifiedTopicStill(scene, {
          episode,
          force: force || Boolean(previous?.rejection_note) || isFallbackStillSource(previous?.source)
            || ['failed', 'rejected'].includes(previous?.status),
          forReview: true,
          brief,
          skip,
          blocked,
          refusedCharacters: [...others, previous].filter(Boolean).flatMap(refusedCharactersOf),
          siblings: await loadSiblings(others.map((other) => ({ ...other, buffer: buffers.get(other.id) }))),
          used: used.map((picture) => ({ ...picture, buffer: buffers.get(picture.id) })),
        });
        if (result.ok) buffers.set(id, result.buffer);
        item = await boardItemFromResult(scene, result, previous);
      } catch (err) {
        // One story must not stop the others or cost this card its picture.
        console.error(`[podcasts] Still ${id} could not be built: ${err.message}`);
        item = await boardItemFromResult(scene, { ok: false, reason: err.message, brief: previous?.visual_brief || null, shot: previous?.visual_shot || null }, previous);
      }
      if (item.status === 'failed' || item.status === 'rejected') failedCount += 1;
      items.push(item);
      await progress();
    }
    return { items, failedCount, topicCount: topicScenes.length };
  }

  async function boardItemFromResult(scene, result, previous = null, note = null) {
    const decoded = result.ok ? await inspectStillBuffer(result.buffer) : { ok: false, reason: result.reason };
    const history = previous?.visual_brief?.story_key === result.brief?.story_key ? previous?.generation_attempts || [] : [];
    const visual = {
      brief: result.brief,
      shot: result.shot,
      prompt: result.prompt,
      attempts: [...history, ...(result.attempts || [])].slice(-12),
      story_image: previous?.story_image || null,
    };
    const rejectionNote = note ?? (previous?.rejection_note || '');
    if (!result.ok || !decoded.ok) {
      const diagnostics = diagnosticFieldsFrom(result.diagnostics || classifyImageApiFailure({
        message: result.correction || decoded.reason || result.reason,
        kind: result.errorKind,
      }), previous || {});
      const shown = previous?.public_url ? null : await saveCandidate(result.nearest, result.storagePath || '').catch((err) => {
        console.warn(`[podcasts] Could not save the rejected picture for review: ${err.message}`);
        return null;
      });
      if (previous?.public_url || shown) {
        // Never swap a picture for an empty card. It stays visible but cannot count as ready.
        // A redo that finds nothing better leaves a good card exactly as good as it was.
        const stillGood = !shown && stillMatchesPlan(previous, scene)
          && (previous.status === 'approved' || (previous.status === 'ready' && Number(previous.review_version || 0) >= REVIEW_VERSION));
        const why = shown?.reason || result.reviewReason || result.correction || decoded.reason || result.reason || 'no new picture was made';
        return stillItemFromScene(scene, {
          ...visual,
          shot: shown ? shown.shot : previous.visual_shot || null,
          prompt: shown ? shown.prompt : previous.prompt || '',
          status: stillGood ? previous.status : 'rejected',
          review_version: shown ? 0 : previous.review_version,
          public_url: shown?.public_url || previous.public_url,
          storagePath: shown?.storagePath || previous.storage_path || null,
          source: shown ? 'needs_check' : previous.source || null,
          error: null,
          rejection_note: rejectionNote,
          review_note: [shown
            ? `No attempt passed the check. Closest try: ${why}`
            : `The new pictures did not pass, so the earlier one was kept. ${why}`, result.directionNote].filter(Boolean).join(' ').slice(0, 700),
          review_shows: shown ? shown.shows || '' : previous.review_shows || '',
          ...diagnostics,
        });
      }
      return stillItemFromScene(scene, {
        ...visual,
        status: 'failed',
        storagePath: result.storagePath,
        error: `${result.reason || decoded.reason}${result.correction ? `: ${result.correction}` : ''}`,
        rejection_note: rejectionNote,
        review_note: result.directionNote || '',
        ...diagnostics,
      });
    }
    const asset = await findAsset(result.storagePath);
    const publicUrl = asset?.public_url || (await saveVisual(result.buffer, result.storagePath));
    if (!publicUrl) {
      return stillItemFromScene(scene, {
        ...visual,
        status: 'failed',
        storagePath: result.storagePath,
        error: 'image_unavailable',
        rejection_note: rejectionNote,
      });
    }
    return stillItemFromScene(scene, {
      ...visual,
      status: 'ready',
      public_url: publicUrl,
      storagePath: result.storagePath,
      source: result.source,
      rejection_note: note ?? '',
      error: null,
      review_version: REVIEW_VERSION,
      review_note: result.directionNote || '',
      review_shows: result.shows || '',
    });
  }

  /**
   * Check a picture an older reviewer passed, without making a new one.
   * Returns the fields to change. Throws when the check could not be completed.
   */
  async function recheckStillForReview(episode, stillId) {
    const { plan } = await resolvePlanForEpisode(episode);
    const topicScenes = plan.scenes.filter((entry) => entry.kind === 'topic');
    const scene = topicScenes.find((entry) => stillKey(entry.segmentSlug, entry.imageIndex) === stillId);
    if (!scene) throw new Error(`Still scene not found for ${stillId}`);
    const items = reconcileStillsBoardItems(episode.outline_json?.youtube_stills?.items || [], topicScenes).items;
    const item = items.find((entry) => entry.id === stillId);
    if (!item?.public_url) throw new Error(`No picture to check for ${stillId}`);
    const headline = item.visual_brief?.headline || scene.label;
    const topic = item.visual_brief?.topic
      || storyTopic({ story: storyOf(scene), sources: scene.storySources || [], headline });
    const shot = recheckShot({ ...(item.visual_brief || { shots: [] }), topic, headline }, Number(scene.shotIndex ?? scene.imageIndex) || 0);
    const pictures = episodePictures(scene, items);
    const [buffer, siblings] = [await downloadImage(item.public_url), await loadSiblings(pictures.siblings)];
    const others = await loadClosest(item.visual_shot || shot, pictures.used);
    const characters = storyCharacters(storyOf(scene), scene.storySources || []);
    const reviewed = item.source === 'story_image'
      ? await reviewStoryImage(buffer, [scene], { kind: storyImageKind(item.story_image?.url, { photos: true }) || 'ai', siblings, used: pictures.used, others })
      : await reviewStillBuffer(buffer, scene, shot, { headline, siblings, others, used: pictures.used, characters, evidence: evidenceOf(scene) });
    if (reviewed.unavailable) throw new Error(reviewed.correction);
    return {
      status: reviewed.ok ? 'ready' : 'rejected',
      review_version: REVIEW_VERSION,
      review_note: reviewed.ok ? '' : rejectionReason(reviewed),
      review_shows: reviewed.shows,
    };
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
    const note = String(direction || '').trim();
    const boardItems = episode.outline_json?.youtube_stills?.items || [];
    const previous = boardItems.find((item) => item.id === stillId) || null;
    const briefs = storedBriefs(boardItems);
    const { siblings, used } = episodePictures(scene, await describeKept(boardItems.filter((item) => item.id !== stillId), scene));
    const brief = await briefForScene(scene, { aiText, episode, briefs, used: [...sameStoryPictures(siblings), ...used] });
    // A blank regenerate moves on to a subject this card has not shown yet.
    const skip = [
      ...triedSubjects(previous),
      previous?.visual_shot?.subject,
      ...siblings.map((item) => item.visual_shot?.subject),
    ].filter(Boolean);
    const blocked = [previous, ...siblings].filter(Boolean).flatMap(blockedSubjects);
    // New storage path every regen so CDN/browser cache cannot show the previous still.
    const storagePath =
      `youtube-visuals/v5/episodes/${safeSlug(episode.id)}/`
      + `${safeSlug(scene.segmentSlug)}-${Number(scene.imageIndex) || 0}-r${Date.now().toString(36)}.png`;
    const result = await buildVerifiedTopicStill(scene, {
      episode,
      force: true,
      forReview: true,
      direction: note,
      storagePath,
      brief,
      skip,
      blocked,
      refusedCharacters: [previous, ...siblings].filter(Boolean).flatMap(refusedCharactersOf),
      siblings: await loadSiblings(siblings),
      used,
    });
    return boardItemFromResult(scene, result, previous, note);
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
      const [audioBuffer, coverBuffer] = await Promise.all([
        fetchBuffer(episode.audio_url),
        fetchBuffer(episode.artwork_url || show.cover_url),
      ]);
      await yieldEventLoop();
      console.log(
        `[podcasts] YouTube render fetch done for episode ${episode.id} ` +
          `(audio=${audioBuffer.length}B cover=${coverBuffer.length}B)`
      );
      const audioPath = path.join(workDir, 'episode.mp3');
      await fs.promises.writeFile(audioPath, audioBuffer);
      const probedSeconds = await probeMp3DurationSec(audioBuffer, ffmpegPath);
      const resolvedSeconds = resolveVideoTotalSeconds(episode.duration_seconds, probedSeconds);
      // Captions follow the exact audio length rather than the rounded stored value.
      const totalSeconds = Number(probedSeconds) >= 30 ? Number(probedSeconds) : resolvedSeconds;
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
      const sourcesForPlan = await listEpisodeSources(episode);
      const stillPlan = planStillsFromScript({
        scriptText: episode.script_text,
        sources: sourcesForPlan,
        imagesPerTopic: cfg.youtubeImagesPerTopic,
      });
      const boardItems = approvedStillsBoard?.items || episode.outline_json?.youtube_stills?.items || [];
      const briefs = storedBriefs(reconcileStillsBoardItems(boardItems, stillPlan.stills).items, { anyVersion: true });
      const bumperSeconds = bumperSecondsFor(episode);
      const [topicMeta, alignment] = await Promise.all([
        planTopicVisuals({ episode, aiText, sources: sourcesForPlan, stillPlan, briefs }),
        alignAudio({
          scriptText: episode.script_text,
          audioPath,
          totalSeconds,
          bumperSeconds,
          segmentDurationsBySlug,
          elevenApiKey: cfg.elevenApiKey,
          ffmpegPath,
          log: (message) => console.warn(`[podcasts] ${message}`),
        }).catch((err) => {
          console.warn(`[podcasts] Caption alignment failed for ${episode.id}: ${err.message}`);
          return null;
        }),
      ]);
      if (alignment) console.log(`[podcasts] YouTube captions timed with ${alignment.method} for ${episode.id}`);
      const plan = buildScenePlan({
        scriptText: episode.script_text,
        totalSeconds,
        bumperSeconds,
        topicMeta,
        imagesPerTopic: cfg.youtubeImagesPerTopic,
        episodeId: episode.id,
        segmentDurationsBySlug: alignment?.durationsBySlug || segmentDurationsBySlug,
        stillPlan,
        sources: sourcesForPlan,
        alignment,
      });
      for (const scene of plan.scenes) {
        if (scene.kind !== 'topic') continue;
        const brief = briefs.get(briefKeyOf(scene));
        if (brief?.headline) scene.label = brief.headline;
      }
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
      let plannedEnd = 0;
      let renderedFrames = 0;
      for (let i = 0; i < plan.scenes.length; i += 1) {
        const scene = plan.scenes[i];
        const imagePath = path.join(workDir, `scene-${String(i).padStart(3, '0')}.png`);
        const overlayPath = path.join(workDir, `overlay-${String(i).padStart(3, '0')}.png`);
        const clipPath = path.join(workDir, `clip-${String(i).padStart(3, '0')}.mp4`);
        // Snap to whole frames against the running clock so clips never drift from the audio.
        plannedEnd += Math.max(0.8, Number(scene.durationSeconds) || 1);
        const frames = Math.max(24, Math.round(plannedEnd * 30) - renderedFrames);
        renderedFrames += frames;
        const duration = frames / 30;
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
            '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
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
            '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23',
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
    recheckStillForReview,
    placeStoryImagesForReview,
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
};
