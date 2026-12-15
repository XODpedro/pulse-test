'use strict';
/**
 * Reads the current Wi-Fi link and the networks around it.
 * Windows: netsh (labels differ by language, so we match several spellings).
 * macOS:   system_profiler SPAirPortDataType -json
 * Linux:   nmcli
 */
const { run } = require('../util');

const pctToDbm = (p) => Math.round(p / 2 - 100);
const dbmToPct = (d) => Math.max(0, Math.min(100, 2 * (d + 100)));

function bandOf(channel, hint = '') {
  const h = String(hint);
  if (/6\s*G/i.test(h)) return '6';
  if (/5\s*G/i.test(h)) return '5';
  if (/2[.,]4/i.test(h)) return '2.4';
  if (!channel) return null;
  return channel <= 14 ? '2.4' : '5';
}

/* ---------------- Windows ---------------- */
function kv(text) {
  return text.split(/\r?\n/).map((l) => {
    let i = l.indexOf(' : ');
    let k, v;
    if (i >= 0) { k = l.slice(0, i); v = l.slice(i + 3); }
    else { i = l.indexOf(':'); if (i < 0) return null; k = l.slice(0, i); v = l.slice(i + 1); }
    return [k.trim(), v.trim()];
  }).filter((x) => x && x[0]);
}
const K = {
  ssid: /^SSID$/i,
  bssid: /^(AP )?BSSID$/i,
  channel: /^(channel|canal|kanal|canale)$/i,
  radio: /(radio type|tipo de r.{1,2}dio|funktyp|type de radio|tipo( di)? radio)/i,
  band: /^(band|banda|bande|frequenzband)$/i,
  rx: /(receive rate|recep|rece[cç]|empfang|r[ée]ception|ricezione)/i,
  tx: /(transmit rate|transmi|[üu]bertragung|envoi|trasmissione)/i,
  state: /^(state|estado|status|[ée]tat|zustand|stato)$/i,
  desc: /^(description|descri[cç][aã]o|beschreibung|descripci[oó]n|descrizione)$/i,
};
const get = (pairs, re) => (pairs.find(([k]) => re.test(k)) || [])[1];

async function windows() {
  const out = await run('netsh', ['wlan', 'show', 'interfaces'], { encoding: 'latin1' });
  const pairs = kv(out);
  const ssid = get(pairs, K.ssid);
  const sigPair = pairs.find(([, v]) => /^\d{1,3}\s*%$/.test(v));
  let link = null;
  if (ssid && sigPair) {
    const pct = parseInt(sigPair[1], 10);
    const channel = parseInt(get(pairs, K.channel), 10) || null;
    link = {
      ssid,
      bssid: (get(pairs, K.bssid) || '').toLowerCase(),
      adapter: get(pairs, K.desc) || null,
      signalPct: pct,
      rssi: pctToDbm(pct),
      rssiEstimated: true,
      channel,
      band: bandOf(channel, get(pairs, K.band)),
      radio: get(pairs, K.radio) || null,
      rxRate: parseFloat(get(pairs, K.rx)) || null,
      txRate: parseFloat(get(pairs, K.tx)) || null,
    };
  }
  const scan = await run('netsh', ['wlan', 'show', 'networks', 'mode=bssid'], { encoding: 'latin1' });
  const locationBlocked = /location|localiza|standort|ubicaci|position/i.test(scan) && !/BSSID/i.test(scan);
  const neighbors = [];
  let cur = null, ssidName = '';
  for (const [k, v] of kv(scan)) {
    if (/^SSID \d+$/i.test(k)) { ssidName = v; continue; }
    if (/^BSSID \d+$/i.test(k)) { cur = { ssid: ssidName, bssid: v.toLowerCase() }; neighbors.push(cur); continue; }
    if (!cur) continue;
    if (/^\d{1,3}\s*%$/.test(v)) { cur.signalPct = parseInt(v, 10); cur.rssi = pctToDbm(cur.signalPct); }
    else if (K.channel.test(k)) cur.channel = parseInt(v, 10) || null;
    else if (K.band.test(k)) cur.bandHint = v;
  }
  neighbors.forEach((n) => { n.band = bandOf(n.channel, n.bandHint); delete n.bandHint; });
  return { link, neighbors, locationBlocked: locationBlocked || (!!link && neighbors.length === 0), available: !/wlansvc|not running|n[aã]o est[aá] em execu/i.test(out) || !!link };
}

/* ---------------- macOS ---------------- */
function macChannel(v) {
  if (v == null) return { channel: null, band: null };
  const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  const ch = parseInt(s.match(/\d+/)?.[0], 10) || null;
  return { channel: ch, band: bandOf(ch, s) };
}
/** Recent macOS hides names as "<redacted>" unless Location Services is allowed. */
const macName = (v) => (!v || /^<.*>$/.test(v) ? '' : v);
function macSignal(v) {
  const m = String(v || '').match(/(-\d+)\s*dBm/);
  return m ? parseInt(m[1], 10) : null;
}
async function mac() {
  const out = await run('system_profiler', ['SPAirPortDataType', '-json'], { timeout: 30000 });
  let j;
  try { j = JSON.parse(out); } catch { return { link: null, neighbors: [], available: false }; }
  const ifs = (j.SPAirPortDataType?.[0]?.spairport_airport_interfaces) || [];
  const i = ifs.find((x) => x.spairport_current_network_information) || ifs[0];
  if (!i) return { link: null, neighbors: [], available: false };
  const c = i.spairport_current_network_information;
  let link = null;
  if (c) {
    const { channel, band } = macChannel(c.spairport_network_channel);
    const rssi = macSignal(c.spairport_signal_noise);
    link = {
      ssid: macName(c._name), bssid: c.spairport_network_bssid || '', adapter: i._name || 'Wi-Fi',
      rssi, signalPct: rssi != null ? dbmToPct(rssi) : null, rssiEstimated: false,
      channel, band, radio: c.spairport_network_phymode || null,
      rxRate: parseFloat(c.spairport_network_rate) || null, txRate: parseFloat(c.spairport_network_rate) || null,
      noise: parseInt(String(c.spairport_signal_noise || '').split('/')[1], 10) || null,
    };
  }
  const neighbors = (i.spairport_airport_other_local_wireless_networks || []).map((n) => {
    const { channel, band } = macChannel(n.spairport_network_channel);
    const rssi = macSignal(n.spairport_signal_noise);
    return { ssid: macName(n._name), channel, band, rssi, signalPct: rssi != null ? dbmToPct(rssi) : null };
  });
  if (link) neighbors.push({ ssid: link.ssid, channel: link.channel, band: link.band, rssi: link.rssi, signalPct: link.signalPct, self: true });
  return { link, neighbors, available: true };
}

/* ---------------- Linux ---------------- */
async function linux() {
  const out = await run('nmcli', ['-t', '-e', 'yes', '-f', 'IN-USE,SSID,BSSID,CHAN,FREQ,RATE,SIGNAL', 'dev', 'wifi', 'list']);
  if (!out.trim() || /not found|command not found|Error/i.test(out)) return { link: null, neighbors: [], available: false };
  const neighbors = [];
  let link = null;
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const f = line.split(/(?<!\\):/).map((s) => s.replace(/\\:/g, ':'));
    if (f.length < 7) continue;
    const [inUse, ssid, bssid, chan, freq, rate, signal] = f;
    const channel = parseInt(chan, 10) || null;
    const pct = parseInt(signal, 10);
    const n = { ssid, bssid: bssid.toLowerCase(), channel, band: bandOf(channel, parseInt(freq, 10) > 5900 ? '6G' : ''), signalPct: pct, rssi: pctToDbm(pct) };
    neighbors.push(n);
    if (inUse.trim() === '*') link = { ...n, adapter: 'Wi-Fi', rssiEstimated: true, radio: null, rxRate: parseFloat(rate) || null, txRate: parseFloat(rate) || null };
  }
  return { link, neighbors, available: true };
}

async function readWifi() {
  try {
    if (process.platform === 'win32') return await windows();
    if (process.platform === 'darwin') return await mac();
    return await linux();
  } catch (e) {
    return { link: null, neighbors: [], available: false, error: String(e) };
  }
}

module.exports = { readWifi, bandOf, pctToDbm };
