#!/usr/bin/env node
'use strict';

/**
 * Run one named Florida Buzz job and exit. Used by DigitalOcean job components.
 *
 *   node scripts/run-job.js article-automation
 *   node scripts/run-job.js dining-directory --park magic-kingdom
 */

require('dotenv').config();

const { spawn } = require('child_process');
const path = require('path');
const { getHeavyJob, diningCommand, DINING_PARKS } = require('../lib/jobCatalog');
const { logSnapshot } = require('../lib/resourceMonitor');

function parseArgs(argv) {
  const out = { name: null, park: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--park') out.park = argv[++i];
    else if (!arg.startsWith('-') && !out.name) out.name = arg;
  }
  return out;
}

function runShell(command, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: path.join(__dirname, '..'),
      env,
      stdio: 'inherit',
      shell: true,
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal) reject(new Error(`Job killed by ${signal}`));
      else resolve(code || 0);
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.name) {
    console.error('Usage: node scripts/run-job.js <job-name> [--park slug]');
    process.exit(2);
  }

  let command;
  let workflow = args.name;
  if (args.name === 'dining-directory') {
    const park = args.park;
    if (!park || !DINING_PARKS.includes(park)) {
      console.error(`dining-directory requires --park ${DINING_PARKS.join('|')}`);
      process.exit(2);
    }
    command = diningCommand(park);
    workflow = `dining-directory:${park}`;
  } else {
    const job = getHeavyJob(args.name);
    if (!job?.command) {
      console.error(`Unknown job: ${args.name}`);
      process.exit(2);
    }
    command = job.command;
    workflow = job.workflow || args.name;
  }

  const env = {
    ...process.env,
    FB_PROCESS_ROLE: 'jobs',
    FB_AI_WORKFLOW: workflow,
    FFMPEG_THREADS: process.env.FFMPEG_THREADS || '1',
    UV_THREADPOOL_SIZE: process.env.UV_THREADPOOL_SIZE || '2',
  };

  logSnapshot(console, { event: 'run-job-start', job: args.name, workflow });
  const code = await runShell(command, env);
  logSnapshot(console, { event: 'run-job-end', job: args.name, code });
  process.exit(code);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
