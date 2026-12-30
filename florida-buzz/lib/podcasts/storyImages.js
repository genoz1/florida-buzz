'use strict';

/**
 * A story's own image from the site, used for one of its podcast stills.
 * Whether it fits the story is decided by the picture review, never by its name.
 */

const { imageIdentity, isHostedArticleImage } = require('../articleImages');
const { REVIEW_CHECKS, STILL_REVIEW_INSTRUCTIONS, reviewQuestion } = require('./stillBriefs');

const FRAME = { w: 1920, h: 1080 };
/** Enlarging a narrower picture to full screen looks soft. */
const MIN_STORY_WIDTH = 1100;
/** A 4:3 picture loses a quarter of its height. Anything squarer would lose its subject. */
const MAX_TRIMMED = 0.26;

/**
 * Who made the image, from the only two names written by a single known path.
 * Guide, review and older `article-` names say nothing reliable, so they count as neither.
 */
function storyImageKind(url, { photos = false } = {}) {
  if (!isHostedArticleImage(url)) return null;
  const file = String(imageIdentity(url) || '').split('/').pop();
  if (/^ai-article-[a-f0-9]{8,64}\.(?:jpe?g|png)$/i.test(file)) return 'ai';
  if (photos && /^src-article-[a-f0-9]{8,64}\.(?:jpe?g|png)$/i.test(file)) return 'photo';
  return null;
}

/** The first row or column of the window that keeps the most detail. The middle wins a near tie. */
function busiestStart(img, along, length) {
  const { width, height, data } = img.bitmap;
  const size = along === 'y' ? height : width;
  const across = along === 'y' ? width : height;
  const light = (a, b) => {
    const i = (along === 'y' ? a * width + b : b * width + a) << 2;
    return data[i] + data[i + 1] + data[i + 2];
  };
  const detail = [0];
  for (let a = 0; a < size; a += 1) {
    let sum = 0;
    if (a > 0) for (let b = 0; b < across; b += 4) sum += Math.abs(light(a, b) - light(a - 1, b));
    detail.push(detail[a] + sum);
  }
  const within = (start) => detail[start + length] - detail[start];
  const middle = Math.round((size - length) / 2);
  let best = middle;
  for (let start = 0; start + length <= size; start += 1) if (within(start) > within(best)) best = start;
  return within(best) > within(middle) * 1.05 ? best : middle;
}

/** Restore some of the edge an enlargement loses. Jimp's own filter blocks the server for seconds at this size. */
function sharpen(img) {
  const { width, height, data } = img.bitmap;
  const from = Buffer.from(data);
  const row = width * 4;
  for (let y = 1; y < height - 1; y += 1) {
    for (let i = y * row + 4, end = (y + 1) * row - 4; i < end; i += 1) {
      if ((i & 3) === 3) continue;
      const value = 2 * from[i] - (from[i - 4] + from[i + 4] + from[i - row] + from[i + row]) / 4;
      data[i] = value < 0 ? 0 : value > 255 ? 255 : value;
    }
  }
}

/** Trim to 16:9 and enlarge to full screen. Nothing is ever stretched. */
async function fitStoryImage(buffer) {
  const { Jimp, ResizeStrategy } = require('jimp');
  let img;
  try {
    img = await Jimp.read(buffer);
  } catch {
    return { ok: false, reason: 'The story image could not be opened.' };
  }
  const { width, height } = img.bitmap;
  const w = Math.min(width, Math.round((height * 16) / 9));
  const h = Math.min(height, Math.round((width * 9) / 16));
  if (w < MIN_STORY_WIDTH) return { ok: false, reason: `The story image is too small for full screen (${width}x${height}).` };
  if (1 - (w * h) / (width * height) > MAX_TRIMMED) return { ok: false, reason: 'The story image has the wrong shape for a wide screen.' };
  if (w < width) img.crop({ x: busiestStart(img, 'x', w), y: 0, w, h: height });
  else if (h < height) img.crop({ x: 0, y: busiestStart(img, 'y', h), w: width, h });
  if (w < FRAME.w) {
    img.resize({ ...FRAME, mode: ResizeStrategy.BICUBIC });
    sharpen(img);
  } else {
    img.resize(FRAME);
  }
  return { ok: true, buffer: await img.getBuffer('image/png') };
}

const STORY_IMAGE_CHECKS = {
  ...REVIEW_CHECKS,
  no_unknown_face: 'The picture shows the face of someone the story does not name.',
  clean_lettering: 'The picture has garbled or made-up lettering.',
  no_invented_original: 'The picture makes up how the real thing in this story looks.',
  sharp_full_screen: 'The picture is too soft for full screen.',
};

const STORY_IMAGE_INSTRUCTIONS = `${STILL_REVIEW_INSTRUCTIONS}

The first image is the image the news site already shows with this story, trimmed to a wide screen. That does not make it a match. Judge it as strictly as any other picture, and also fill in:
- best_passage: the number of the passage it fits best, or 0 when it fits none. matches_passage is true unless this is 0. It only has to fit one passage, so never list the others as an issue.
- no_unknown_face: hands, people seen from behind or turned away, blurred or tiny background figures, and carved, painted or costumed characters are always fine. False when a person's face is large and clear enough to recognize. The one exception is a name printed in the picture itself, for every such face, that the story also names. Never decide who someone is from their looks. When you are not sure, say false.
- clean_lettering: look closely at every cover, spine, sign and label. False when lettering a viewer could notice is garbled, misspelled or nonsense, such as a scrambled name on a book spine. True when there is no lettering, or only shapes too small or blurred to read, such as a menu on a phone.
- no_invented_original: stricter for this image, because readers of the article already take it for the real thing, so an untitled stand-in does not pass here. Some stories are about one particular thing that a visitor could go and compare, such as an exhibit that just opened, a book, a product on sale or an artwork. False when an AI-made image shows that whole thing with a design of its own, such as an invented exhibit hall or book cover, because viewers would take it for the real one. True for a famous landmark that looks right, for an activity or everyday scene, and for a real photograph.
- sharp_full_screen: false when the main object is visibly blurred, blocky or smeared at full-screen size. A softly blurred background is fine.
A phone in someone's hand is fine when the story is about ordering or doing something in an app and the place it happens is clearly visible around it.`;

function storyImageQuestion(shot, { kind = 'ai', passages = [], ...about } = {}) {
  return [
    kind === 'ai' ? 'The first image was made by AI for the article.' : 'The first image is a photograph from the article.',
    ...passages.map((passage, i) => `Passage ${i + 1}, what the host says while a picture is on screen: "${String(passage).replace(/\s+/g, ' ').trim().slice(0, 2400)}"`),
    reviewQuestion(shot, about),
  ].join('\n');
}

const GARBLED = /\b(?:garbled|gibberish|misspell?ed|misspelt|nonsens\w*|scrambled|malformed|distorted|jumbled)\b[^.;]{0,40}\b(?:text|letter\w*|words?|names?|titles?|author|spelling|writing)\b|\b(?:text|letter\w*|words?|names?|titles?|author|spelling|writing)\b[^.;]{0,40}\b(?:garbled|gibberish|misspell?ed|misspelt|nonsens\w*|scrambled|malformed|distorted|jumbled)\b/i;
const mentionsGarbledText = (text) => String(text || '').split(/[.;]/).some((part) => GARBLED.test(part) && !/\b(?:no|not|without|free of)\b/i.test(part));

module.exports = {
  STORY_IMAGE_CHECKS,
  STORY_IMAGE_INSTRUCTIONS,
  fitStoryImage,
  mentionsGarbledText,
  storyImageKind,
  storyImageQuestion,
};
