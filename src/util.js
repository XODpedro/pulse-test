'use strict';
const { execFile } = require('child_process');
const net = require('net');

/** Run a command and resolve with its stdout as text ('' on failure). Never throws. */
function run(cmd, args = [], { timeout = 15000, encoding = 'utf8' } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const out = Buffer.concat([stdout || Buffer.alloc(0), err && stderr ? stderr : Buffer.alloc(0)]);
      resolve(out.toString(encoding));
    });
  });
}

/**
 * TCP "ping": time to complete (or be refused by) a TCP handshake.
 * A refused connection still proves the host answered, so it counts as a reply.
 * Works without admin rights on every OS.
 */
function tcpPing(host, port, timeout = 1500) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const s = net.connect({ host, port });
    let done = false;
    const fin = (ok) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(ok ? Number(process.hrtime.bigint() - t0) / 1e6 : null);
    };
    s.setTimeout(timeout, () => fin(false));
    s.once('connect', () => fin(true));
    s.once('error', (e) => fin(e.code === 'ECONNREFUSED' || e.code === 'ECONNRESET'));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function stats(samples) {
  const ok = samples.filter((v) => v != null);
  const loss = samples.length ? (1 - ok.length / samples.length) * 100 : 100;
  if (!ok.length) return { avg: null, min: null, max: null, jitter: null, loss, n: samples.length };
  const avg = ok.reduce((a, b) => a + b, 0) / ok.length;
  let jit = 0;
  for (let i = 1; i < ok.length; i++) jit += Math.abs(ok[i] - ok[i - 1]);
  const sorted = [...ok].sort((a, b) => a - b);
  return {
    avg,
    median: sorted[Math.floor(sorted.length / 2)],
    min: sorted[0],
    max: sorted[sorted.length - 1],
    jitter: ok.length > 1 ? jit / (ok.length - 1) : 0,
    loss,
    n: samples.length,
  };
}

const median = (a) => {
  const s = a.filter((v) => v != null).sort((x, y) => x - y);
  return s.length ? s[Math.floor(s.length / 2)] : null;
};

module.exports = { run, tcpPing, sleep, stats, median };
