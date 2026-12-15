'use strict';
/**
 * Turns raw measurements into findings. Each finding: { id, level, p }
 *   level: 'bad' | 'warn' | 'info' | 'ok'
 *   p:     values the UI puts into the localized text
 * Order inside the same level = how likely it is to be the real cause of lag.
 */

const CH24 = [1, 6, 11];
const CH5 = [36, 40, 44, 48, 149, 153, 157, 161];

function congestion(link, neighbors) {
  if (!link?.channel) return null;
  const others = neighbors.filter((n) => n.channel && !n.self && n.bssid !== link.bssid && (n.rssi == null || n.rssi > -82));
  const is24 = link.band === '2.4';
  const overlap = (a, b) => (is24 ? Math.abs(a - b) < 5 : a === b);
  const sameBand = others.filter((n) => (n.band || (n.channel <= 14 ? '2.4' : '5')) === (is24 ? '2.4' : '5'));
  const count = sameBand.filter((n) => overlap(n.channel, link.channel)).length;
  const score = (ch) => sameBand.filter((n) => overlap(n.channel, ch)).reduce((s, n) => s + (n.rssi != null ? Math.max(1, (n.rssi + 100) / 10) : 3), 0);
  const options = is24 ? CH24 : CH5;
  const best = [...options].sort((a, b) => score(a) - score(b))[0];
  return { count, best, total: sameBand.length };
}

function diagnose(R) {
  const F = [];
  const add = (id, level, p = {}) => F.push({ id, level, p });
  const w = R.wifi || {};
  const link = w.link;
  const r = R.router, net = R.internet, sp = R.speed || {}, tr = R.traffic || {}, d = R.dns || {};

  if (!link && !R.gateway) add('offline', 'bad');

  // 1. Wi-Fi radio
  if (link) {
    if (link.rssi != null && link.rssi <= -75) add('signal', 'bad', { dbm: link.rssi, pct: link.signalPct });
    else if (link.rssi != null && link.rssi <= -67) add('signal', 'warn', { dbm: link.rssi, pct: link.signalPct });

    const c = congestion(link, w.neighbors || []);
    if (c) {
      const limit = link.band === '2.4' ? [6, 3] : [5, 3];
      if (c.count >= limit[0]) add('congestion', 'bad', { ch: link.channel, n: c.count, best: c.best, band: link.band });
      else if (c.count >= limit[1]) add('congestion', 'warn', { ch: link.channel, n: c.count, best: c.best, band: link.band });
    }

    if (link.band === '2.4') {
      const five = (w.neighbors || []).find((n) => n.band === '5' && n.ssid && link.ssid && (n.ssid === link.ssid || n.ssid.toLowerCase().includes(String(link.ssid).toLowerCase().slice(0, 6))));
      add('band24', 'warn', { ssid5: five?.ssid || '' });
    }

    if (link.rxRate != null && link.rxRate < 40) add('linkrate', 'warn', { rate: link.rxRate });
    if (link.radio && /802\.11\s?[bgn]\b/i.test(link.radio) && !/a[cx]|be/i.test(link.radio)) add('oldwifi', 'info', { radio: link.radio });
  }

  // 2. PC <-> router
  let routerBad = false;
  if (r && r.avg != null) {
    if (r.loss >= 3 || r.avg > 30 || r.jitter > 20) { add('router', 'bad', { avg: r.avg, jit: r.jitter, loss: r.loss }); routerBad = true; }
    else if (r.loss > 0 || r.avg > 12 || r.jitter > 8) add('router', 'warn', { avg: r.avg, jit: r.jitter, loss: r.loss });
  } else if (R.gateway) add('routerquiet', 'info', { ip: R.gateway });

  // 3. Bufferbloat (latency when the line is busy)
  const idle = net?.median ?? net?.avg;
  if (sp.loadedLatency != null && idle != null) {
    const delta = sp.loadedLatency - idle;
    if (delta >= 150) add('bufferbloat', 'bad', { idle, loaded: sp.loadedLatency });
    else if (delta >= 60) add('bufferbloat', 'warn', { idle, loaded: sp.loadedLatency });
  }

  // 4. Something on this PC is using the network
  const bg = (tr.downMbps || 0) + (tr.upMbps || 0);
  const named = (tr.procs || []).filter((p) => p.kind && p.kind !== 'vpn');
  const busy = (tr.procs || []).filter((p) => p.bytes > 0 || p.conns >= 3);
  const apps = (named.length ? named : busy).slice(0, 4).map((p) => p.name);
  if (bg >= 3) add('background', 'bad', { mbps: bg, apps });
  else if (bg >= 1) add('background', 'warn', { mbps: bg, apps });
  else if (named.length) add('hogs', 'info', { apps: named.slice(0, 5).map((p) => p.name) });

  // 5. Beyond the router
  if (net && net.avg != null && !routerBad) {
    const extra = net.avg - (r?.avg || 0);
    if (net.loss >= 3 || extra > 90) add('isp', 'bad', { avg: net.avg, loss: net.loss, jit: net.jitter });
    else if (extra > 50 || net.jitter > 20) add('isp', 'warn', { avg: net.avg, loss: net.loss, jit: net.jitter });
  } else if (!net && R.gateway) add('nointernet', 'bad', { routerDown: !r });

  // 6. DNS
  if (d.failed >= 3) add('dnsfail', 'bad', { server: d.server || '' });
  else if (d.system != null && d.system >= 60 && (d.cloudflare == null || d.cloudflare < d.system - 25)) add('dns', d.system >= 150 ? 'bad' : 'warn', { ms: d.system, cf: d.cloudflare });

  // 7. Speed
  if (sp.down == null && !sp.skipped) add('speedfail', 'warn');
  else if (sp.down != null && sp.down < 10) add('slow', 'warn', { down: sp.down, up: sp.up });

  if (R.vpn) add('vpn', 'info', { name: R.vpn });
  if (!link && R.gateway) add('cable', 'ok');
  if (w.locationBlocked) add('nolocation', 'info');

  const rank = { bad: 0, warn: 1, info: 2, ok: 3 };
  F.sort((a, b) => rank[a.level] - rank[b.level]);
  if (F.some((f) => f.id === 'background' && f.level === 'bad')) {
    for (const f of F) if (['router', 'bufferbloat', 'isp', 'nointernet', 'dns', 'dnsfail', 'speedfail', 'slow'].includes(f.id)) { f.p.byBg = true; if (f.level === 'bad') f.level = 'warn'; }
    F.sort((a, b) => rank[a.level] - rank[b.level]);
  }
  // Heavy background traffic inflates router latency and bufferbloat, so it is the root cause to fix first.
  const bgi = F.findIndex((f) => f.id === 'background' && f.level === 'bad');
  if (bgi > 0) F.unshift(F.splice(bgi, 1)[0]);
  if (!F.some((f) => f.level === 'bad' || f.level === 'warn')) F.unshift({ id: 'healthy', level: 'ok', p: {} });
  return F;
}

module.exports = { diagnose, congestion };
