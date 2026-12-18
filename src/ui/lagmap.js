'use strict';
// Lag Map tab: pick a server, follow the route, show it on a world map.
(() => {
  const $ = (s) => document.querySelector(s);
  const api = window.pulse;
  const T = window.I18N.en;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ms = (v) => (v == null ? '—' : v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const kmFmt = (v) => (v == null ? '—' : v >= 1000 ? (v / 1000).toFixed(1) + 'k' : String(Math.round(v)));

  // Popular game regions. Many games (Fortnite among them) run on these AWS regions;
  // the endpoints answer from inside each region, so the route ends where the servers are.
  const TARGETS = [
    { id: 'fra', name: 'Europe · Frankfurt', sub: 'AWS eu-central-1 · Fortnite EU and many others', host: 'dynamodb.eu-central-1.amazonaws.com' },
    { id: 'par', name: 'Europe · Paris', sub: 'AWS eu-west-3', host: 'dynamodb.eu-west-3.amazonaws.com' },
    { id: 'dub', name: 'Europe · Ireland', sub: 'AWS eu-west-1', host: 'dynamodb.eu-west-1.amazonaws.com' },
    { id: 'lon', name: 'Europe · London', sub: 'AWS eu-west-2', host: 'dynamodb.eu-west-2.amazonaws.com' },
    { id: 'iad', name: 'US East · Virginia', sub: 'AWS us-east-1 · Fortnite NA East', host: 'dynamodb.us-east-1.amazonaws.com' },
    { id: 'gru', name: 'Brazil · São Paulo', sub: 'AWS sa-east-1', host: 'dynamodb.sa-east-1.amazonaws.com' },
    { id: 'cf', name: 'Cloudflare', sub: 'nearest data centre · 1.1.1.1', host: '1.1.1.1' },
    { id: 'gg', name: 'Google', sub: 'nearest data centre · 8.8.8.8', host: '8.8.8.8' },
  ];

  const L = {
    run: 'Tracing the route to {name}…',
    steps: { route: 'Finding the route', measure: 'Measuring every stop', locate: 'Placing routers on the map' },
    hops: '{n} stops', of: '{n} of {t}',
    errors: {
      'no-traceroute': 'This computer has no traceroute tool. On Linux, install it with: sudo apt install traceroute',
      dns: "Couldn't find that server's address. Check the name.",
      'bad-target': 'Type a server name or an IP address.',
      'no-route': "No router answered. A VPN or firewall may be blocking traceroute.",
      busy: T.busy,
    },
    zone: { home: 'your home', isp: 'your provider', transit: 'between networks', dest: "the server's network" },
    verdictLbl: 'Diagnosis',
    v: {
      home: { h: 'The lag starts at home', p: 'Your router or Wi-Fi adds {exc} ms before the data even leaves the house. Run the Network test to see why.' },
      isp: { h: 'Your provider adds the lag', p: '{org} adds {add} ms around {where}{more}.' },
      transit: { h: 'The lag starts between networks', p: '{org} adds {add} ms around {where}{more}. Your provider hands your traffic over there.' },
      dest: { h: "The server's network is slow right now", p: '{org} adds {add} ms around {where}. Try again later or pick another region.' },
      loss: { h: 'Packets get lost on the way', p: 'From stop {n} ({where}, {zone}) onward, {loss}% of packets never arrive. That feels like rubber-banding and freezes in games.' },
      clean: { h: 'The route is as fast as it can be', p: 'No stop adds more delay than its distance explains. {km} km to the server needs at least {phys} ms; you get {got} ms.' },
      far: { h: 'Most of the delay is distance', p: 'The server is {km} km away: light in fibre needs at least {phys} ms there and back. You get {got} ms. A closer region will feel faster.' },
      noReply: { h: "The server didn't answer", p: 'The route reached stop {n} ({where}). The server may block pings; the stops before it still show where time is spent.' },
    },
    m: { total: 'Server latency', dist: 'Distance', phys: 'Physical minimum', loss: 'Packet loss' },
    hopCols: ['#', 'Where', 'Network', 'Latency', 'Added'],
    icmpOnly: 'only slow to answer pings',
    youName: 'You', unknown: 'Unknown location', privateHop: 'Your router / local network', innerHop: 'Inside your provider’s network',
    legend: { ok: 'Normal for the distance', warn: '+5–20 ms extra', bad: '+20 ms or loss' },
    source: 'Locations: {src}. Router locations are approximate: some are registered at their owner’s head office.',
    report: 'Pulse Test — Lag Map — {when}',
  };
  const tpl = (s, p = {}) => String(s || '').replace(/\{(\w+)\}/g, (_, k) => (p[k] ?? ''));

  let target = TARGETS[0], result = null, anim = 0;

  /* ---------- idle ---------- */
  function renderTargets() {
    $('#targets').innerHTML = TARGETS.map((t) => `<button class="tg${t === target ? ' on' : ''}" data-id="${t.id}"><b>${esc(t.name)}</b><small>${esc(t.sub)}</small></button>`).join('');
  }
  $('#targets').addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    target = TARGETS.find((t) => t.id === b.dataset.id); renderTargets(); start(target);
  });
  $('#customIn').placeholder = T.mapCustom;
  $('#customForm').onsubmit = (e) => {
    e.preventDefault();
    const h = $('#customIn').value.trim().replace(/^https?:\/\//, '').replace(/[/:].*$/, '');
    if (h) start({ id: 'custom', name: h, sub: '', host: h });
  };

  /* ---------- running ---------- */
  const STEP_IDS = ['route', 'measure', 'locate'];
  const live = new Map();
  function stepState(id, cls, v) {
    const li = $(`#lmSteps [data-s="${id}"]`); if (!li) return;
    li.className = cls; if (v != null) li.querySelector('.v').textContent = v;
  }
  function renderLive() {
    const list = [...live.values()].sort((a, b) => a.n - b.n);
    $('#hopLive').innerHTML = list.map((h) => `<li><span class="n">${h.n}</span><span class="ip">${esc(h.ip || '* * *')}</span><span class="v">${h.ms != null ? ms(h.ms) + ' ms' : h.times && h.times.some((x) => x != null) ? ms(Math.min(...h.times.filter((x) => x != null))) + ' ms' : ''}</span></li>`).join('');
  }
  api.onTrace((p) => {
    if (p.stage === 'route') { stepState('route', 'run', ''); return; }
    if (p.stage === 'hop') { live.set(p.hop.n, p.hop); renderLive(); stepState('route', 'run', tpl(L.hops, { n: live.size })); return; }
    if (p.stage === 'measure') { stepState('route', 'ok', tpl(L.hops, { n: p.count })); stepState('measure', 'run', ''); measured = 0; measureTotal = p.count; return; }
    if (p.stage === 'measured') { const h = [...live.values()].find((x) => x.n === p.hop.n); if (h) { h.ms = p.hop.ms; renderLive(); } stepState('measure', 'run', tpl(L.of, { n: ++measured, t: measureTotal })); return; }
    if (p.stage === 'locate') { stepState('measure', 'ok', ''); stepState('locate', 'run', ''); }
  });
  let measured = 0, measureTotal = 0;

  async function start(t) {
    const view = $('#map');
    target = t; live.clear(); renderLive();
    $('#lmRunTitle').textContent = tpl(L.run, { name: t.name });
    $('#lmSteps').innerHTML = STEP_IDS.map((id) => `<li data-s="${id}"><span class="dot"></span><span>${esc(L.steps[id])}</span><span class="v"></span></li>`).join('');
    view.dataset.state = 'running';
    const r = await api.runTrace(t.host);
    if (!r || r.error) {
      view.dataset.state = result ? 'result' : 'idle';
      toast(L.errors[r && r.error] || tpl(T.failed, { e: (r && r.error) || '?' }));
      return;
    }
    r.target = t; result = r;
    view.dataset.state = 'result';
    render(r);
  }
  $('#lmAgain').onclick = () => start(target);
  $('#lmOther').onclick = () => { $('#map').dataset.state = 'idle'; cancelAnimationFrame(anim); };
  $('#lmCopy').onclick = async () => { if (result) { await api.copy(report(result)); toast(T.copied); } };

  function toast(msg) {
    const el = $('#toast'); el.textContent = msg; el.classList.add('on');
    clearTimeout(toast.h); toast.h = setTimeout(() => el.classList.remove('on'), 2600);
  }

  /* ---------- result ---------- */
  const where = (h) => (h.inner ? L.innerHop : h.geo && h.geo.misplaced ? [h.geo.city, h.geo.cc].filter(Boolean).join(', ') + ' (registered)' : h.geo && h.geo.private ? L.privateHop : h.geo ? [h.geo.city, h.geo.cc].filter(Boolean).join(', ') : L.unknown);
  const level = (h) => (h.realLoss >= 15 ? 'bad' : h.icmpOnly ? 'info' : h.excess == null ? 'ok' : h.excess >= 20 ? 'bad' : h.excess >= 5 ? 'warn' : 'ok');

  function verdict(r) {
    const d = r.dest, got = d && d.ms;
    const P = (h) => ({ more: h.excess != null && h.added - h.excess > 1.5 ? `, ${ms(h.excess)} ms more than the distance explains` : '', add: ms(h.excess != null && h.added - h.excess <= 1.5 ? h.excess : h.added), exc: ms(h.excess ?? h.added), org: (h.geo && h.geo.org) || 'A network', where: where(h), n: h.n, zone: L.zone[h.zone], loss: Math.round(h.realLoss) });
    if (!d || d.ms == null) {
      const last = [...r.hops].reverse().find((h) => h.ms != null) || {};
      return ['warn', L.v.noReply.h, tpl(L.v.noReply.p, { n: last.n ?? '?', where: last.n ? where(last) : '?' })];
    }
    if (r.lossStart) return ['bad', L.v.loss.h, tpl(L.v.loss.p, P(r.lossStart))];
    if (r.worst) {
      const w = r.worst, k = L.v[w.zone] || L.v.transit;
      return [w.excess >= 20 ? 'bad' : 'warn', k.h, tpl(k.p, P(w))];
    }
    const p = { km: Math.round(r.totalKm || 0).toLocaleString('en-US'), phys: ms(r.physicsMs), got: ms(got) };
    if (r.physicsMs != null && r.physicsMs >= 25 && r.physicsMs >= got * 0.45) return ['ok', L.v.far.h, tpl(L.v.far.p, p)];
    return ['ok', L.v.clean.h, tpl(L.v.clean.p, p)];
  }

  function render(r) {
    const [cls, h, p] = verdict(r);
    $('#lmVerdict').className = `verdict ${cls}`;
    $('#lmVerdict').innerHTML = `<div class="lbl">${esc(L.verdictLbl)} · ${esc(r.target.name)}</div><div class="h">${esc(h)}</div><p>${esc(p)}</p>`;
    const d = r.dest || {};
    const lossLv = (d.loss ?? 0) >= 15 ? 'bad' : (d.loss ?? 0) > 0 ? 'warn' : 'ok';
    $('#lmMetrics').innerHTML = [
      [L.m.total, ms(d.ms), 'ms', d.ms == null ? 'bad' : d.ms > 120 ? 'warn' : 'ok'],
      [L.m.dist, kmFmt(r.totalKm), 'km', 'info'],
      [L.m.phys, ms(r.physicsMs), 'ms', 'info'],
      [L.m.loss, d.loss == null ? '—' : Math.round(d.loss), '%', lossLv],
    ].map(([k, v, u, c]) => `<div class="${c}"><div class="k"><span class="dot"></span>${esc(k)}</div><div class="val">${esc(v)}<small>${esc(u)}</small></div></div>`).join('');
    $('#hops').innerHTML = `<div class="hrow head">${L.hopCols.map((c) => `<span>${esc(c)}</span>`).join('')}</div>` + r.hops.map((x) => {
      const lv = x.ip ? level(x) : 'none';
      const added = x.ip && x.added != null ? `+${ms(x.added)}` : '';
      const note = x.icmpOnly ? `<em>${esc(L.icmpOnly)}</em>` : x.realLoss >= 15 ? `<em class="bad">${Math.round(x.realLoss)}% loss</em>` : '';
      return `<div class="hrow ${lv}"><span class="n">${x.n}</span><span class="w"><b>${esc(x.ip ? where(x) : '* * *')}</b><small>${esc(x.name || x.ip || '')}</small></span><span class="o">${esc(x.geo && !x.geo.private ? (x.geo.org || '') : '')}</span><span class="ms">${x.ip ? ms(x.ms) + ' ms' : '—'}${note}</span><span class="ad"><i class="dot"></i>${esc(added)}</span></div>`;
    }).join('');
    const src = [...new Set(r.hops.map((x) => x.geo && x.geo.source).filter(Boolean))];
    $('#lmSource').textContent = tpl(L.source, { src: src.join(', ') || '—' });
    $('#mapLegend').innerHTML = ['ok', 'warn', 'bad'].map((k) => `<span class="${k}"><i></i>${esc(L.legend[k])}</span>`).join('');
    requestAnimationFrame(() => drawMap(r));
  }

  /* ---------- the map ---------- */
  const COLORS = { ok: '#7fb595', warn: '#c7a464', bad: '#cf8383', info: '#7fb595' };
  let land = null, borders = null;
  function world() {
    if (!land) {
      land = Geo.feature(window.WORLD, window.WORLD.objects.countries);
      borders = Geo.mesh(window.WORLD, window.WORLD.objects.countries, (a, b) => a !== b);
    }
  }

  function points(r) {
    // Consecutive hops in the same place become one stop on the map.
    const pts = [];
    const you = r.you && r.you.lat != null ? r.you : null;
    if (you) pts.push({ lon: you.lon, lat: you.lat, label: L.youName, kind: 'you', lv: 'ok' });
    for (const h of r.hops) {
      if (!h.ip || !h.geo || h.geo.private || h.geo.lat == null) continue;
      const last = pts[pts.length - 1];
      const lv = level(h);
      if (last && Math.abs(last.lat - h.geo.lat) < 0.3 && Math.abs(last.lon - h.geo.lon) < 0.3) {
        if (rank(lv) > rank(last.lv)) last.lv = lv;
        if (h === r.dest) last.kind = 'dest';
        continue;
      }
      pts.push({ lon: h.geo.lon, lat: h.geo.lat, label: h.geo.city || h.geo.cc || '', kind: h === r.dest ? 'dest' : 'hop', lv });
    }
    return pts;
  }
  const rank = (lv) => ({ ok: 0, info: 0, warn: 1, bad: 2 }[lv] ?? 0);

  function drawMap(r) {
    world();
    cancelAnimationFrame(anim);
    const cv = $('#mapCanvas'), box = cv.parentElement;
    const W = box.clientWidth, H = Math.round(Math.min(440, Math.max(300, W * 0.52)));
    const dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.height = H + 'px';
    const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pts = points(r);

    // Frame the route with some breathing room (at least ~30° wide so places are recognisable).
    const lons = pts.map((p) => p.lon), lats = pts.map((p) => p.lat);
    let x0 = Math.min(...lons), x1 = Math.max(...lons), y0 = Math.min(...lats), y1 = Math.max(...lats);
    if (!pts.length) { x0 = -20; x1 = 30; y0 = 30; y1 = 60; }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const span = Math.max(30, (x1 - x0) * 1.35, (y1 - y0) * 1.35 * (W / H));
    const frame = { type: 'MultiPoint', coordinates: [[cx - span / 2, cy - span / 2 * H / W], [cx + span / 2, cy + span / 2 * H / W]] };
    const proj = Geo.geoNaturalEarth1().fitExtent([[24, 24], [W - 24, H - 24]], frame);
    const path = Geo.geoPath(proj, ctx);

    // Route as great-circle arcs, coloured by the stop they lead to.
    const arcs = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const f = Geo.geoInterpolate([a.lon, a.lat], [b.lon, b.lat]);
      const line = []; for (let k = 0; k <= 40; k++) line.push(proj(f(k / 40)));
      arcs.push({ line, lv: b.lv });
    }

    function base() {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#0b0c0c'; ctx.fillRect(0, 0, W, H);
      ctx.beginPath(); path(Geo.geoGraticule10()); ctx.strokeStyle = '#151817'; ctx.lineWidth = 1; ctx.stroke();
      ctx.beginPath(); path(land); ctx.fillStyle = '#1a1e1d'; ctx.fill();
      ctx.beginPath(); path(borders); ctx.strokeStyle = '#2a302e'; ctx.lineWidth = 0.7; ctx.stroke();
      for (const a of arcs) {
        ctx.beginPath(); a.line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.strokeStyle = COLORS[a.lv]; ctx.globalAlpha = 0.9; ctx.lineWidth = 2; ctx.stroke(); ctx.globalAlpha = 1;
      }
      ctx.font = '12px "Segoe UI", system-ui, sans-serif'; ctx.textBaseline = 'middle';
      const placed = [];
      pts.forEach((p) => {
        const [x, y] = proj([p.lon, p.lat]);
        const big = p.kind !== 'hop';
        ctx.beginPath(); ctx.arc(x, y, big ? 6 : 4, 0, Math.PI * 2);
        ctx.fillStyle = p.kind === 'you' ? '#d3d8d6' : COLORS[p.lv]; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#0b0c0c'; ctx.stroke();
        // Labels: always for you and the server; others if they don't collide.
        const text = p.kind === 'you' ? L.youName : p.label;
        if (!text) return;
        const tw = ctx.measureText(text).width;
        const lx = x + 10, ly = y - (p.kind === 'dest' ? 0 : 0);
        if (p.kind === 'hop' && placed.some((q) => Math.abs(q.x - lx) < tw + 10 && Math.abs(q.y - ly) < 16)) return;
        placed.push({ x: lx, y: ly });
        ctx.fillStyle = '#0b0c0ccc'; ctx.fillRect(lx - 4, ly - 9, tw + 8, 18);
        ctx.fillStyle = p.kind === 'hop' ? '#9aa3a0' : '#d3d8d6';
        ctx.font = (p.kind === 'hop' ? '' : '600 ') + '12px "Segoe UI", system-ui, sans-serif';
        ctx.fillText(text, lx, ly);
      });
    }

    // A small pulse travelling along the route.
    const all = arcs.flatMap((a) => a.line);
    const t0 = performance.now();
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    function frameFn(now) {
      base();
      if (all.length > 1 && !still) {
        const k = Math.floor((((now - t0) / 2600) % 1) * (all.length - 1));
        const [x, y] = all[k];
        ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fillStyle = '#ffffff'; ctx.globalAlpha = 0.85; ctx.fill(); ctx.globalAlpha = 1;
      }
      if ($('#map').classList.contains('on') && $('#map').dataset.state === 'result' && !still) anim = requestAnimationFrame(frameFn);
    }
    frameFn(t0);
    drawMap.redraw = () => drawMap(r);
  }
  window.addEventListener('resize', () => { if (result && $('#map').dataset.state === 'result') drawMap(result); });
  document.querySelector('.seg').addEventListener('click', () => setTimeout(() => { if (result && $('#map').classList.contains('on') && $('#map').dataset.state === 'result') drawMap(result); }, 0));

  function report(r) {
    const [, h, p] = verdict(r);
    return [
      tpl(L.report, { when: new Date(r.at).toLocaleString() }),
      `${r.target.name} (${r.host} · ${r.ip})`,
      '',
      `${L.verdictLbl}: ${h}`, p, '',
      `${L.m.total}: ${ms(r.dest && r.dest.ms)} ms · ${L.m.dist}: ${Math.round(r.totalKm || 0)} km · ${L.m.phys}: ${ms(r.physicsMs)} ms`,
      '',
      ...r.hops.map((x) => `${String(x.n).padStart(2)}  ${(x.ip || '*').padEnd(15)}  ${x.ip ? (ms(x.ms) + ' ms').padStart(8) : '       —'}  ${x.ip && x.added != null ? ('+' + ms(x.added)).padStart(6) : '      '}  ${x.ip ? where(x) : ''}${x.geo && x.geo.org && !x.geo.private ? ' · ' + x.geo.org : ''}${x.icmpOnly ? ' (' + L.icmpOnly + ')' : ''}`),
      '',
      'Pulse Test · Made by XODpedro',
    ].join('\n');
  }

  renderTargets();
})();
