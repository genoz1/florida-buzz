const childProcess = require('child_process');
const { logSnapshot } = require('./resourceMonitor');

function createScheduledRunner({ cwd, exec = childProcess.exec, logger = console } = {}) {
  const activeRuns = new Set();
  const heavyQueue = [];
  let heavyActive = null;

  function execCommand(name, command) {
    logSnapshot(logger, { event: 'job-start', job: name });
    return new Promise((resolve) => {
      exec(command, { cwd, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        try {
          if (stdout) logger.log(stdout);
          if (stderr) logger.error(stderr);
          if (err) logger.error(`[schedule] ${name} exited with an error: ${err.message}`);
        } finally {
          // Release the per-name lock before the promise settles so existing
          // scheduler tests can restart the same job in the same tick.
          activeRuns.delete(name);
          logSnapshot(logger, { event: 'job-end', job: name, ok: !err });
          resolve(!err);
        }
      });
    });
  }

  function pumpHeavy() {
    if (heavyActive || heavyQueue.length === 0) return;
    const job = heavyQueue.shift();
    heavyActive = job.name;
    activeRuns.add(job.name);
    execCommand(job.name, job.command).finally(() => {
      activeRuns.delete(job.name);
      heavyActive = null;
      pumpHeavy();
    });
    // execCommand already deletes the name lock; keep heavyActive until the
    // promise settles so the next heavy job cannot start early.
  }

  function isBusy(name) {
    return activeRuns.has(name) || heavyActive === name || heavyQueue.some((job) => job.name === name);
  }

  function runScheduledCommand(name, command, options = {}) {
    if (isBusy(name)) {
      logger.warn(`[schedule] Skipping overlapping ${name} run; the previous run is still active.`);
      return false;
    }
    if (options.heavy) {
      heavyQueue.push({ name, command });
      if (heavyActive || heavyQueue.length > 1) {
        logger.warn(`[schedule] Queued heavy job ${name}; another memory-intensive job is running.`);
      }
      pumpHeavy();
      return true;
    }
    activeRuns.add(name);
    execCommand(name, command).finally(() => {
      activeRuns.delete(name);
    });
    return true;
  }

  return { runScheduledCommand, activeRuns, heavyQueue };
}

module.exports = { createScheduledRunner };
