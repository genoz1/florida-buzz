'use strict';

const fs = require('fs');
const path = require('path');
const { HorizontalAlign, Jimp, loadFont, measureText, intToRGBA, rgbaToInt } = require('jimp');

const WIDTH = 1920;
const HEIGHT = 1080;
const COLORS = {
  teal: 0x0e3b43ff,
  deep: 0x082b31ff,
  // Fully opaque so the subject plate stays visually pinned while the photo pans under it.
  navy: 0x0b1f33ff,
  coral: 0xff6452ff,
  gold: 0xf5c518ff,
  white: 0xffffffff,
  sand: 0xf5efe3ff,
  ink: 0x0b1f33ee,
  inkSoft: 0x00000099,
  // Near-opaque caption plate so white text never blends into bright park stills.
  captionPlate: 0x000000d9,
};
const COVER_INTRO_CAPTION = 'Welcome aboard. Your next stop, the Florida Buzz Disney Podcast.';
/**
 * Polished Like & Subscribe still — replaces the old teal cover end/mid brand card
 * on YouTube midroll + close beats.
 */
const LIKE_SUBSCRIBE_CARD_PATH = path.join(__dirname, '../../public/images/youtube-like-subscribe.png');
/** ChatGPT midroll partner still — Undercover Tourist tickets CTA (16:9). */
const UNDERCOVER_TOURIST_MIDROLL_CARD_PATH = path.join(
  __dirname,
  '../../public/images/youtube-undercover-tourist-midroll.png'
);

function fontPath(size, color) {
  const pluginRoot = path.resolve(path.dirname(require.resolve('@jimp/plugin-print')), '../..');
  return path.join(pluginRoot, 'fonts', 'open-sans', `open-sans-${size}-${color}`, `open-sans-${size}-${color}.fnt`);
}

let fontsPromise;
function fonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      loadFont(fontPath(64, 'white')),
      loadFont(fontPath(32, 'white')),
      loadFont(fontPath(32, 'black')),
    ]).then(([white64, white32, black32]) => ({ white64, white32, black32 }));
  }
  return fontsPromise;
}

function rectangle(width, height, color) {
  return new Jimp({ width, height, color });
}

function normalize(value) {
  return String(value || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function linesThatFit(font, text, maxWidth, maxLines = 2) {
  const words = normalize(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  const width = Math.max(40, Number(maxWidth) || 40);
  const limit = Math.max(1, Number(maxLines) || 1);
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && measureText(font, next) > width) {
      lines.push(current);
      if (lines.length >= limit) return lines;
      current = word;
    } else {
      current = next;
    }
  }
  if (current && lines.length < limit) lines.push(current);
  return lines;
}

function wrapWords(text, maxChars = 42, maxLines = 2) {
  const words = normalize(text).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const lines = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > maxChars && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
    if (lines.length >= maxLines) break;
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.slice(0, maxLines);
}

const AGENDA_TRAILING_STOP = new Set(['a', 'an', 'and', 'at', 'for', 'from', 'in', 'of', 'on', 'the', 'to', 'with']);

/** One short agenda sub-line that fits a menu card without wrapping/clipping. */
function shortAgendaBlurb(text, { maxChars = 32, maxWords = 5 } = {}) {
  const words = normalize(String(text || '').replace(/-/g, ' '))
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, Math.max(1, Number(maxWords) || 5));
  if (!words.length) return '';
  let kept = [];
  for (const word of words) {
    const next = kept.length ? `${kept.join(' ')} ${word}` : word;
    if (next.length > maxChars && kept.length) break;
    kept.push(word);
  }
  while (kept.length > 1 && AGENDA_TRAILING_STOP.has(kept[kept.length - 1].toLowerCase())) {
    kept.pop();
  }
  const line = kept.join(' ');
  return line || words[0].slice(0, maxChars);
}

/** Lay out one menu row. The headline is never cut; a subtitle appears only when it fits. */
function agendaRowLayout(font, topic = {}, width = 820) {
  const title = normalize(topic.title) || 'Disney World Update';
  const titleLines = linesThatFit(font, title, width, 2);
  const description = normalize(topic.description || '');
  const category = normalize(String(topic.category || '').replace(/-/g, ' '));
  const usable = description
    && description.toLowerCase() !== title.toLowerCase()
    && description.toLowerCase() !== category.toLowerCase()
    && !/^disney[ -]world[ -]news$/i.test(description);
  const blurb = usable && titleLines.length === 1 && shortAgendaBlurb(description) === description.replace(/-/g, ' ')
    ? description
    : '';
  const blurbLine = blurb && measureText(font, blurb) <= width ? blurb : '';
  return { titleLines, blurbLine };
}

function eyebrowFromCategory(category, label) {
  const raw = normalize(category || label || 'Disney World')
    .replace(/-/g, ' ')
    .toUpperCase();
  return raw.split(/\s+/).slice(0, 4).join(' ') || 'DISNEY WORLD';
}

/** Soft blur by downscale/upscale — matches the first episode’s filled cover backdrop. */
async function blurredBackdrop(cover) {
  const filled = cover.clone().cover({ w: WIDTH, h: HEIGHT });
  const tiny = filled.clone().resize({ w: 64, h: 36 });
  const blurred = tiny.resize({ w: WIDTH, h: HEIGHT });
  blurred.scan(0, 0, WIDTH, HEIGHT, function darken(x, y, idx) {
    this.bitmap.data[idx] = Math.round(this.bitmap.data[idx] * 0.42);
    this.bitmap.data[idx + 1] = Math.round(this.bitmap.data[idx + 1] * 0.42);
    this.bitmap.data[idx + 2] = Math.round(this.bitmap.data[idx + 2] * 0.42);
  });
  return blurred;
}

async function printGoldText(image, { font, x, y, text, maxWidth }) {
  const width = Math.max(8, Number(maxWidth) || 100);
  const height = 48;
  const layer = new Jimp({ width, height, color: 0x00000000 });
  layer.print({ font, x: 0, y: 0, text, maxWidth: width });
  const gold = intToRGBA(COLORS.gold);
  layer.scan(0, 0, width, height, function tint(px, py, idx) {
    const a = this.bitmap.data[idx + 3];
    if (a < 8) return;
    this.bitmap.data[idx] = gold.r;
    this.bitmap.data[idx + 1] = gold.g;
    this.bitmap.data[idx + 2] = gold.b;
  });
  image.composite(layer, x, y);
}

async function coverPanel(coverBuffer) {
  const cover = await Jimp.read(coverBuffer);
  cover.cover({ w: 760, h: 760 });
  return cover;
}

/**
 * Fit the full square podcast cover into 16:9 with a darkened blurred fill
 * (first ChatGPT episode style) — never crop FLORIDA BUZZ off the top.
 */
async function fitCoverFrame(coverBuffer, { caption = COVER_INTRO_CAPTION } = {}) {
  const f = await fonts();
  const cover = await Jimp.read(coverBuffer);
  const frame = await blurredBackdrop(cover);
  const fitted = cover.clone().contain({ w: WIDTH, h: HEIGHT });
  const x = Math.max(0, Math.round((WIDTH - fitted.width) / 2));
  const y = Math.max(0, Math.round((HEIGHT - fitted.height) / 2));
  frame.composite(fitted, x, y);

  await paintCaptionPlate(frame, caption, f);

  return frame.getBuffer('image/png');
}

/**
 * Topic still overlays: gold category eyebrow, white title, large captions
 * on a dark plate so they stay readable over bright park photos.
 */
function fillCircle(image, cx, cy, radius, color) {
  // Avoid per-pixel JS loops (they block the App Platform event loop for seconds
  // on 1920×1080 frames and helped get YouTube renders health-check killed).
  const r = Math.max(1, Math.round(radius));
  const diameter = r * 2;
  const blob = new Jimp({ width: diameter, height: diameter, color: 0x00000000 });
  const rgba = intToRGBA(color);
  blob.scan(0, 0, diameter, diameter, function paint(x, y, idx) {
    const dx = x - r + 0.5;
    const dy = y - r + 0.5;
    if (dx * dx + dy * dy > r * r) return;
    this.bitmap.data[idx] = rgba.r;
    this.bitmap.data[idx + 1] = rgba.g;
    this.bitmap.data[idx + 2] = rgba.b;
    this.bitmap.data[idx + 3] = rgba.a;
  });
  image.composite(blob, Math.round(cx - r), Math.round(cy - r));
}

function roundedCard(width, height, fill, border) {
  const card = rectangle(width, height, border);
  const inset = 3;
  card.composite(rectangle(width - inset * 2, height - inset * 2, fill), inset, inset);
  return card;
}

/** Cover-fit the story photo to 1920×1080 with no chrome (used under the pan). */
async function renderTopicBackground(imageBuffer) {
  const photo = await Jimp.read(imageBuffer);
  photo.cover({ w: WIDTH, h: HEIGHT });
  return photo.getBuffer('image/png');
}

/** Bottom captions: 32px type, two measured lines, so a full phrase fits without crowding. */
async function paintCaptionPlate(image, caption, fontsBundle) {
  const font = fontsBundle.white32;
  const padX = 48;
  const padY = 16;
  const captionWidth = 1500;
  const textWidth = captionWidth - padX * 2;
  const captionLines = linesThatFit(font, caption, textWidth, 2);
  if (!captionLines.length) return null;

  const lineHeight = 46;
  const captionHeight = padY * 2 + captionLines.length * lineHeight;
  const captionX = Math.round((WIDTH - captionWidth) / 2);
  const captionY = HEIGHT - 56 - captionHeight;
  image.composite(rectangle(captionWidth, captionHeight, COLORS.captionPlate), captionX, captionY);
  captionLines.forEach((line, index) => {
    image.print({
      font,
      x: captionX + padX,
      y: captionY + padY + index * lineHeight,
      text: { text: line, alignmentX: HorizontalAlign.CENTER },
      maxWidth: textWidth,
    });
  });
  return { captionX, captionY, captionWidth, captionHeight };
}

/**
 * Transparent 1920×1080 PNG with only the bottom caption plate (for timed beats).
 * Header chrome stays on a separate always-on overlay.
 */
async function renderCaptionOverlay(caption = '') {
  const f = await fonts();
  const image = new Jimp({ width: WIDTH, height: HEIGHT, color: 0x00000000 });
  await paintCaptionPlate(image, caption, f);
  return image.getBuffer('image/png');
}

/**
 * Transparent 1920×1080 PNG with the fixed subject box + optional caption.
 * Composited after the pan so chrome stays pinned while the photo moves.
 * Pass caption:'' when timed caption overlays will be layered separately.
 */
async function renderTopicOverlay({ label, category, caption, aiLabel = false } = {}) {
  const f = await fonts();
  const image = new Jimp({ width: WIDTH, height: HEIGHT, color: 0x00000000 });

  const eyebrow = eyebrowFromCategory(category, label);
  const headerWidth = 860;
  const titleLines = linesThatFit(f.white32, label || 'Disney World Update', headerWidth - 80, 2);
  const headerHeight = 52 + Math.max(1, titleLines.length) * 48 + 24;
  image.composite(rectangle(headerWidth, headerHeight, COLORS.navy), 48, 40);
  await printGoldText(image, { font: f.white32, x: 72, y: 54, text: eyebrow, maxWidth: headerWidth - 56 });
  titleLines.forEach((line, index) => {
    image.print({ font: f.white32, x: 72, y: 100 + index * 48, text: line, maxWidth: headerWidth - 80 });
  });

  await paintCaptionPlate(image, caption, f);

  // AI badge intentionally omitted — illustrations are obvious; badge was distracting.
  void aiLabel;

  return image.getBuffer('image/png');
}

async function renderTopicFrame(imageBuffer, { label, category, caption, aiLabel = false } = {}) {
  const background = await Jimp.read(await renderTopicBackground(imageBuffer));
  const overlay = await Jimp.read(
    await renderTopicOverlay({ label, category, caption, aiLabel })
  );
  background.composite(overlay, 0, 0);
  return background.getBuffer('image/png');
}

/**
 * Opening menu matching the first ChatGPT-built episode:
 * navy abstract backdrop, cover left, gold eyebrow + “What's in this episode”,
 * numbered topic cards with short descriptions.
 */
async function renderAgendaCard({ coverBuffer, topics, footer = '' } = {}) {
  const f = await fonts();
  const image = rectangle(WIDTH, HEIGHT, 0x071628ff);
  // Soft abstract circles like the first episode backdrop.
  fillCircle(image, 420, 220, 260, 0x0d2740ff);
  fillCircle(image, 1600, 780, 340, 0x0a2036ff);
  fillCircle(image, 980, 120, 180, 0x102c48ff);

  const cover = await coverPanel(coverBuffer);
  image.composite(cover, 110, 160);

  await printGoldText(image, {
    font: f.white32,
    x: 920,
    y: 110,
    text: "TODAY'S DISNEY WORLD ROUNDUP",
    maxWidth: 820,
  });
  image.print({ font: f.white64, x: 920, y: 160, text: "What's in this episode", maxWidth: 860 });

  const list = (topics || []).slice(0, 6);
  const cardX = 900;
  const cardW = 940;
  const cardH = 100;
  const textX = cardX + 96;
  const textW = cardW - 120;
  list.forEach((topic, index) => {
    const y = 276 + index * 116;
    image.composite(roundedCard(cardW, cardH, 0x0d2740ff, 0x2a4d6dff), cardX, y);
    fillCircle(image, cardX + 50, y + Math.round(cardH / 2), 22, COLORS.coral);
    image.print({
      font: f.white32,
      x: cardX + 26,
      y: y + 32,
      text: { text: String(index + 1), alignmentX: HorizontalAlign.CENTER },
      maxWidth: 48,
    });
    const { titleLines, blurbLine } = agendaRowLayout(f.white32, topic, textW);
    const top = titleLines.length > 1 || blurbLine ? y + 8 : y + 32;
    titleLines.forEach((line, row) => {
      image.print({ font: f.white32, x: textX, y: top + row * 44, text: line, maxWidth: textW });
    });
    if (blurbLine) {
      const layer = new Jimp({ width: textW, height: 48, color: 0x00000000 });
      layer.print({ font: f.white32, x: 0, y: 0, text: blurbLine, maxWidth: textW });
      layer.opacity(0.7);
      image.composite(layer, textX, top + 44);
    }
  });

  const footerText = normalize(footer) || 'FLORIDA BUZZ: DISNEY WORLD';
  image.print({
    font: f.white32,
    x: 0,
    y: 1000,
    text: { text: footerText.toUpperCase(), alignmentX: HorizontalAlign.CENTER },
    maxWidth: WIDTH,
  });
  return image.getBuffer('image/png');
}

/**
 * Mid-roll partner beat for Undercover Tourist (matches the spoken partner pitch).
 * Prefer the polished ChatGPT still; fall back to a generated card.
 * Do not reuse the Like & Subscribe card here — that belongs on close/outro only.
 */
async function renderPartnerCard({
  coverBuffer,
  partnerName = 'Undercover Tourist',
  eyebrow = 'FLORIDA BUZZ PARTNER',
  lines = [
    'Disney tickets & hotels',
    'Link in the show notes',
    'Booking there helps support this show',
  ],
  footer = 'thefloridabuzz.com/go/undercover',
} = {}) {
  try {
    if (fs.existsSync(UNDERCOVER_TOURIST_MIDROLL_CARD_PATH)) {
      const card = await Jimp.read(UNDERCOVER_TOURIST_MIDROLL_CARD_PATH);
      card.cover({ w: WIDTH, h: HEIGHT });
      return card.getBuffer('image/png');
    }
  } catch (err) {
    console.warn(
      `[podcasts] Undercover Tourist midroll card missing/unreadable (${err.message}); using generated fallback`
    );
  }

  const f = await fonts();
  const image = rectangle(WIDTH, HEIGHT, 0x071628ff);
  fillCircle(image, 360, 200, 220, 0x0d2740ff);
  fillCircle(image, 1600, 860, 280, 0x0a2036ff);

  if (coverBuffer) {
    try {
      const cover = await coverPanel(coverBuffer);
      cover.cover({ w: 520, h: 520 });
      image.composite(cover, 120, 220);
    } catch {
      /* optional cover */
    }
  }

  await printGoldText(image, {
    font: f.white32,
    x: coverBuffer ? 720 : 160,
    y: 220,
    text: normalize(eyebrow),
    maxWidth: coverBuffer ? 1080 : 1600,
  });
  image.print({
    font: f.white64,
    x: coverBuffer ? 720 : 160,
    y: 280,
    text: normalize(partnerName),
    maxWidth: coverBuffer ? 1080 : 1600,
    maxHeight: 160,
  });

  const startX = coverBuffer ? 720 : 160;
  const maxWidth = coverBuffer ? 1080 : 1600;
  (lines || []).slice(0, 4).forEach((line, index) => {
    image.print({
      font: f.white32,
      x: startX,
      y: 480 + index * 70,
      text: normalize(line),
      maxWidth,
    });
  });

  image.composite(rectangle(WIDTH, 110, COLORS.deep), 0, HEIGHT - 110);
  image.print({
    font: f.white32,
    x: 0,
    y: HEIGHT - 72,
    text: { text: normalize(footer), alignmentX: HorizontalAlign.CENTER },
    maxWidth: WIDTH,
  });
  return image.getBuffer('image/png');
}

/**
 * Close/outro YouTube brand beat: prefer the polished Like & Subscribe still
 * (castle fireworks + LIKE / SUBSCRIBE / TheFloridaBuzz.com). Falls back to a
 * simple cover card if the asset is missing.
 */
async function renderBrandCard({ coverBuffer, label, cta = 'Like & Subscribe' } = {}) {
  try {
    if (fs.existsSync(LIKE_SUBSCRIBE_CARD_PATH)) {
      const card = await Jimp.read(LIKE_SUBSCRIBE_CARD_PATH);
      card.cover({ w: WIDTH, h: HEIGHT });
      return card.getBuffer('image/png');
    }
  } catch (err) {
    console.warn(`[podcasts] Like & Subscribe card missing/unreadable (${err.message}); using cover fallback`);
  }

  const f = await fonts();
  const image = rectangle(WIDTH, HEIGHT, COLORS.teal);
  if (coverBuffer) {
    image.composite(await coverPanel(coverBuffer), 580, 80);
  }
  image.composite(rectangle(1200, 160, COLORS.deep), 360, 820);
  image.print({
    font: f.white32,
    x: 400,
    y: 845,
    text: { text: normalize(label || 'Florida Buzz Disney Podcast'), alignmentX: HorizontalAlign.CENTER },
    maxWidth: 1120,
  });
  image.print({
    font: f.white32,
    x: 400,
    y: 905,
    text: { text: normalize(cta || 'Like & Subscribe'), alignmentX: HorizontalAlign.CENTER },
    maxWidth: 1120,
  });
  return image.getBuffer('image/png');
}

/** Story-locked title card used only when photo generation fails for that topic. */
async function renderTopicCard({ label, category }) {
  const f = await fonts();
  const image = rectangle(WIDTH, HEIGHT, COLORS.deep);
  image.composite(rectangle(WIDTH, 16, COLORS.coral), 0, 0);
  image.composite(rectangle(WIDTH, 16, COLORS.coral), 0, HEIGHT - 16);
  image.print({ font: f.white32, x: 160, y: 280, text: 'FLORIDA BUZZ STORY', maxWidth: 1600 });
  image.composite(rectangle(420, 6, COLORS.coral), 160, 340);
  image.print({
    font: f.white64,
    x: 160,
    y: 400,
    text: normalize(label || category || 'Disney World Update'),
    maxWidth: 1600,
    maxHeight: 320,
  });
  if (category) {
    image.print({ font: f.white32, x: 160, y: 780, text: normalize(category.replace(/-/g, ' ')), maxWidth: 1600 });
  }
  image.print({ font: f.white32, x: 160, y: 930, text: 'thefloridabuzz.com', maxWidth: 800 });
  return image.getBuffer('image/png');
}

/** Build a 1280×720 JPEG-friendly PNG for YouTube custom thumbnails from a topic frame. */
async function renderThumbnailFrame(imageBuffer, { label, category } = {}) {
  const framed = await renderTopicFrame(imageBuffer, {
    label,
    category,
    caption: '',
    aiLabel: false,
  });
  const full = await Jimp.read(framed);
  full.cover({ w: 1280, h: 720 });
  return full.getBuffer('image/png');
}

module.exports = {
  agendaRowLayout,
  COVER_INTRO_CAPTION,
  HEIGHT,
  LIKE_SUBSCRIBE_CARD_PATH,
  UNDERCOVER_TOURIST_MIDROLL_CARD_PATH,
  WIDTH,
  eyebrowFromCategory,
  fitCoverFrame,
  renderAgendaCard,
  renderBrandCard,
  renderPartnerCard,
  renderCaptionOverlay,
  renderThumbnailFrame,
  renderTopicBackground,
  renderTopicCard,
  renderTopicOverlay,
  shortAgendaBlurb,
  renderTopicFrame,
  wrapWords,
};
