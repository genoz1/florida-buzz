'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PENDING = path.join(__dirname, 'pending-run.json');
const OUT_DIR = process.env.LIST_VIDEO_OUT_DIR || '/tmp/fb-quick-service-list';
const LOCK = path.join(OUT_DIR, 'lock');
const STATUS = path.join(OUT_DIR, 'status.json');

function readPending() {
  if (!fs.existsSync(PENDING)) return null;
  try {
    const run = JSON.parse(fs.readFileSync(PENDING, 'utf8'));
    if (!run || run.id !== 'qs-2026-12-13' || run.generate !== true) return null;
    if (typeof run.statusPath !== 'string' || !run.statusPath.startsWith('/internal/list-video-status-')) return null;
    return run;
  } catch {
    return null;
  }
}

function mount(app) {
  const run = readPending();
  if (!run) return;
  app.get(run.statusPath, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    if (!fs.existsSync(STATUS)) {
      return res.status(200).json({ ok: true, phase: 'waiting', id: run.id });
    }
    res.status(200).json(JSON.parse(fs.readFileSync(STATUS, 'utf8')));
  });
}

function maybeStart(env = process.env) {
  const run = readPending();
  if (!run) return { started: false, reason: 'no pending run' };
  if (!env.FAL_KEY) return { started: false, reason: 'FAL_KEY missing' };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (fs.existsSync(LOCK)) {
    let failed = false;
    if (fs.existsSync(STATUS)) {
      try {
        failed = JSON.parse(fs.readFileSync(STATUS, 'utf8')).phase === 'failed';
      } catch {
        failed = false;
      }
    }
    if (!failed) return { started: false, reason: 'already running' };
    fs.unlinkSync(LOCK);
  }
  fs.writeFileSync(LOCK, String(process.pid));
  fs.writeFileSync(STATUS, JSON.stringify({ ok: true, phase: 'starting', id: run.id }, null, 2));
  const script = path.join(__dirname, '..', '..', 'scripts', 'quick-service-list-video.js');
  const log = fs.openSync(path.join(OUT_DIR, 'run.log'), 'a');
  const child = spawn(process.execPath, [script, '--generate'], {
    detached: true,
    stdio: ['ignore', log, log],
    env,
  });
  child.unref();
  return { started: true, pid: child.pid };
}

module.exports = { mount, maybeStart, readPending };
