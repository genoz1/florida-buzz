'use strict';

/**
 * Convert a child_process exit into a dispatcher result.
 * Signal termination reports code=null; treating that as 0 hid crashes.
 */
function childExitResult(code, signal) {
  if (signal) {
    return { ok: false, code: 1, signal: String(signal) };
  }
  if (code === 0) return { ok: true, code: 0, signal: null };
  return { ok: false, code: Number.isInteger(code) ? code : 1, signal: null };
}

function waitForChild(child) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    child.on('error', (err) => finish({ ok: false, code: 1, signal: null, error: err.message }));
    child.on('exit', (code, signal) => finish(childExitResult(code, signal)));
  });
}

module.exports = { childExitResult, waitForChild };
