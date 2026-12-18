'use strict';
// Where an IP address is, and which network owns it. Free lookup services, no keys,
// tried in order; answers are cached for the session. Router locations are rough:
// many are registered at their owner's head office.
const https = require('https');

const cache = new Map();
let active = 0;
const queue = [];
const slot = () => new Promise((r) => { if (active < 4) { active++; r(); } else queue.push(r); });
const free = () => { const n = queue.shift(); if (n) n(); else active--; };

function getJson(url, timeout = 4500) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'PulseTest (+https://github.com/XODpedro/pulse-test)', Accept: 'application/json' }, timeout }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
      const parts = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size < 200_000) parts.push(c); });
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

const num = (v) => (typeof v === 'number' && isFinite(v) ? v : typeof v === 'string' && v.trim() && isFinite(+v) ? +v : null);
const asnNum = (v) => { const m = String(v ?? '').match(/\d+/); return m ? +m[0] : null; };

const PROVIDERS = [
  {
    name: 'ipwho.is',
    url: (ip) => `https://ipwho.is/${ip || ''}`,
    map: (j) => (j && j.success !== false ? { lat: num(j.latitude), lon: num(j.longitude), city: j.city || null, country: j.country || null, cc: j.country_code || null, asn: asnNum(j.connection && j.connection.asn), org: (j.connection && (j.connection.isp || j.connection.org)) || null, ip: j.ip } : null),
  },
  {
    name: 'ipapi.co',
    url: (ip) => `https://ipapi.co/${ip ? ip + '/' : ''}json/`,
    map: (j) => (j && !j.error ? { lat: num(j.latitude), lon: num(j.longitude), city: j.city || null, country: j.country_name || null, cc: j.country_code || null, asn: asnNum(j.asn), org: j.org || null, ip: j.ip } : null),
  },
  {
    name: 'freeipapi.com',
    url: (ip) => `https://freeipapi.com/api/json/${ip || ''}`,
    map: (j) => (j && j.latitude != null ? { lat: num(j.latitude), lon: num(j.longitude), city: j.cityName || null, country: j.countryName || null, cc: j.countryCode || null, asn: asnNum(j.asn), org: j.asnOrganization || null, ip: j.ipAddress } : null),
  },
];

/** Location of ip (or of this computer's public address when ip is null). */
async function locate(ip) {
  const key = ip || 'self';
  if (cache.has(key)) return cache.get(key);
  const p = (async () => {
    await slot();
    try {
      for (const pr of PROVIDERS) {
        try {
          const g = pr.map(await getJson(pr.url(ip)));
          if (g && g.lat != null && g.lon != null && !(g.lat === 0 && g.lon === 0)) return { ...g, source: pr.name };
        } catch {}
      }
      return null;
    } finally { free(); }
  })();
  cache.set(key, p);
  const r = await p;
  if (!r) cache.delete(key);
  return r;
}

module.exports = { locate, PROVIDERS };
