'use strict';
// Lag Map: the route to a server, hop by hop. Uses the system traceroute (no admin
// rights), pings every hop in parallel, then places hops on the map and finds the
// stretch of the route where the delay really starts.
const dns = require('dns');
const { spawn } = require('child_process');
const { run, stats, tcpPing } = require('../util');
const { locate } = require('./geo');

const IPV4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;
const isPrivate = (ip) => /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(ip);

/** One line of tracert / traceroute / tracepath output -> { n, ip, times } (any OS language). */
function parseTraceLine(line, platform = process.platform) {
  if (platform === 'linux' && /^\s*\d+\??:/.test(line)) {
    // tracepath: " 3:  10.0.0.1   12.345ms" (also "3?:" and "no reply")
    const m = line.match(/^\s*(\d+)\??:\s+(.*)$/);
    if (!m) return null;
    const ip = (m[2].match(IPV4) || [])[1] || null;
    const t = [...m[2].matchAll(/([\d.]+)\s*ms/g)].map((x) => parseFloat(x[1]));
    if (/localhost|\[LOCALHOST\]|pmtu/i.test(m[2]) && !ip) return null;
    return { n: +m[1], ip, times: t.slice(0, 1) };
  }
  const m = line.match(/^\s*(\d{1,2})\s+(.*)$/);
  if (!m) return null;
  const rest = m[2];
  if (platform === 'win32') {
    // "  2    12 ms    11 ms    <1 ms  85.88.1.1"  /  "  3     *        *        *     Request timed out."
    const times = [...rest.matchAll(/(<?\s*\d+)\s*ms|\*/g)].map((x) => (x[0] === '*' ? null : x[1].includes('<') ? 0.5 : parseFloat(x[1])));
    const ip = (rest.match(/(\d{1,3}(?:\.\d{1,3}){3})\]?\s*$/) || [])[1] || null;
    if (!times.length && !ip) return null;
    return { n: +m[1], ip, times: times.slice(0, 3) };
  }
  // macOS / Linux traceroute -n: " 4  62.28.1.1  9.812 ms  9.701 ms *"
  const ip = (rest.match(IPV4) || [])[1] || null;
  const times = [...rest.matchAll(/([\d.]+)\s*ms|\*/g)].map((x) => (x[0] === '*' ? null : parseFloat(x[1])));
  return { n: +m[1], ip, times: times.slice(0, 3) };
}

function traceCommand(ip, platform = process.platform) {
  if (platform === 'win32') return [['tracert', ['-d', '-h', '30', '-w', '900', ip]]];
  if (platform === 'darwin') return [['/usr/sbin/traceroute', ['-n', '-q', '2', '-w', '1', '-m', '30', ip]]];
  return [['traceroute', ['-n', '-q', '2', '-w', '1', '-m', '30', ip]], ['tracepath', ['-n', '-m', '30', ip]]];
}

/** Run the route discovery, reporting each hop as it appears. */
function discover(ip, onHop) {
  const cmds = traceCommand(ip);
  return new Promise((resolve) => {
    const tryCmd = (k) => {
      if (k >= cmds.length) return resolve({ hops: [], error: 'no-traceroute' });
      const [cmd, args] = cmds[k];
      const hops = new Map();
      let buf = '', started = false;
      let p;
      try { p = spawn(cmd, args, { windowsHide: true }); } catch { return tryCmd(k + 1); }
      const timer = setTimeout(() => p.kill(), 75_000);
      const take = (text) => {
        buf += text;
        const lines = buf.split(/\r?\n/); buf = lines.pop();
        for (const l of lines) {
          const h = parseTraceLine(l);
          if (!h || h.n < 1 || h.n > 40) continue;
          started = true;
          const prev = hops.get(h.n);
          if (prev && prev.ip && !h.ip) continue;
          hops.set(h.n, h);
          onHop && onHop(h);
          if (h.ip === ip) { p.kill(); }
        }
      };
      p.stdout.on('data', (d) => take(d.toString('latin1')));
      p.on('error', () => { clearTimeout(timer); if (!started) tryCmd(k + 1); });
      p.on('close', () => {
        clearTimeout(timer);
        if (buf) take('\n');
        if (!started) return tryCmd(k + 1);
        // Trim the run of silent hops at the end (the destination ignores traceroute).
        const list = [...hops.values()].sort((a, b) => a.n - b.n);
        while (list.length && !list[list.length - 1].ip) list.pop();
        resolve({ hops: list });
      });
    };
    tryCmd(0);
  });
}

/** count system pings to one address; returns the raw samples (null = lost). */
async function pingSeries(ip, count) {
  const win = process.platform === 'win32';
  const args = win ? ['-n', String(count), '-w', '1000', ip]
    : process.platform === 'darwin' ? ['-c', String(count), '-i', '0.5', '-W', '1000', ip]
      : ['-c', String(count), '-i', '0.5', '-W', '1', ip];
  const out = await run('ping', args, { timeout: count * 1300 + 4000, encoding: 'latin1' });
  const times = [...out.matchAll(/(?:time|tempo|zeit|temps|tiempo|durata|czas|tijd|tid|aika|čas)\s*[=<]\s*([\d.,]+)\s*ms/gi)].map((m) => parseFloat(m[1].replace(',', '.')));
  const got = times.slice(0, count);
  return got.concat(Array(Math.max(0, count - got.length)).fill(null));
}

const toRad = (d) => (d * Math.PI) / 180;
function km(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null;
  const dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Round trip that light in fibre needs for a straight-line distance (about 1 ms per 100 km). */
const fibreMs = (d) => (d == null ? null : d / 100);
/** What a normal route needs: cables are never straight (about 1.5x) plus a little switching time. */
const normalMs = (d) => (d == null ? null : d ? (d * 1.5) / 100 + 1 : 0);

/**
 * Work out where the lag starts. A slow or lossy hop only matters if the rest of the
 * route stays slow or lossy after it; otherwise that router just answers pings late.
 */
function analyse(hops, you) {
  const pts = hops.filter((h) => h.ip && h.ms != null);
  // "Real" latency at each hop = the lowest latency seen at it or anywhere after it.
  for (let i = pts.length - 1, low = Infinity, lowLoss = Infinity; i >= 0; i--) {
    low = Math.min(low, pts[i].ms); pts[i].real = low;
    lowLoss = Math.min(lowLoss, pts[i].loss ?? 0); pts[i].realLoss = lowLoss;
    pts[i].icmpOnly = pts[i].ms - low > 15; // slow to answer pings, traffic itself is fine
  }
  // Delay beyond what the distance explains, measured between stops whose place is known.
  // Stops with no known place (private addresses inside the provider, failed lookups)
  // pass their time on to the next known stop instead of being blamed for it.
  // A location is impossible if the router answered faster than light could get there
  // and back (registered at a head office far away, for example). Don't use it.
  for (const h of pts) {
    if (h.geo && !h.geo.private && h.geo.lat != null && you && you.lat != null) {
      const d = km(you, h.geo);
      if (d != null && h.real != null && h.real < fibreMs(d) * 0.9) h.geo = { ...h.geo, lat: null, lon: null, misplaced: true };
    }
  }
  let prevReal = 0, last = { real: 0, geo: you };
  for (const h of pts) {
    h.added = Math.max(0, h.real - prevReal);
    prevReal = h.real;
    const placed = h.geo && h.geo.lat != null;
    if (!placed) { h.km = null; h.expected = null; h.excess = null; continue; }
    h.km = km(last.geo, h.geo) ?? 0;
    h.expected = normalMs(h.km);
    h.excess = Math.max(0, (h.real - last.real) - h.expected);
    last = h;
  }
  const dest = pts[pts.length - 1] || null;
  // Who owns each hop.
  const firstPublic = pts.find((h) => !isPrivate(h.ip));
  const ispAsn = firstPublic && firstPublic.geo ? firstPublic.geo.asn : null;
  const destAsn = dest && dest.geo ? dest.geo.asn : null;
  for (const h of pts) {
    if (h.inner) { h.zone = 'isp'; continue; }
    h.zone = isPrivate(h.ip) ? 'home' : h.geo && h.geo.asn && h.geo.asn === ispAsn ? 'isp' : h.geo && h.geo.asn && h.geo.asn === destAsn ? 'dest' : 'transit';
  }
  // The single biggest step up that isn't explained by distance.
  // Only blame a stretch when its extra delay is a real share of the total.
  const total = dest && dest.real != null ? dest.real : 0;
  const bar = Math.max(8, total * 0.12);
  let worst = null;
  for (const h of pts) if (h.excess != null && h.excess >= bar && (!worst || h.excess > worst.excess)) worst = h;
  // One lost probe out of 12 is noise; more that persists to the end is real loss.
  const lossStart = pts.find((h) => h.realLoss >= 15);
  const totalKm = dest ? km(you, dest.geo) : null;
  return { dest, worst, lossStart, totalKm, physicsMs: fibreMs(totalKm), ispName: firstPublic && firstPublic.geo ? firstPublic.geo.org : null };
}

/** Sample route for trying the window without a network: PULSE_FAKE_TRACE=1 */
async function fakeRun(progress) {
  const wait = (t) => new Promise((r) => setTimeout(r, t));
  const you = { lat: 32.65, lon: -16.91, city: 'Funchal', cc: 'PT', asn: 3243, org: 'MEO' };
  const G = (lat, lon, city, cc, asn, org) => ({ lat, lon, city, cc, asn, org, source: 'demo' });
  const hops = [
    { n: 1, ip: '192.168.1.254', ms: 3.1, loss: 0, geo: { ...you, private: true } },
    { n: 2, ip: '10.137.0.1', ms: 7.8, loss: 0, geo: { ...you, private: true } },
    { n: 3, ip: '195.8.10.1', ms: 8.4, loss: 0, geo: G(32.65, -16.91, 'Funchal', 'PT', 3243, 'MEO') },
    { n: 4, ip: '195.8.30.17', ms: 61, loss: 0, geo: G(38.72, -9.14, 'Lisbon', 'PT', 3243, 'MEO') },
    { n: 5, ip: '195.8.30.90', ms: 22.6, loss: 0, geo: G(38.72, -9.14, 'Lisbon', 'PT', 3243, 'MEO'), name: 'lis-core-2.meo.pt' },
    { n: 6, ip: null, times: [null, null] },
    { n: 7, ip: '80.81.192.40', ms: 49.5, loss: 0, geo: G(50.11, 8.68, 'Frankfurt', 'DE', 6695, 'DE-CIX') },
    { n: 8, ip: '52.93.8.10', ms: 51.2, loss: 0, geo: G(50.11, 8.68, 'Frankfurt', 'DE', 16509, 'Amazon') },
    { n: 9, ip: '3.120.0.1', ms: 51.8, loss: 0, geo: G(50.11, 8.68, 'Frankfurt am Main', 'DE', 16509, 'Amazon'), destination: true, name: 'dynamodb.eu-central-1.amazonaws.com' },
  ];
  progress({ stage: 'route', ip: '3.120.0.1' });
  for (const h of hops) { await wait(150); progress({ stage: 'hop', hop: { n: h.n, ip: h.ip, times: [h.ms ?? null] } }); }
  progress({ stage: 'measure', count: 8 });
  for (const h of hops.filter((x) => x.ip)) { await wait(120); progress({ stage: 'measured', hop: { n: h.n, ip: h.ip, ms: h.ms, loss: 0 } }); }
  progress({ stage: 'locate' }); await wait(300);
  return { host: 'dynamodb.eu-central-1.amazonaws.com', ip: '3.120.0.1', you, hops, ...analyse(hops, you), at: new Date().toISOString() };
}

/** The whole Lag Map run. progress({ stage, ... }) reports live hops. */
async function lagMap(target, progress = () => {}) {
  if (process.env.PULSE_FAKE_TRACE) return fakeRun(progress);
  const host = String(target || '').trim();
  if (!/^[a-z0-9.-]{1,253}$/i.test(host)) return { error: 'bad-target' };
  let ip = host;
  if (!IPV4.test(host) || host.match(IPV4)[1] !== host) {
    try { ip = (await dns.promises.lookup(host, { family: 4 })).address; } catch { return { error: 'dns', host }; }
  }
  progress({ stage: 'route', ip });
  const youP = locate(null).catch(() => null);
  const found = await discover(ip, (h) => progress({ stage: 'hop', hop: h }));
  if (found.error) return { error: found.error };
  const hops = found.hops;
  if (!hops.length) return { error: 'no-route' };
  if (!hops.some((h) => h.ip === ip)) hops.push({ n: (hops[hops.length - 1]?.n || 0) + 1, ip, times: [], destination: true });
  else hops.find((h) => h.ip === ip).destination = true;

  progress({ stage: 'measure', count: hops.filter((h) => h.ip).length });
  const COUNT = 12;
  await Promise.all(hops.filter((h) => h.ip).map(async (h) => {
    let s = await pingSeries(h.ip, COUNT);
    // Servers often drop some pings on purpose. For the destination, also try real
    // connections (TCP) and keep whichever shows the connection at its best.
    if (h.destination) {
      for (const port of [443, 80]) {
        const t = []; for (let i = 0; i < COUNT; i++) t.push(await tcpPing(h.ip, port, 1500));
        if (!t.some((v) => v != null)) continue;
        const x = stats(s), y = stats(t);
        if (x.median == null || y.loss < x.loss) { s = t; h.method = 'tcp:' + port; }
        break;
      }
    }
    const st = stats(s);
    h.ms = st.median ?? null; h.min = st.min; h.jitter = st.jitter; h.loss = st.loss;
    progress({ stage: 'measured', hop: { n: h.n, ip: h.ip, ms: h.ms, loss: h.loss } });
  }));

  progress({ stage: 'locate' });
  const you = await youP;
  const [geos, names] = await Promise.all([
    Promise.all(hops.map((h) => (h.ip && !isPrivate(h.ip) ? locate(h.ip).catch(() => null) : null))),
    Promise.all(hops.map((h) => (h.ip ? Promise.race([dns.promises.reverse(h.ip).then((n) => n[0]).catch(() => null), new Promise((r) => setTimeout(() => r(null), 2000))]) : null))),
  ]);
  let seenPublic = false;
  hops.forEach((h, i) => {
    h.name = names[i] || null;
    if (h.ip && !isPrivate(h.ip)) seenPublic = true;
    if (h.ip && isPrivate(h.ip) && seenPublic) { h.inner = true; h.geo = null; return; } // provider's own private network
    h.geo = h.ip && isPrivate(h.ip) ? { ...(you || {}), private: true } : geos[i];
  });
  const a = analyse(hops, you);
  return { host, ip, you, hops, ...a, at: new Date().toISOString() };
}

module.exports = { lagMap, parseTraceLine, analyse, km, isPrivate };
