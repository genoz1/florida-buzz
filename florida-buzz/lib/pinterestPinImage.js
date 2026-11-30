'use strict';

/**
 * Vertical 2:3 Pinterest images with a readable headline.
 * Uses Jimp (same stack as buzzSocialImage). Never returns the like/subscribe still.
 */

const path = require('path');
const {
  HorizontalAlign,
  Jimp,
  VerticalAlign,
  loadFont,
  measureTextHeight,
} = require('jimp');

const WIDTH = 1000;
const HEIGHT = 1500; // 2:3
const HEADLINE_MAX_WIDTH = 860;
const HEADLINE_MAX_HEIGHT = 520;

const COLORS = {
  teal: 0x0e3b43ff,
  tealMid: 0x15525cff,
  tealDeep: 0x0a2d33ff,
  coral: 0xe8492fff,
  paper: 0xfffcf7ff,
  ink: 0x1a2220ff,
  white: 0xffffffff,
  shadow: 0x061a2088,
};

function fontPath(size, color) {
  const pluginRoot = path.resolve(path.dirname(require.resolve('@jimp/plugin-print')), '../..');
  return path.join(
    pluginRoot,
    'fonts',
    'open-sans',
    `open-sans-${size}-${color}`,
    `open-sans-${size}-${color}.fnt`
  );
}

let fontsPromise;
function loadPinFonts() {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      loadFont(fontPath(64, 'black')),
      loadFont(fontPath(64, 'white')),
      loadFont(fontPath(32, 'black')),
      loadFont(fontPath(32, 'white')),
    ]).then(([black64, white64, black32, white32]) => ({ black64, white64, black32, white32 }));
  }
  return fontsPromise;
}

function normalizeHeadline(value) {
  return String(value || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function rectangle(width, height, color) {
  return new Jimp({ width, height, color });
}

function paintRoundedPanel(image, x, y, w, h, color, radius = 28) {
  const r = Math.min(radius, Math.floor(Math.min(w, h) / 2));
  image.composite(rectangle(w - r * 2, h, color), x + r, y);
  image.composite(rectangle(w, h - r * 2, color), x, y + r);
  for (let i = 0; i < r; i += 1) {
    const inset = Math.round(r - Math.sqrt(Math.max(0, r * r - (r - i) * (r - i))));
    const span = w - inset * 2;
    if (span > 0) {
      image.composite(rectangle(span, 1, color), x + inset, y + i);
      image.composite(rectangle(span, 1, color), x + inset, y + h - 1 - i);
    }
  }
}

async function coverCropToPin(sourceBuffer) {
  const src = await Jimp.read(sourceBuffer);
  src.cover({ w: WIDTH, h: HEIGHT });
  return src;
}

/**
 * @param {{ headline: string, sourceImageUrl?: string|null, eyebrow?: string, fetchImpl?: typeof fetch }} opts
 * @returns {Promise<Buffer>} PNG buffer
 */
async function renderPinterestPinImage({
  headline,
  sourceImageUrl = null,
  eyebrow = 'DISNEY WORLD TIP',
  fetchImpl = fetch,
} = {}) {
  const text = normalizeHeadline(headline);
  if (!text) throw new Error('Pinterest pin image requires a headline.');

  const fonts = await loadPinFonts();
  let image;

  if (sourceImageUrl && !/youtube-like-subscribe\.png/i.test(sourceImageUrl)) {
    try {
      const res = await fetchImpl(sourceImageUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      image = await coverCropToPin(buf);
      // Darken lower half for readability
      image.composite(rectangle(WIDTH, 720, 0x0a2d33cc), 0, HEIGHT - 720);
    } catch {
      image = null;
    }
  }

  if (!image) {
    image = rectangle(WIDTH, HEIGHT, COLORS.tealDeep);
    image.composite(rectangle(WIDTH, 220, COLORS.tealMid), 0, 0);
    image.composite(rectangle(WIDTH, 280, COLORS.teal), 0, HEIGHT - 280);
    image.composite(rectangle(WIDTH - 80, 4, COLORS.coral), 40, 40);
  }

  const banner = normalizeHeadline(eyebrow).toUpperCase().slice(0, 40);
  const bannerY = 70;
  paintRoundedPanel(image, 70, bannerY, WIDTH - 140, 56, COLORS.coral, 18);
  image.print({
    font: fonts.white32,
    x: 70,
    y: bannerY + 12,
    text: { text: banner, alignmentX: HorizontalAlign.CENTER },
    maxWidth: WIDTH - 140,
  });

  const panelY = 900;
  const panelH = 420;
  paintRoundedPanel(image, 50, panelY, WIDTH - 100, panelH, COLORS.paper, 32);
  image.composite(rectangle(WIDTH - 160, 6, COLORS.coral), 80, panelY);

  let display = text;
  let height = measureTextHeight(fonts.black64, display, HEADLINE_MAX_WIDTH);
  while (height > HEADLINE_MAX_HEIGHT && display.length > 40) {
    display = `${display.slice(0, Math.max(20, display.length - 12)).trimEnd()}...`;
    height = measureTextHeight(fonts.black64, display, HEADLINE_MAX_WIDTH);
  }

  image.print({
    font: fonts.black64,
    x: 90,
    y: panelY + 40,
    text: {
      text: display,
      alignmentX: HorizontalAlign.CENTER,
      alignmentY: VerticalAlign.MIDDLE,
    },
    maxWidth: HEADLINE_MAX_WIDTH,
    maxHeight: HEADLINE_MAX_HEIGHT,
  });

  image.print({
    font: fonts.white32,
    x: 0,
    y: HEIGHT - 70,
    text: {
      text: 'thefloridabuzz.com',
      alignmentX: HorizontalAlign.CENTER,
    },
    maxWidth: WIDTH,
  });

  return image.getBuffer('image/png');
}

/**
 * Render + upload a pin image. Returns public URL or null.
 */
async function createPinterestPinImageUrl({
  headline,
  sourceImageUrl = null,
  slug = 'pin',
  eyebrow = 'DISNEY WORLD TIP',
  storeGeneratedImage,
  fetchImpl = fetch,
} = {}) {
  const buffer = await renderPinterestPinImage({
    headline,
    sourceImageUrl,
    eyebrow,
    fetchImpl,
  });
  if (typeof storeGeneratedImage !== 'function') return null;
  const safeSlug = String(slug || 'pin').replace(/[^a-z0-9-]+/gi, '-').slice(0, 60);
  return storeGeneratedImage(buffer, `pinterest-${safeSlug}-${Date.now()}.png`);
}

module.exports = {
  WIDTH,
  HEIGHT,
  createPinterestPinImageUrl,
  normalizeHeadline,
  renderPinterestPinImage,
};
