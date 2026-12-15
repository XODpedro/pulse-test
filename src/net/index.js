'use strict';
const dns = require('dns');
const { tcpPing, sleep, stats, median, run } = require('../util');
const { readWifi } = require('./wifi');
const { gateway, byteCounters, netProcesses, vpn } = require('./system');
const { speedTest } = require('./speed');
const { diagnose } = require('./diagnose');

/** Latency series using TCP handshakes. Picks the first port that answers. */
async function probe(host, ports, count, gap) {
  let port = null;
  for (const p of ports) { if ((await tcpPing(host, p, 1500)) != null) { port = p; break; } }
  if (port == null) return null;
  const s = [];
  for (let i = 0; i < count; i++) {
    s.push(await tcpPing(host, port, 1500));
    if (i === 5 && s.every((v) => v == null)) break; // unreachable: don't wait for the full series
    await sleep(gap);
  }
  return { ...stats(s), port, method: 'tcp' };
}

/** Fallback: the system ping command (numbers only, so the OS language doesn't matter). */
async function sysPing(host, count) {
  const args = process.platform === 'win32' ? ['-n', String(count), '-w', '1000', host]
    : process.platform === 'darwin' ? ['-c', String(count), '-W', '1000', host]
      : ['-c', String(count), '-i', '0.2', '-W', '1', host];
  const out = await run('ping', args, { timeout: count * 1500 + 3000, encoding: 'latin1' });
  const times = [...out.matchAll(/(?:time|tempo|zeit|temps|tiempo|durata|czas|tijd)\s*[=<]\s*([\d.,]+)\s*ms/gi)].map((m) => parseFloat(m[1].replace(',', '.')));
  const replies = times.slice(0, count);
  if (!replies.length) return null;
  const s = replies.concat(Array(Math.max(0, count - replies.length)).fill(null));
  return { ...stats(s), method: 'icmp' };
}

async function resolveTime(server, name) {
  const r = new dns.promises.Resolver({ timeout: 2500, tries: 1 });
  if (server) { try { r.setServers([server]); } catch { return null; } }
  const t = performance.now();
  try { await r.resolve4(name); return performance.now() - t; } catch { return null; }
}

const NAMES = ['example.com', 'wikipedia.org', 'github.com', 'cloudflare.com', 'apple.com', 'microsoft.com', 'amazon.com'];

async function runNetworkTest(progress) {
  const P = (step, state, data) => progress({ step, state, data });
  const R = { platform: process.platform, startedAt: new Date().toISOString() };

  P('wifi', 'run');
  const [wifi, gw] = await Promise.all([readWifi(), gateway()]);
  R.wifi = wifi; R.gateway = gw; R.vpn = vpn();
  P('wifi', 'done', wifi.link ? { rssi: wifi.link.rssi, band: wifi.link.band, channel: wifi.link.channel, ssid: wifi.link.ssid } : { cable: true });

  P('router', 'run');
  R.router = gw ? (await probe(gw, [80, 443, 53], 30, 120)) || (await sysPing(gw, 6)) : null;
  P('router', 'done', R.router ? { avg: R.router.avg, jitter: R.router.jitter, loss: R.router.loss } : null);

  P('internet', 'run');
  const [cf, gg] = await Promise.all([probe('1.1.1.1', [443, 53], 24, 150), probe('8.8.8.8', [443, 53], 24, 150)]);
  const best = [cf, gg].filter(Boolean).sort((a, b) => (a.avg ?? 1e9) - (b.avg ?? 1e9))[0] || (await sysPing('1.1.1.1', 6));
  R.internet = best || null;
  P('internet', 'done', R.internet ? { avg: R.internet.avg, jitter: R.internet.jitter, loss: R.internet.loss } : null);

  P('dns', 'run');
  const sysServer = dns.getServers().find((s) => /^\d+\.\d+\.\d+\.\d+$/.test(s)) || null;
  const sysT = [], cfT = [];
  await Promise.all(NAMES.map(async (n, i) => { sysT[i] = await resolveTime(null, n); cfT[i] = await resolveTime('1.1.1.1', n); }));
  R.dns = { server: sysServer, system: median(sysT), cloudflare: median(cfT), failed: sysT.filter((v) => v == null).length };
  P('dns', 'done', { ms: R.dns.system });

  P('traffic', 'run');
  const t0 = Date.now();
  const a = await byteCounters();
  const ta = Date.now();
  const procsP = netProcesses();
  await sleep(4000);
  const b = await byteCounters();
  const secs = Math.max(1, (Date.now() - t0 - (ta - t0)) / 1000);
  R.traffic = {
    downMbps: a && b ? Math.max(0, (b.rx - a.rx) * 8 / secs / 1e6) : null,
    upMbps: a && b ? Math.max(0, (b.tx - a.tx) * 8 / secs / 1e6) : null,
    procs: await procsP,
  };
  P('traffic', 'done', { down: R.traffic.downMbps, up: R.traffic.upMbps });

  P('speed', 'run');
  try {
    R.speed = await speedTest((live) => P('speed', 'live', live));
  } catch (e) {
    R.speed = { down: null, up: null, error: String(e) };
  }
  P('speed', 'done', { down: R.speed.down, up: R.speed.up });

  R.findings = diagnose(R);
  R.finishedAt = new Date().toISOString();
  return R;
}

module.exports = { runNetworkTest };
