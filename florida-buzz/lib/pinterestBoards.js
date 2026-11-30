'use strict';

/**
 * Disney World Tips Daily Pinterest boards.
 *
 * Board IDs are resolved from DigitalOcean env vars (preferred) or by matching
 * live board names via the Pinterest API. Never create boards from code.
 *
 * Fallback board: Disney World Planning Tips (PINTEREST_BOARD_ID).
 */

const PINTEREST_PROFILE_URL = 'https://www.pinterest.com/disneyworldtipsdaily/';
const PINTEREST_PROFILE_USERNAME = 'disneyworldtipsdaily';

/** @typedef {'planning'|'dining'|'resorts'|'rides'|'budget'|'packing'} PinterestBoardKey */

/**
 * Canonical public boards on the rebranded account.
 * `envKey` holds the board id; Planning Tips also accepts legacy PINTEREST_BOARD_ID.
 */
const PINTEREST_BOARDS = Object.freeze([
  {
    key: 'planning',
    name: 'Disney World Planning Tips',
    envKeys: ['PINTEREST_BOARD_PLANNING', 'PINTEREST_BOARD_ID'],
    fallback: true,
  },
  {
    key: 'dining',
    name: 'Disney World Dining & Snacks',
    envKeys: ['PINTEREST_BOARD_DINING'],
  },
  {
    key: 'resorts',
    name: 'Disney World Resorts & Hotels',
    envKeys: ['PINTEREST_BOARD_RESORTS'],
  },
  {
    key: 'rides',
    name: 'Disney World Rides & Park Strategies',
    envKeys: ['PINTEREST_BOARD_RIDES'],
  },
  {
    key: 'budget',
    name: 'Disney World on a Budget',
    envKeys: ['PINTEREST_BOARD_BUDGET'],
  },
  {
    key: 'packing',
    name: 'Disney World Packing & Family Tips',
    envKeys: ['PINTEREST_BOARD_PACKING'],
  },
]);

function normalizeBoardName(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function boardIdFromEnv(board, env = process.env) {
  for (const key of board.envKeys) {
    const value = String(env[key] || '').trim();
    if (value) return value;
  }
  return null;
}

function planningBoardId(env = process.env) {
  const planning = PINTEREST_BOARDS.find((b) => b.key === 'planning');
  return boardIdFromEnv(planning, env);
}

/**
 * Resolve configured board ids from env without calling the API.
 * @returns {Record<PinterestBoardKey, string|null>}
 */
function configuredBoardIds(env = process.env) {
  /** @type {Record<string, string|null>} */
  const out = {};
  for (const board of PINTEREST_BOARDS) {
    out[board.key] = boardIdFromEnv(board, env);
  }
  return out;
}

/**
 * Pick the best board key for content (routing only — eligibility is separate).
 * @returns {PinterestBoardKey}
 */
function routePinterestBoardKey(content = {}) {
  const hay = [
    content.slug,
    content.title,
    content.dek,
    content.category,
    content.fb_caption,
    content.pin_title,
    content.pin_description,
    content.caption,
    content.topic,
    content.kind,
    content.path,
  ].filter(Boolean).join(' ').toLowerCase();

  if (/\b(pack|packing|stroller|what to bring|family tip|kids tip|with kids|toddlers?)\b/.test(hay)) {
    return 'packing';
  }
  if (/\b(budget|cheap|save money|discount|freebie|freebies|split stay|cost|affordable|money-saving|money saving)\b/.test(hay)) {
    return 'budget';
  }
  if (/\b(resort|hotel|villa|deluxe|moderate|value resort|swan|dolphin|polyne|grand floridian|contemporary|wilderness lodge|beach club|yacht club|boardwalk|caribbean beach|pop century|art of animation|all-star|fort wilderness|cabin|room type)\b/.test(hay)) {
    return 'resorts';
  }
  if (/\b(dining|restaurant|snack|snacks|mobile order|reservation|table service|quick service|character dining|food|menu|dessert|treat|churro|dole whip|skyliners? dining)\b/.test(hay)
    || content.topic === 'dining'
    || content.path === '/dining') {
    return 'dining';
  }
  if (/\b(ride|rides|attraction|attractions|lightning lane|genie\+|rope drop|standby|single rider|queue|wait time|park hop|park strategy|itinerary|touring plan|early entry)\b/.test(hay)
    || content.topic === 'wait-times'
    || content.path === '/wait-times') {
    return 'rides';
  }
  return 'planning';
}

/**
 * Resolve a concrete board_id for content. Missing specialty boards fall back
 * to Planning Tips (PINTEREST_BOARD_ID / PINTEREST_BOARD_PLANNING).
 */
function resolvePinterestBoardId(content = {}, env = process.env) {
  const key = routePinterestBoardKey(content);
  const ids = configuredBoardIds(env);
  return ids[key] || ids.planning || null;
}

function matchCatalogBoard(apiBoardName) {
  const normalized = normalizeBoardName(apiBoardName);
  return PINTEREST_BOARDS.find((board) => normalizeBoardName(board.name) === normalized) || null;
}

/**
 * Map live Pinterest boards (from API) onto our catalog by exact name.
 * Does not create boards. Returns { matched, unmatchedApi, missingCatalog }.
 */
function matchBoardsByName(apiBoards = []) {
  const matched = [];
  const unmatchedApi = [];
  const seenKeys = new Set();

  for (const row of apiBoards) {
    const name = row?.name || row?.board?.name || '';
    const id = String(row?.id || row?.board?.id || '').trim();
    if (!name || !id) continue;
    const catalog = matchCatalogBoard(name);
    if (!catalog) {
      unmatchedApi.push({ id, name });
      continue;
    }
    matched.push({
      key: catalog.key,
      name: catalog.name,
      id,
      envKeys: catalog.envKeys,
      fallback: Boolean(catalog.fallback),
    });
    seenKeys.add(catalog.key);
  }

  const missingCatalog = PINTEREST_BOARDS
    .filter((board) => !seenKeys.has(board.key))
    .map((board) => ({ key: board.key, name: board.name, envKeys: board.envKeys }));

  return { matched, unmatchedApi, missingCatalog };
}

/**
 * Suggested DigitalOcean env assignments from matched board ids.
 */
function boardEnvSuggestions(matched = []) {
  /** @type {Record<string, string>} */
  const suggestions = {};
  for (const row of matched) {
    const primary = row.envKeys[0];
    suggestions[primary] = row.id;
    if (row.key === 'planning' && !suggestions.PINTEREST_BOARD_ID) {
      suggestions.PINTEREST_BOARD_ID = row.id;
    }
  }
  return suggestions;
}

module.exports = {
  PINTEREST_BOARDS,
  PINTEREST_PROFILE_URL,
  PINTEREST_PROFILE_USERNAME,
  boardEnvSuggestions,
  boardIdFromEnv,
  configuredBoardIds,
  matchBoardsByName,
  matchCatalogBoard,
  normalizeBoardName,
  planningBoardId,
  resolvePinterestBoardId,
  routePinterestBoardKey,
};
