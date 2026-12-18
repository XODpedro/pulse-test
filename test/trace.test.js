'use strict';
const assert = require('assert');
const { parseTraceLine: P, analyse, km } = require('../src/net/trace');

// Windows, Portuguese
const pt = `
Rastreio da rota para 3.120.0.1 sobre um máximo de 30 saltos

  1    <1 ms    <1 ms    <1 ms  192.168.1.254
  2     4 ms     3 ms     3 ms  10.137.0.1
  3     *        *        *     Pedido excedeu o tempo limite.
  4    13 ms    12 ms    14 ms  195.8.10.1
 12    48 ms    47 ms    49 ms  3.120.0.1

Rastreio concluído.`.split('\n').map((l) => P(l, 'win32')).filter(Boolean);
assert.deepStrictEqual(pt.map((h) => h.n), [1, 2, 3, 4, 12]);
assert.strictEqual(pt[0].ip, '192.168.1.254'); assert.deepStrictEqual(pt[0].times, [0.5, 0.5, 0.5]);
assert.strictEqual(pt[2].ip, null); assert.deepStrictEqual(pt[2].times, [null, null, null]);
assert.strictEqual(pt[4].ip, '3.120.0.1'); assert.deepStrictEqual(pt[4].times, [48, 47, 49]);
// header lines must not become hops
assert.strictEqual(P('Rastreio da rota para 3.120.0.1 sobre um máximo de 30 saltos', 'win32'), null);
assert.strictEqual(P('over a maximum of 30 hops:', 'win32'), null);
// English with a name
assert.strictEqual(P('  5    20 ms    21 ms    19 ms  ae1.lis.example.net [62.28.1.1]', 'win32').ip, '62.28.1.1');

// macOS / Linux traceroute
const mac = P(' 4  62.28.1.1  9.812 ms  9.701 ms', 'darwin');
assert.strictEqual(mac.ip, '62.28.1.1'); assert.deepStrictEqual(mac.times, [9.812, 9.701]);
assert.deepStrictEqual(P(' 7  * *', 'darwin'), { n: 7, ip: null, times: [null, null] });
// tracepath
assert.strictEqual(P(' 3:  10.0.0.1                                             12.345ms', 'linux').ip, '10.0.0.1');
assert.strictEqual(P(' 1?: [LOCALHOST]                      pmtu 1500', 'linux'), null);

// Distance: Funchal -> Lisbon about 970 km
const d = km({ lat: 32.65, lon: -16.91 }, { lat: 38.72, lon: -9.14 });
assert.ok(d > 900 && d < 1050, d);

// Analysis: a slow-to-answer router (icmpOnly) must not be blamed; a real jump must be.
const you = { lat: 32.65, lon: -16.91, asn: 3243 };
const hops = [
  { n: 1, ip: '192.168.1.254', ms: 2, loss: 0, geo: { ...you, private: true } },
  { n: 2, ip: '85.0.0.1', ms: 6, loss: 0, geo: { lat: 32.65, lon: -16.91, asn: 3243 } },
  { n: 3, ip: '85.0.0.2', ms: 80, loss: 0, geo: { lat: 38.72, lon: -9.14, asn: 3243 } },   // late answers only
  { n: 4, ip: '85.0.0.3', ms: 18, loss: 0, geo: { lat: 38.72, lon: -9.14, asn: 3243 } },   // Lisbon: +12 ms, ~10 is distance
  { n: 5, ip: '3.0.0.1', ms: 75, loss: 0, geo: { lat: 50.11, lon: 8.68, asn: 16509 } },    // Frankfurt: +57 ms, ~23 is distance
  { n: 6, ip: '3.0.0.2', ms: 76, loss: 0, geo: { lat: 50.11, lon: 8.68, asn: 16509 }, destination: true },
];
const a = analyse(hops, you);
assert.strictEqual(hops[2].icmpOnly, true);
assert.strictEqual(a.worst.n, 5, 'the Lisbon -> Frankfurt stretch is the slow one');
assert.strictEqual(hops[1].zone, 'isp'); assert.strictEqual(hops[4].zone, 'dest'); assert.strictEqual(hops[0].zone, 'home');
assert.ok(a.physicsMs > 25 && a.physicsMs < 40, a.physicsMs);
console.log('trace OK');

// Real route from Madeira: private addresses inside the provider must not count as "home",
// and the submarine cable to the mainland is distance, not lag.
{
  const { analyse } = require('../src/net/trace');
  const you = { lat: 32.65, lon: -16.91 };
  const G = (lat, lon, asn) => ({ lat, lon, asn });
  const hops = [
    { n: 1, ip: '192.168.1.1', ms: 0.5, loss: 0, geo: { ...you, private: true } },
    { n: 2, ip: '83.223.168.1', ms: 3, loss: 0, geo: G(32.65, -16.91, 2860) },
    { n: 4, ip: '213.190.192.105', ms: 4, loss: 0, geo: G(32.65, -16.91, 2860) },
    { n: 5, ip: '10.255.191.194', ms: 5, loss: 0, inner: true, geo: null },
    { n: 6, ip: '10.255.48.74', ms: 18, loss: 0, inner: true, geo: null },
    { n: 15, ip: '35.71.105.125', ms: 52, loss: 0, geo: G(50.11, 8.68, 16509), destination: true },
  ];
  const a = analyse(hops, you);
  assert.strictEqual(hops[4].zone, 'isp', 'private hop after public ones belongs to the provider');
  assert.strictEqual(hops[4].excess, null, 'unplaced hops are not blamed');
  assert.strictEqual(a.worst, null, 'Madeira -> Frankfurt in 52 ms is just distance');
  console.log('madeira OK');
}

// A router "in Ottawa" that answers in 30 ms from Madeira can't be in Ottawa.
{
  const { analyse } = require('../src/net/trace');
  const you = { lat: 32.65, lon: -16.91 };
  const hops = [
    { n: 1, ip: '85.0.0.1', ms: 20, loss: 0, geo: { lat: 38.72, lon: -9.14, asn: 1 } },
    { n: 2, ip: '85.0.0.2', ms: 30, loss: 0, geo: { lat: 45.42, lon: -75.69, asn: 2 } },
    { n: 3, ip: '85.0.0.3', ms: 120, loss: 0, geo: { lat: 38.9, lon: -77.03, asn: 3 }, destination: true },
  ];
  analyse(hops, you);
  assert.strictEqual(hops[1].geo.misplaced, true);
  assert.strictEqual(hops[0].geo.misplaced, undefined);
  console.log('misplaced OK');
}
