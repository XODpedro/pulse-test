'use strict';
/** Gateway, interface byte counters, processes that tend to use the network, VPN detection. */
const os = require('os');
const fs = require('fs');
const { run } = require('../util');

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

async function gateway() {
  if (process.platform === 'win32') {
    const out = await run('route', ['print', '-4', '0.0.0.0'], { encoding: 'latin1' });
    let best = null;
    for (const m of out.matchAll(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d{1,3}(?:\.\d{1,3}){3})\s+(\S+)\s+(\d+)/gm)) {
      const metric = parseInt(m[3], 10);
      if (!best || metric < best.metric) best = { ip: m[1], iface: m[2], metric };
    }
    return best?.ip || null;
  }
  if (process.platform === 'darwin') {
    const out = await run('route', ['-n', 'get', 'default']);
    const ip = out.match(/gateway:\s*(\S+)/)?.[1];
    return ip && IPV4.test(ip) ? ip : null;
  }
  const out = await run('ip', ['route', 'show', 'default']);
  const ip = out.match(/default via (\S+)/)?.[1];
  return ip && IPV4.test(ip) ? ip : null;
}

/** Total bytes in/out across real interfaces. */
async function byteCounters() {
  if (process.platform === 'win32') {
    const out = await run('netstat', ['-e'], { encoding: 'latin1' });
    const m = out.match(/^\D*?(\d{4,})\s+(\d{4,})\s*$/m);
    return m ? { rx: Number(m[1]), tx: Number(m[2]) } : null;
  }
  if (process.platform === 'darwin') {
    const out = await run('netstat', ['-ibn']);
    let rx = 0, tx = 0;
    for (const line of out.split('\n')) {
      const c = line.trim().split(/\s+/);
      if (c.length < 10 || !c[2]?.startsWith('<Link#') || /^(lo|gif|stf|anpi|ap|awdl|llw|bridge)/.test(c[0])) continue;
      rx += Number(c[c.length - 5]) || 0;
      tx += Number(c[c.length - 2]) || 0;
    }
    return { rx, tx };
  }
  try {
    const txt = fs.readFileSync('/proc/net/dev', 'utf8');
    let rx = 0, tx = 0;
    for (const line of txt.split('\n').slice(2)) {
      const [name, rest] = line.split(':');
      if (!rest || name.trim() === 'lo') continue;
      const f = rest.trim().split(/\s+/).map(Number);
      rx += f[0]; tx += f[8];
    }
    return { rx, tx };
  } catch { return null; }
}

/* Apps known to move a lot of data in the background. key = lowercase process name without .exe */
const HOGS = {
  onedrive: 'sync', dropbox: 'sync', googledrivefs: 'sync', megasync: 'sync', icloud: 'sync', icloudservices: 'sync', bird: 'sync', cloudd: 'sync', synologydrive: 'sync', nextcloud: 'sync', pcloud: 'sync',
  steam: 'games', steamservice: 'games', epicgameslauncher: 'games', epicwebhelper: 'games', 'battle.net': 'games', eadesktop: 'games', origin: 'games', upc: 'games', ubisoftconnect: 'games', riotclientservices: 'games', galaxyclient: 'games', xboxapp: 'games', gamingservices: 'games',
  qbittorrent: 'torrent', utorrent: 'torrent', bittorrent: 'torrent', transmission: 'torrent', 'transmission-gtk': 'torrent', 'transmission-qt': 'torrent', deluge: 'torrent', frostwire: 'torrent', vuze: 'torrent', tixati: 'torrent', aria2c: 'torrent',
  zoom: 'call', 'zoom.us': 'call', teams: 'call', 'ms-teams': 'call', webex: 'call', skype: 'call',
  obs64: 'stream', obs: 'stream', streamlabs: 'stream',
  backblaze: 'backup', bzbui: 'backup', crashplanservice: 'backup', idrive: 'backup', arq: 'backup', timemachine: 'backup', backupd: 'backup',
  mousocoreworker: 'update', tiworker: 'update', wuauclt: 'update', softwareupdated: 'update', 'apt-get': 'update', packagekitd: 'update',
  nordvpn: 'vpn', expressvpn: 'vpn', protonvpn: 'vpn', mullvad: 'vpn', openvpn: 'vpn', wireguard: 'vpn',
};
const MAC_DAEMONS = new Set(['bird', 'cloudd', 'backupd', 'softwareupdated']);
const base = (n) => String(n).toLowerCase().replace(/\.exe$/, '').replace(/^.*[\\/]/, '');

/**
 * Processes with network activity.
 * Windows: open TCP connections per process (no per-process byte counters without admin).
 * macOS:   real per-process bytes from nettop.
 * Linux:   open TCP connections per process from ss.
 */
async function netProcesses() {
  const by = new Map();
  const add = (name, conns = 0, bytes = 0) => {
    const k = base(name);
    if (!k) return;
    const e = by.get(k) || { name: k, conns: 0, bytes: 0 };
    e.conns += conns; e.bytes += bytes;
    by.set(k, e);
  };
  try {
    if (process.platform === 'win32') {
      const [tl, ns] = await Promise.all([
        run('tasklist', ['/fo', 'csv', '/nh'], { encoding: 'latin1' }),
        run('netstat', ['-ano', '-p', 'tcp'], { encoding: 'latin1' }),
      ]);
      const pid = new Map();
      const running = new Set();
      for (const line of tl.split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)","(\d+)"/);
        if (m) { pid.set(m[2], m[1]); running.add(base(m[1])); }
      }
      for (const line of ns.split(/\r?\n/)) {
        const c = line.trim().split(/\s+/);
        if (c.length < 5 || !/^ESTAB/i.test(c[3])) continue;
        if (/^(127\.|\[::1\]|0\.0\.0\.0)/.test(c[2])) continue;
        add(pid.get(c[4]) || '', 1);
      }
      for (const r of running) if (HOGS[r] && !by.has(r)) add(r, 0);
    } else if (process.platform === 'darwin') {
      const out = await run('nettop', ['-P', '-L', '2', '-d', '-n', '-x', '-J', 'bytes_in,bytes_out'], { timeout: 8000 });
      const lines = out.split('\n');
      const hdr = lines.map((l, i) => (l.startsWith(',bytes_in') || l.startsWith('time,') || /^,?bytes_in/.test(l) ? i : -1)).filter((i) => i >= 0);
      const start = hdr.length > 1 ? hdr[1] + 1 : 1;
      for (const l of lines.slice(start)) {
        const c = l.split(',');
        if (c.length < 3) continue;
        const name = c[0].replace(/\.\d+$/, '');
        add(name, 0, (Number(c[1]) || 0) + (Number(c[2]) || 0));
      }
    } else {
      const out = await run('ss', ['-tnpH', 'state', 'established']);
      for (const m of out.matchAll(/users:\(\("([^"]+)"/g)) add(m[1], 1);
    }
  } catch { /* best effort */ }
  return [...by.values()]
    .map((p) => ({ ...p, kind: HOGS[p.name] || null }))
    // macOS daemons such as cloudd are always running: only list them when they move data.
    .filter((p) => p.conns > 0 || p.bytes > 0 || (p.kind && !MAC_DAEMONS.has(p.name)))
    .sort((a, b) => (b.bytes - a.bytes) || (b.conns - a.conns))
    .slice(0, 12);
}

function vpn() {
  const ifs = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    const live = (addrs || []).some((a) => a.family === 'IPv4' && !a.internal);
    if (!live) continue;
    if (/(wireguard|nordlynx|proton|mullvad|expressvpn|openvpn|tap-windows|tailscale|zerotier|^wg\d|^tun\d|^ppp\d|vpn)/i.test(name)) return name;
  }
  return null;
}

module.exports = { gateway, byteCounters, netProcesses, vpn, HOGS };
