'use strict';
/**
 * Throughput test against Cloudflare's public speed endpoints (the same ones speed.cloudflare.com uses).
 * While downloading we keep measuring latency to spot bufferbloat.
 */
const https = require('https');
const crypto = require('crypto');
const { tcpPing, median, sleep } = require('../util');

const HOST = 'speed.cloudflare.com';
let agent = null;

function meter() {
  const pts = [];
  let total = 0;
  const t0 = Date.now();
  return {
    add(n) { total += n; },
    tick() { pts.push([Date.now() - t0, total]); },
    mbps(skipMs = 1500) {
      const a = pts.find((p) => p[0] >= skipMs) || pts[0];
      const b = pts[pts.length - 1];
      if (!a || !b || b[0] <= a[0]) return null;
      return ((b[1] - a[1]) * 8) / ((b[0] - a[0]) / 1000) / 1e6;
    },
    get total() { return total; },
  };
}

function downStream(m, until) {
  return new Promise((resolve) => {
    const loop = () => {
      if (Date.now() >= until) return resolve();
      const req = https.get({ host: HOST, path: `/__down?bytes=${50e6}`, agent, headers: { 'User-Agent': 'PulseTest' } }, (res) => {
        res.on('data', (c) => { m.add(c.length); if (Date.now() >= until) req.destroy(); });
        res.on('end', loop);
        res.on('error', () => resolve());
      });
      req.on('error', () => resolve());
      req.on('close', () => { if (Date.now() >= until) resolve(); });
    };
    loop();
  });
}

const CHUNK = crypto.randomBytes(256 * 1024);
function upStream(m, until) {
  return new Promise((resolve) => {
    const loop = () => {
      if (Date.now() >= until) return resolve();
      const size = 25e6;
      const req = https.request({ host: HOST, path: '/__up', method: 'POST', agent, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'User-Agent': 'PulseTest' } }, (res) => { res.resume(); res.on('end', loop); });
      req.on('error', () => resolve());
      let sent = 0;
      const pump = () => {
        while (sent < size) {
          if (Date.now() >= until) { req.destroy(); return resolve(); }
          const n = Math.min(CHUNK.length, size - sent);
          sent += n;
          const ok = req.write(n === CHUNK.length ? CHUNK : CHUNK.subarray(0, n), () => m.add(n));
          if (!ok) return req.once('drain', pump);
        }
        req.end();
      };
      pump();
    };
    loop();
  });
}

async function phase(kind, seconds, streams, onTick) {
  const m = meter();
  const until = Date.now() + seconds * 1000;
  const timer = setInterval(() => { m.tick(); onTick && onTick(m.mbps(800)); }, 250);
  const fn = kind === 'down' ? downStream : upStream;
  agent = new https.Agent({ keepAlive: true, maxSockets: 16 });
  // Hard stop: a stalled socket must never make the test hang.
  await Promise.race([Promise.all(Array.from({ length: streams }, () => fn(m, until))), sleep(seconds * 1000 + 2500)]);
  agent.destroy();
  m.tick();
  clearInterval(timer);
  return m.mbps();
}

async function speedTest(onTick) {
  const loaded = [];
  let probing = true;
  const prober = (async () => {
    await sleep(1200);
    while (probing) { loaded.push(await tcpPing('1.1.1.1', 443, 2000)); await sleep(200); }
  })();
  const down = await phase('down', 8, 6, (v) => onTick && onTick({ down: v }));
  probing = false;
  await prober;
  const up = await phase('up', 7, 4, (v) => onTick && onTick({ up: v }));
  return { down, up, loadedLatency: median(loaded), loadedLoss: loaded.length ? loaded.filter((v) => v == null).length / loaded.length * 100 : null };
}

module.exports = { speedTest };
