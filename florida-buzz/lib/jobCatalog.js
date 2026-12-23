'use strict';

/**
 * Named jobs for DigitalOcean scheduled components and the in-process dispatcher.
 * Heavy jobs must never overlap; light jobs may stay on the web service.
 */

const HEAVY_JOBS = {
  'article-automation': {
    command: 'node scripts/automate.js',
    workflow: 'article-automation',
  },
  'evergreen-guides': {
    command: 'node scripts/generate-guide.js',
    workflow: 'evergreen-guides',
  },
  'image-repair': {
    command:
      'APPLY_IMAGE_REPAIR=true PRODUCTION_IMAGE_REPAIR_APPROVED=true VERIFY_IMAGE_BYTES=false node scripts/repair-article-images.js',
    workflow: 'image-repair',
  },
  'dining-directory': {
    command: null, // park-specific; dispatcher expands PARK=
    workflow: 'dining-directory',
  },
  'podcast-weekly': {
    command: 'node scripts/podcast-weekly-draft.js',
    workflow: 'podcast-weekly',
  },
  'park-reel-tip': {
    command: 'FB_PARK_REEL_MODE=tip node scripts/facebook-park-reel.js',
    workflow: 'park-reel',
  },
  'park-reel-news': {
    command: 'FB_PARK_REEL_MODE=disney-news node scripts/facebook-park-reel.js',
    workflow: 'park-reel',
  },
  'youtube-recover': {
    command: 'node scripts/podcast-youtube-recover.js --recover',
    workflow: 'youtube-recover',
  },
};

const DINING_PARKS = ['magic-kingdom', 'epcot', 'hollywood-studios', 'animal-kingdom', 'resorts'];

function diningCommand(park) {
  return `PARK=${park} node scripts/generate-dining-directory.js`;
}

function getHeavyJob(name) {
  return HEAVY_JOBS[name] || null;
}

module.exports = { HEAVY_JOBS, DINING_PARKS, diningCommand, getHeavyJob };
