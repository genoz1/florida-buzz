'use strict';

function mb(bytes) {
  return Math.round((Number(bytes) || 0) / (1024 * 1024) * 10) / 10;
}

function snapshot(extra = {}) {
  const mem = process.memoryUsage();
  return {
    rssMb: mb(mem.rss),
    heapUsedMb: mb(mem.heapUsed),
    heapTotalMb: mb(mem.heapTotal),
    externalMb: mb(mem.external),
    arrayBuffersMb: mb(mem.arrayBuffers),
    uptimeSec: Math.round(process.uptime()),
    pid: process.pid,
    ...extra,
  };
}

function logSnapshot(logger = console, extra = {}) {
  logger.log(`[resources] ${JSON.stringify(snapshot(extra))}`);
}

function startResourceMonitor({
  intervalMs = Number(process.env.FB_RESOURCE_LOG_MS || 5 * 60 * 1000),
  logger = console,
  label = 'web',
} = {}) {
  if (String(process.env.FB_RESOURCE_LOG || 'true').toLowerCase() === 'false') {
    return { stop() {} };
  }
  const ms = Number.isFinite(intervalMs) && intervalMs >= 15000 ? intervalMs : 5 * 60 * 1000;
  logSnapshot(logger, { event: 'start', label });
  const timer = setInterval(() => logSnapshot(logger, { event: 'tick', label }), ms);
  timer.unref?.();
  return {
    stop() {
      clearInterval(timer);
    },
  };
}

module.exports = { snapshot, logSnapshot, startResourceMonitor };
