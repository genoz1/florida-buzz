'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { processRole, runsHeavySchedules, runsLightSchedules, defersHeavyMedia } = require('../lib/processRole');
const { createScheduledRunner } = require('../lib/scheduledRun');
const { dueJobs, due, slotLedgerKey } = require('../scripts/job-dispatcher');
const { logAiUsage } = require('../lib/aiUsage');
const { snapshot } = require('../lib/resourceMonitor');

test('default process role keeps current all-in-one scheduling', () => {
  assert.equal(processRole({}), 'all');
  assert.equal(runsHeavySchedules({}), true);
  assert.equal(runsLightSchedules({}), true);
  assert.equal(defersHeavyMedia({ FB_PROCESS_ROLE: 'web' }), true);
  assert.equal(runsHeavySchedules({ FB_PROCESS_ROLE: 'web' }), false);
  assert.equal(runsLightSchedules({ FB_PROCESS_ROLE: 'web' }), true);
});

test('heavy scheduled jobs run one at a time', async () => {
  const started = [];
  const callbacks = [];
  const exec = (command, options, cb) => {
    started.push(command);
    callbacks.push(cb);
  };
  const logger = { log() {}, warn() {}, error() {} };
  const { runScheduledCommand } = createScheduledRunner({ cwd: '/app', exec, logger });

  assert.equal(runScheduledCommand('automate', 'node scripts/automate.js', { heavy: true }), true);
  assert.equal(runScheduledCommand('guides', 'node scripts/generate-guide.js', { heavy: true }), true);
  assert.deepEqual(started, ['node scripts/automate.js']);
  callbacks[0](null, '', '');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, ['node scripts/automate.js', 'node scripts/generate-guide.js']);
  callbacks[1](null, '', '');
});

test('dispatcher marks morning article slot due inside the catch-up window', () => {
  const env = {
    AI_CONTENT_SCHEDULES_ENABLED: 'true',
    OPENAI_API_KEY: 'configured',
    PODCASTS_ENABLED: 'false',
    PODCASTS_WEEKLY_CRON_ENABLED: 'false',
  };
  // 6:10am Eastern on 22 Dec 2026 = 11:10 UTC
  const jobs = dueJobs(new Date('2026-12-22T11:10:00.000Z'), env);
  assert.equal(jobs.some((job) => job.name === 'article-automation' && job.slotHour === 6), true);
  assert.equal(due(6, 10, 6, 0, 50), true);
  assert.equal(due(8, 0, 6, 0, 50), false);
  const key = slotLedgerKey({ name: 'article-automation', slotHour: 6, slotMinute: 0 }, new Date('2026-12-22T11:10:00.000Z'));
  assert.equal(key, 'article-automation:2026-12-22T06:00');
});

test('AI usage logger records workflow and tokens without throwing', () => {
  const lines = [];
  const payload = logAiUsage({
    kind: 'text',
    model: 'gpt-5.6-terra',
    usage: { input_tokens: 11, output_tokens: 7, total_tokens: 18 },
    logger: { log: (line) => lines.push(line) },
    env: { FB_AI_WORKFLOW: 'article-automation' },
  });
  assert.equal(payload.workflow, 'article-automation');
  assert.equal(payload.inputTokens, 11);
  assert.match(lines[0], /\[ai-usage\]/);
});

test('resource snapshot reports megabytes', () => {
  const snap = snapshot({ event: 'test' });
  assert.equal(typeof snap.rssMb, 'number');
  assert.ok(snap.rssMb > 0);
});
