#!/usr/bin/env node
require('dotenv').config();

/**
 * Verify Pinterest auth and match Disney World Tips Daily boards by name.
 * Prints board names + ids only — never prints access/refresh tokens.
 *
 *   node scripts/list-pinterest-boards.js
 */

const { listBoards, hasRefreshCredentials, resetTokenCacheForTests } = require('../lib/pinterest');
const {
  PINTEREST_BOARDS,
  PINTEREST_PROFILE_URL,
  matchBoardsByName,
  boardEnvSuggestions,
  configuredBoardIds,
} = require('../lib/pinterestBoards');

function maskConfigured() {
  return {
    hasAccessToken: Boolean(process.env.PINTEREST_ACCESS_TOKEN),
    hasRefreshCreds: hasRefreshCredentials(),
    sandbox: process.env.PINTEREST_USE_SANDBOX === 'true',
    configuredBoardIds: configuredBoardIds(),
  };
}

async function main() {
  resetTokenCacheForTests();
  console.log('=== Pinterest board verification (Disney World Tips Daily) ===');
  console.log(`Profile: ${PINTEREST_PROFILE_URL}`);
  console.log('Credentials present (values hidden):', maskConfigured());

  const boards = await listBoards();
  console.log(`\nAPI returned ${boards.length} board(s):`);
  for (const board of boards) {
    console.log(`  - ${board.name}  id=${board.id}  privacy=${board.privacy || 'n/a'}`);
  }

  const { matched, unmatchedApi, missingCatalog } = matchBoardsByName(boards);
  console.log('\nMatched catalog boards:');
  for (const row of matched) {
    console.log(`  ✓ ${row.name} → ${row.id} (${row.envKeys[0]})`);
  }
  if (missingCatalog.length) {
    console.log('\nMissing from API (create in Pinterest UI if needed — do not auto-create):');
    for (const row of missingCatalog) {
      console.log(`  ✗ ${row.name}`);
    }
  }
  if (unmatchedApi.length) {
    console.log('\nOther boards on the account (left alone):');
    for (const row of unmatchedApi) {
      console.log(`  · ${row.name} (${row.id})`);
    }
  }

  const suggestions = boardEnvSuggestions(matched);
  console.log('\nSuggested DigitalOcean env (copy values; do not commit):');
  for (const [key, value] of Object.entries(suggestions)) {
    console.log(`${key}=${value}`);
  }

  // Expected catalog names for ops checklist
  console.log('\nExpected board names:');
  for (const board of PINTEREST_BOARDS) {
    console.log(`  - ${board.name}`);
  }
}

main().catch((err) => {
  console.error('Board verification failed:', err.message);
  process.exit(1);
});
