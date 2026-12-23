'use strict';

/**
 * Process role for Florida Buzz.
 *
 * - all  (default): current production behavior — web + every schedule in one process
 * - web: HTTP only, plus lightweight social/newsletter crons. Heavy AI/ffmpeg jobs stay off.
 * - jobs: no HTTP schedules; used by scripts/job-dispatcher.js and scripts/run-job.js
 *
 * Keep the default as `all` until DigitalOcean job components are live. Switching
 * the web service to `web` before those jobs exist would skip publishing.
 */

function processRole(env = process.env) {
  const raw = String(env.FB_PROCESS_ROLE || 'all').trim().toLowerCase();
  if (raw === 'web' || raw === 'jobs' || raw === 'all') return raw;
  return 'all';
}

function runsWebServer(env = process.env) {
  return processRole(env) !== 'jobs';
}

function runsLightSchedules(env = process.env) {
  const role = processRole(env);
  return role === 'all' || role === 'web';
}

function runsHeavySchedules(env = process.env) {
  const role = processRole(env);
  return role === 'all' || role === 'jobs';
}

function runsYoutubeRecovery(env = process.env) {
  // Recovery polling is cheap; spawning ffmpeg is not. Web role still recovers
  // board state, but queueCreateVideo defers the render to the job runner.
  return processRole(env) !== 'jobs' || env.PODCASTS_YOUTUBE_ENABLED === 'true';
}

function defersHeavyMedia(env = process.env) {
  return processRole(env) === 'web';
}

module.exports = {
  processRole,
  runsWebServer,
  runsLightSchedules,
  runsHeavySchedules,
  runsYoutubeRecovery,
  defersHeavyMedia,
};
