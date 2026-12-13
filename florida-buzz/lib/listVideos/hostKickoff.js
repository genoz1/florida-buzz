'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const PENDING = path.join(__dirname, 'pending-run.json');
const ROOT = path.join(__dirname, '..', '..');

function readPending() {
  if (!fs.existsSync(PENDING)) return null;
  try {
    const run = JSON.parse(fs.readFileSync(PENDING, 'utf8'));
    if (!run || run.generate !== true) return null;
    if (run.id !== 'everest-sample-2026-12-13' && run.id !== 'everest-voice-mux-2026-12-13') return null;
    if (typeof run.statusPath !== 'string' || !run.statusPath.startsWith('/internal/list-video-status-')) return null;
    if (typeof run.script !== 'string' || !run.script.startsWith('scripts/') || run.script.includes('..')) return null;
    return run;
  } catch {
    return null;
  }
}

function outDir(run) {
  return process.env.LIST_VIDEO_OUT_DIR || run.outDir || '/tmp/fb-everest-sample';
}

function mount(app) {
  const run = readPending();
  if (!run) return;
  const statusFile = path.join(outDir(run), 'status.json');
  app.get(run.statusPath, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    if (!fs.existsSync(statusFile)) {
      return res.status(200).json({ ok: true, phase: 'waiting', id: run.id });
    }
    res.status(200).json(JSON.parse(fs.readFileSync(statusFile, 'utf8')));
  });
  app.get(`${run.statusPath}.mp4`, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Robots-Tag', 'noindex, nofollow');
    const master = path.join(outDir(run), 'everest-sample.mp4');
    if (!fs.existsSync(master)) return res.status(404).type('text/plain').send('not ready');
    res.set('Content-Type', 'video/mp4');
    fs.createReadStream(master).pipe(res);
  });
}

function maybeStart(env = process.env) {
  const run = readPending();
  if (!run) return { started: false, reason: 'no pending run' };
  if (run.script !== 'scripts/everest-voice-mux.js' && !env.FAL_KEY) {
    return { started: false, reason: 'FAL_KEY missing' };
  }
  const dir = outDir(run);
  const lock = path.join(dir, 'lock');
  const statusFile = path.join(dir, 'status.json');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(lock)) {
    let failed = false;
    if (fs.existsSync(statusFile)) {
      try {
        failed = JSON.parse(fs.readFileSync(statusFile, 'utf8')).phase === 'failed';
      } catch {
        failed = false;
      }
    }
    if (!failed) return { started: false, reason: 'already running' };
    fs.unlinkSync(lock);
  }
  fs.writeFileSync(lock, String(process.pid));
  fs.writeFileSync(statusFile, JSON.stringify({ ok: true, phase: 'starting', id: run.id }, null, 2));
  const log = fs.openSync(path.join(dir, 'run.log'), 'a');
  const child = spawn(process.execPath, [path.join(ROOT, run.script), '--generate'], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...env, LIST_VIDEO_OUT_DIR: dir },
  });
  child.unref();
  return { started: true, pid: child.pid };
}

module.exports = { mount, maybeStart, readPending };
