'use strict';

const {
  PODCAST_YOUTUBE_ILLUSTRATION_STYLE,
  PODCAST_YOUTUBE_PHOTOREAL_STYLE,
  withPodcastYoutubeStyle,
} = require('../editorialPhotoStyle');

/**
 * When a very specific podcast still fails review (guest-room interior, ride cabin,
 * etc.), broaden to a clearly related exterior of the SAME story subject.
 * Never drift to a generic Magic Kingdom castle, random park icon, or cover art.
 */
function storySubject(label = '', category = '') {
  const subject = String(label || category || '')
    .replace(/\s+/g, ' ')
    .replace(/^(refreshed|updated|new|the)\s+/i, '')
    .replace(/\s+rooms?\s*$/i, '')
    .trim();
  return subject || 'this Disney World story location';
}

/** Extra place locks appended when the story clearly names a known inaccurate trap. */
function placeAccuracyRules(text = '') {
  const t = String(text || '').toLowerCase();
  const rules = [];

  if (/\bboard\s*-?\s*walk\b/.test(t)) {
    rules.push(
      "Disney's BoardWalk is a wooden pedestrian boardwalk and lakeside promenade — show people walking on wood planks by the water. " +
        'No cars, buses, asphalt roads, parking, or vehicle traffic in front of the BoardWalk Inn / BoardWalk buildings.'
    );
  }

  if (/\b(rundisney|run disney|wine\s*&\s*dine|wine and dine|road closure|race weekend|5k|10k|half marathon|marathon)\b/.test(t)) {
    rules.push(
      'runDisney athletes run on park paths, plaza pavement, or a marked race course through Walt Disney World parks and resort walking areas. ' +
        'Do not show runners in automotive traffic lanes, beside transit buses, or on ordinary car roads.'
    );
  }

  if (/\bcontemporary\b/.test(t) || /\bmonorail\b/.test(t)) {
    rules.push(
      "At Disney's Contemporary Resort, the monorail beamway passes THROUGH the A-frame hotel building (the iconic through-the-building view). " +
        'Do not draw the monorail only circling outside around the hotel.'
    );
  }

  if (/\b(magic kingdom|cinderella|main street|turnstile|ticket gate|ticket machines?)\b/.test(t)) {
    rules.push(
      'Keep Magic Kingdom geography honest: entrance plaza / turnstiles, Main Street, and Cinderella Castle are separate spaces — ' +
        'do not glue the train station facade and castle into one invented continuous plaza.'
    );
  }

  if (/\bbell services?\b|\bcold grocery|\bluggage cart|\bbellhop\b/.test(t)) {
    rules.push(
      'Bell services / luggage: show luggage carts and bags at a real resort arrival area. ' +
        'If the Contemporary appears, keep the monorail through the A-frame, not wrapped around the exterior only.'
    );
  }

  return rules;
}

function hardenPlacePrompt(prompt, { label = '', category = '' } = {}) {
  const body = String(prompt || '').trim();
  const rules = placeAccuracyRules(`${body} ${label} ${category}`);
  if (!rules.length) return body;
  const block = `Place accuracy locks:\n- ${rules.join('\n- ')}`;
  if (body.includes('Place accuracy locks:')) return body;
  return `${body}\n\n${block}`.trim();
}

/** Vague park/Christmas directions that must not override a more specific story label. */
function isWeakGenericDirection(direction = '') {
  const t = String(direction || '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!t) return true;
  if (/\b(gingerbread|spirit jersey|merchandise|display|plush|ornament|cupcake|sipper|popcorn bucket|remy|ratatouille|dining plan|blizzard beach|france pavilion)\b/.test(t)) {
    return false;
  }
  return (
    /\bmagic kingdoms?\b.*\b(christmas|decorat)/.test(t)
    || /\b(christmas|holiday)\b.*\b(magic kingdom|disney)\b/.test(t)
    || /^(real\s+)?photo of magic kingdoms?\b/.test(t)
    || /\bmust include disney decorations\b/.test(t)
  );
}

/**
 * Highly specific AI prompt when no matching stock/reference photo exists.
 * Story-specific subjects (gingerbread giraffe, etc.) beat weak generic park directions.
 * Concrete admin direction that names the subject still wins.
 */
function passageMentionsNight(text = '') {
  return /\b(night|nighttime|evening|after dark|twilight|later hours)\b/i.test(String(text || ''));
}

/**
 * Image direction comes from the spoken passage. A headline is used only when
 * the passage itself does not name the place or subject.
 */
function passageSceneDirection({ label = '', passage = '', prompt = '' } = {}) {
  const spoken = String(passage || '').replace(/\s+/g, ' ').trim();
  const evidence = (spoken || `${label} ${prompt}`).toLowerCase();
  if (!evidence.trim()) return '';

  if (
    /\banimal kingdom\b/.test(evidence)
    && /\b(safari|evening hours|later|nighttime|after dark|twilight|night)\b/.test(evidence)
  ) {
    return 'a plain evening view of the Animal Kingdom safari landscape and park paths, with the attraction setting as the subject';
  }
  if (/\b(premier pass|lightning lane)\b/.test(evidence)) {
    return 'a plain, uncrowded Walt Disney World park plaza or attraction queue area, showing the real place without a crowd';
  }
  if (/\bparade\b/.test(evidence) && /\b(christmas|magic kingdom|parade route|lineup)\b/.test(evidence)) {
    return 'a plain Magic Kingdom parade-route street scene, with the route and park architecture as the subject';
  }
  if (spoken) {
    return `a plain photorealistic view of the Walt Disney World place discussed in this narration: ${spoken.slice(0, 220)}`;
  }
  return '';
}

function promptFitsPassage(prompt, passage) {
  const text = String(prompt || '').toLowerCase();
  const spoken = String(passage || '').toLowerCase();
  if (!spoken) return true;
  if (
    /\b(turnstile|tapstile|ticket gates?|entrance gates?)\b/.test(text)
    && !/\b(turnstile|ticket|entrance|premier pass|lightning lane)\b/.test(spoken)
  ) {
    return false;
  }
  const tokens = spoken
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((token) => token.length >= 5 && !/^(disney|world|animal|kingdom|magic|studios|january|about|their|there|those|which|where|after|later)$/.test(token));
  if (!tokens.length) return true;
  return tokens.some((token) => text.includes(token));
}

function storyVisualFocus({ label = '', category = '', prompt = '', narration = '' } = {}) {
  const hay = `${label} ${category} ${prompt} ${narration}`.toLowerCase();
  if (/\b(dine|dining|breakfast|restaurant|buffet|hollywood\s*&\s*vine)\b/.test(hay)) {
    return 'the actual restaurant interior or entrance, the meal or buffet being discussed, and any holiday decorations for that dining event';
  }
  if (/\b(lounge|hurly-?burly|midnight closing|live[- ]music)\b/.test(hay)) {
    return 'the actual named lounge or entertainment venue, including its entrance, interior, or evening BoardWalk setting';
  }
  if (/\b(meet(?:ing)?|greet(?:ing)?|character greeting|meet-and-greet)\b/.test(hay)) {
    return 'the real character meet-and-greet location or queue setting at the park';
  }
  return '';
}

function buildSpecificSubjectPrompt({
  label = '',
  category = '',
  direction = '',
  prompt = '',
  narration = '',
} = {}) {
  const note = String(direction || '').replace(/\s+/g, ' ').trim();
  const story = String(label || '').replace(/\s+/g, ' ').trim();
  const spoken = String(narration || '').replace(/\s+/g, ' ').trim();
  const labelSubject = storySubject(label, category);
  const weakNote = isWeakGenericDirection(note);
  const passageScene = passageSceneDirection({ label: '', passage: spoken, prompt });
  // Spoken passage wins over a mismatched headline. A concrete admin direction
  // can refine the shot, but an empty reject uses the narration.
  const subject = (!weakNote && note)
    || passageScene
    || labelSubject
    || String(prompt || '').replace(/\s+/g, ' ').trim()
    || 'the exact Walt Disney World subject from this Florida Buzz story';
  const focus = storyVisualFocus({ label, category, prompt, narration: spoken });
  const lighting = passageMentionsNight(spoken || prompt)
    ? 'Evening or nighttime light that matches the narration, neutral white balance, no yellow/sepia wash.'
    : 'Natural daylight, neutral white balance, no yellow/sepia wash.';
  const banGeneric =
    'Do NOT show Cinderella Castle, Magic Kingdom Main Street railroad/train station, Spaceship Earth, '
    + 'or any unrelated park icon unless that exact landmark is the story subject. '
    + 'No generic Christmas Magic Kingdom postcard when the story is a specific display, product, food, merchandise, attraction, restaurant, venue, or offer. '
    + 'If the subject is Remy / Ratatouille / France pavilion props, show THAT queue/ride — never Spaceship Earth. '
    + 'If the subject is Dining Plan or a named restaurant meal, show that restaurant and food — never Main Street train station. '
    + 'If the subject is a gingerbread giraffe or similar holiday display/product, show THAT display/product as the hero. '
    + 'Do not make an unknown or random guest the central subject. '
    + 'No crowds of identifiable guests. No costumes, characters, or performers as the central subject. '
    + 'Prefer a plainer park scene of the real place over a crowded event or posed group.';
  const body =
    `Photorealistic editorial travel photograph whose hero subject is exactly: ${subject}. `
    + (story ? `Florida Buzz story title: "${story}". ` : '')
    + (spoken ? `Narration segment being illustrated: "${spoken.slice(0, 420)}". Depict the specific subject discussed in this segment, not a mismatched headline. ` : '')
    + (focus ? `Required visual focus: ${focus}. ` : '')
    + (!weakNote && note && note !== subject ? `Admin refinement: ${note}. ` : '')
    + 'Show that ONE real subject clearly filling a 16:9 frame at its authentic Walt Disney World setting. '
    + `${lighting} No readable text. `
    + `${banGeneric}`;
  // No reference-photo lock — this path runs when stock search missed the subject.
  return hardenPlacePrompt(body, { label: spoken || label, category });
}

function broadenVisualPrompt(prompt, { label = '', category = '', level = 1, rejection = '' } = {}) {
  const subject = storySubject(label, category);
  const evidence = `${prompt} ${label} ${category} ${rejection}`.toLowerCase();
  const wantsInterior =
    /\b(room|rooms|suite|interior|inside|indoors?|guest room|furnishings|bathroom|décor|decor|lobby desk|queue interior|ride vehicle|onboard|cabin)\b/.test(
      evidence
    );
  const wantsHotel =
    /\b(hotel|resort|inn|lodge|villa|suite|room|rooms|boardwalk|contemporary|polynesian|grand floridian|caribbean|riviera|wilderness|beach club|yacht club|art of animation|pop century|all-star)\b/.test(
      evidence
    );
  const wantsAttraction =
    /\b(ride|coaster|attraction|mountain|rail|ship|boat|theater|theatre|show)\b/.test(evidence) ||
    /\b(space mountain|haunted mansion|pirates|everest|test track|guardians)\b/.test(evidence);

  const banGeneric =
    'Do not show Cinderella Castle, Magic Kingdom castle, Spaceship Earth, or any unrelated park icon. ' +
    `The image must clearly depict ${subject} (or its real exterior), not a generic Disney World postcard. ` +
    'Show only that one real place — never a mashup of multiple lands, attractions, or invented architecture.';

  let scene;
  if (level <= 1) {
    if (wantsInterior && wantsHotel) {
      scene =
        `Foreground: the recognizable exterior facade and entrance of the ${subject} hotel or resort at Walt Disney World. ` +
        `Background: Florida sky, landscaping, and optional distant guests. ${banGeneric}`;
    } else if (wantsInterior || wantsAttraction) {
      scene =
        `Foreground: the outside of ${subject} at Walt Disney World (queue entrance, show building, or landmark exterior — not a ride-vehicle interior). ` +
        `Background: the same attraction's real surroundings only. ${banGeneric}`;
    } else {
      scene =
        `Foreground: a clear view of ${subject} at Walt Disney World Resort. ` +
        `Background: only that place's real environment. ${banGeneric}`;
    }
  } else if (wantsHotel) {
    scene =
      `Simple wide exterior establishing view of the ${subject} resort hotel facade and entrance area ` +
      `at Walt Disney World. No interiors. ${banGeneric}`;
  } else {
    scene =
      `Simple wide exterior establishing view of ${subject} at Walt Disney World, ` +
      `clearly the same place from the story. No interiors. ${banGeneric}`;
  }

  return withPodcastYoutubeStyle(hardenPlacePrompt(scene, { label, category }));
}

/** Stricter visual review for podcast YouTube stills (place honesty matters on-screen). */
const PODCAST_YOUTUBE_REVIEW_INSTRUCTIONS = `Review this Florida Buzz podcast YouTube still. It must be an original photorealistic image generated for this story and narration segment.
PASS only when ALL are true:
1) Subject is the specific attraction, event, restaurant, merchandise, food, venue, or place named by the story — NOT a portrait of an unknown guest, panelist, or random visitor as the hero.
2) Geography matches a real Walt Disney World view — no invented mashups, and no generic park postcard standing in for a more specific subject.
3) Looks photorealistic (real photograph or photograph-like), with natural daylight and cool/neutral whites — NOT yellow/amber/sepia vintage wash, NOT cartoon/illustration stylization.
4) Composition is a clear 16:9 story still: the named subject is visible and not cropped into an empty or unrelated frame.
5) When a reference photo informed generation, the result still depicts the story subject; the reference is not itself the published still.
Hard rejects:
- Magic Kingdom ticket/tapstile machines on Main Street with Cinderella Castle behind them (gates are at the entrance before the railroad bridge)
- BoardWalk with cars/buses/asphalt in front of the buildings
- runDisney runners in car lanes beside buses
- Contemporary monorail only around the hotel instead of through the A-frame
- Spaceship Earth mashed into Magic Kingdom / Contemporary views
- Yellow/golden-hour/sepia cast over the whole frame
- An unknown guest posing with a character, or any random person, as the central subject when the story is about a restaurant, attraction, event, merchandise, or venue
- Talk-show / D23 panel guests / two random people as the primary subject
- Blank, empty, nearly uniform, title-card, or undecodable frames
- An existing article photograph, stock photograph, or unverified reference photograph used as the still
List only high-confidence visible defects. On acceptance return no issues and an empty correction.`;

module.exports = {
  PODCAST_YOUTUBE_ILLUSTRATION_STYLE,
  PODCAST_YOUTUBE_PHOTOREAL_STYLE,
  PODCAST_YOUTUBE_REVIEW_INSTRUCTIONS,
  broadenVisualPrompt,
  buildSpecificSubjectPrompt,
  hardenPlacePrompt,
  isWeakGenericDirection,
  passageSceneDirection,
  placeAccuracyRules,
  promptFitsPassage,
  storySubject,
  storyVisualFocus,
  withPodcastYoutubeStyle,
};
