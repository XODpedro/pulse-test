'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const api = window.pulse;
  let lang = 'en', T = I18N.en, platform = 'win32';
  let netResult = null, pcResult = null, sysInfo = null;

  /* ---------- formatting ---------- */
  const fmtMs = (v) => (v == null ? '—' : v < 10 ? v.toFixed(1) : String(Math.round(v)));
  const fmtMb = (v) => (v == null ? '—' : v >= 100 ? String(Math.round(v)) : v.toFixed(1));
  const fmtInt = (v) => (v == null ? '—' : Math.round(v).toLocaleString(lang === 'pt' ? 'pt-PT' : 'en-US'));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tpl = (s, p = {}) => String(s || '').replace(/\{(\w+)\}/g, (_, k) => (p[k] ?? ''));

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('on');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 1800);
  }

  /* ---------- language ---------- */
  function setLang(l) {
    lang = I18N[l] ? l : 'en'; T = I18N[lang];
    document.documentElement.lang = lang;
    try { localStorage.setItem('pulse.lang', lang); } catch {}
    $('#lang').textContent = lang === 'pt' ? 'EN' : 'PT';
    document.querySelectorAll('[data-i]').forEach((el) => { el.textContent = T[el.dataset.i] ?? ''; });
    if (sysInfo) renderInfo('#info', sysInfo);
    if (netResult) renderNet(netResult);
    if (pcResult) renderPc(pcResult);
  }

  /* ---------- tabs ---------- */
  function tab(name) {
    document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('on', v.id === name));
  }
  document.querySelector('.seg').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) tab(b.dataset.tab); });

  /* ---------- status helpers (shared by steps and metrics) ---------- */
  const lv = {
    signal: (d) => (d == null ? 'info' : d > -67 ? 'ok' : d > -75 ? 'warn' : 'bad'),
    router: (r) => (!r || r.avg == null ? 'info' : r.loss >= 3 || r.avg > 30 || r.jitter > 20 ? 'bad' : r.loss > 0 || r.avg > 12 || r.jitter > 8 ? 'warn' : 'ok'),
    internet: (r) => (!r || r.avg == null ? 'bad' : r.loss >= 3 || r.avg > 140 ? 'bad' : r.avg > 70 || r.jitter > 20 ? 'warn' : 'ok'),
    dns: (ms) => (ms == null ? 'warn' : ms >= 150 ? 'bad' : ms >= 60 ? 'warn' : 'ok'),
    traffic: (mb) => (mb == null ? 'info' : mb >= 3 ? 'bad' : mb >= 1 ? 'warn' : 'ok'),
    speed: (down) => (down == null ? 'warn' : down < 10 ? 'warn' : 'ok'),
  };

  /* ---------- network test ---------- */
  const NET_STEPS = ['wifi', 'router', 'internet', 'dns', 'traffic', 'speed'];
  function stepsInit(el, ids) {
    el.innerHTML = ids.map((id) => `<li data-s="${id}"><span class="dot"></span><span>${esc(T.steps[id])}</span><span class="v"></span></li>`).join('');
  }
  function stepSet(el, id, cls, value) {
    const li = el.querySelector(`[data-s="${id}"]`);
    if (!li) return;
    li.className = cls;
    if (value != null) li.querySelector('.v').textContent = value;
  }

  api.onNet(({ step, state, data }) => {
    const el = $('#netSteps');
    if (state === 'run') { stepSet(el, step, 'run', ''); if (step === 'speed') $('#netLive').innerHTML = ''; return; }
    if (state === 'live') {
      if (data.down != null) $('#netLive').innerHTML = `↓ ${fmtMb(data.down)}<small>Mb/s</small>`;
      if (data.up != null) $('#netLive').innerHTML = `↑ ${fmtMb(data.up)}<small>Mb/s</small>`;
      return;
    }
    let cls = 'ok', v = '';
    if (step === 'wifi') { if (!data || data.cable) v = T.netStep.cable; else { cls = lv.signal(data.rssi); v = `${data.rssi} dBm · ${data.band || '?'} GHz`; } }
    if (step === 'router') { cls = lv.router(data); v = data ? `${fmtMs(data.avg)} ms` : T.netStep.noreply; }
    if (step === 'internet') { cls = lv.internet(data); v = data ? `${fmtMs(data.avg)} ms` : T.netStep.noreply; }
    if (step === 'dns') { cls = lv.dns(data?.ms); v = data?.ms != null ? `${fmtMs(data.ms)} ms` : '—'; }
    if (step === 'traffic') { const t = (data?.down || 0) + (data?.up || 0); cls = lv.traffic(data?.down == null ? null : t); v = data?.down == null ? '—' : `${fmtMb(t)} Mb/s`; }
    if (step === 'speed') { cls = lv.speed(data?.down); v = `↓ ${fmtMb(data?.down)} · ↑ ${fmtMb(data?.up)} Mb/s`; $('#netLive').innerHTML = ''; }
    stepSet(el, step, cls, v);
  });

  async function runNet() {
    const view = $('#net');
    stepsInit($('#netSteps'), NET_STEPS);
    $('#netLive').innerHTML = '';
    view.dataset.state = 'running';
    const r = await api.runNet();
    if (!r || r.error) {
      view.dataset.state = netResult ? 'result' : 'idle';
      toast(r?.error === 'busy' ? T.busy : tpl(T.failed, { e: r?.error || '?' }));
      return;
    }
    netResult = r;
    renderNet(r);
    view.dataset.state = 'result';
  }

  function fmtParams(p, plat) {
    const o = { ...p };
    for (const k of ['avg', 'jit', 'idle', 'loaded', 'ms', 'cf']) if (k in o) o[k] = fmtMs(o[k]);
    for (const k of ['mbps', 'down', 'up', 'rate']) if (k in o) o[k] = fmtMb(o[k]);
    if ('loss' in o) o.loss = Math.round(o.loss || 0);
    if (Array.isArray(o.apps)) o.apps = o.apps.join(', ');
    return o;
  }
  function findingText(f) {
    const s = T.f[f.id] || { t: f.id };
    const p = fmtParams(f.p, platform);
    const title = tpl(f.level === 'warn' && s.tw ? s.tw : s.t, p);
    let fix = s.f;
    if (f.id === 'band24' && !f.p.ssid5) fix = s.f2;
    if (f.id === 'background' && !(f.p.apps || []).length) fix = platform === 'darwin' ? s.f2mac : s.f2;
    if (f.id === 'dns' && f.p.cf == null) fix = '';
    let detail = tpl(f.p.routerDown && s.d2 ? s.d2 : s.d, p);
    if (f.p.byBg) detail += ' ' + T.byBg;
    return { title, detail, fix: tpl(fix, p), verdict: s.v ? tpl(s.v, p) : null };
  }

  function metricL(k, val, unit, cls) {
    return `<div class="${cls || ''}"><div class="k"><span class="dot"></span>${esc(k)}</div><div class="val">${esc(val)}${unit ? `<small>${esc(unit)}</small>` : ''}</div></div>`;
  }

  function renderNet(r) {
    const F = r.findings || [];
    const main = F[0];
    const mt = findingText(main);
    const vcls = main.level === 'bad' ? 'bad' : main.level === 'warn' ? 'warn' : 'ok';
    $('#verdict').className = `verdict ${vcls}`;
    $('#verdict').innerHTML = `<div class="lbl">${esc(T.diagnosis)}</div><div class="h">${esc(mt.verdict || mt.title)}</div><p>${esc(mt.verdict ? mt.title : mt.detail)}</p>`;

    const L = r.wifi?.link, sp = r.speed || {}, net = r.internet, rt = r.router;
    $('#metrics').innerHTML = [
      metricL(T.m.down, fmtMb(sp.down), 'Mb/s', lv.speed(sp.down)),
      metricL(T.m.up, fmtMb(sp.up), 'Mb/s', sp.up == null ? 'warn' : 'ok'),
      metricL(T.m.ping, fmtMs(net?.avg), 'ms', lv.internet(net)),
      metricL(T.m.jitter, fmtMs(net?.jitter), 'ms', net?.jitter > 20 ? 'warn' : 'ok'),
      metricL(T.m.router, fmtMs(rt?.avg), 'ms', lv.router(rt)),
      L ? metricL(T.m.signal, `${L.rssi}`, `dBm · ${L.signalPct ?? '?'}%`, lv.signal(L.rssi)) : metricL(T.m.signal, T.m.cable, '', 'ok'),
      L ? metricL(T.m.channel, `${L.channel ?? '—'}`, L.band ? `· ${L.band} GHz` : '', F.find((f) => f.id === 'congestion')?.level || (L.band === '2.4' ? 'warn' : 'ok')) : metricL(T.m.channel, '—', '', 'info'),
      metricL(T.m.dns, fmtMs(r.dns?.system), 'ms', lv.dns(r.dns?.system)),
    ].join('');

    $('#findings').innerHTML = F.map((f) => {
      const x = findingText(f);
      return `<li class="${f.level}"><span class="dot"></span><span class="t">${esc(x.title)}</span><span class="d">${esc(x.detail)}</span>${x.fix ? `<span class="fx">${esc(x.fix)}</span>` : ''}</li>`;
    }).join('');
  }

  function netReport(r) {
    const L = r.wifi?.link, sp = r.speed || {};
    const lines = [
      `Pulse Test — ${lang === 'pt' ? 'relatório de rede' : 'network report'} — ${new Date(r.finishedAt).toLocaleString()}`,
      '',
      `${T.diagnosis}: ${findingText(r.findings[0]).verdict || findingText(r.findings[0]).title}`,
      '',
      `${T.m.down}: ${fmtMb(sp.down)} Mb/s   ${T.m.up}: ${fmtMb(sp.up)} Mb/s`,
      `${T.m.ping}: ${fmtMs(r.internet?.avg)} ms   ${T.m.jitter}: ${fmtMs(r.internet?.jitter)} ms   loss: ${Math.round(r.internet?.loss ?? 0)}%`,
      `${T.m.router}: ${fmtMs(r.router?.avg)} ms (jitter ${fmtMs(r.router?.jitter)} ms, loss ${Math.round(r.router?.loss ?? 0)}%)`,
      L ? `Wi-Fi: ${L.ssid || '—'} · ${L.rssi} dBm (${L.signalPct}%) · ch ${L.channel} · ${L.band} GHz · ${L.radio || ''} · ${L.rxRate || '?'} Mbps` : `${T.m.cable}`,
      `${T.m.dns}: ${fmtMs(r.dns?.system)} ms (1.1.1.1: ${fmtMs(r.dns?.cloudflare)} ms)`,
      `Loaded latency: ${fmtMs(sp.loadedLatency)} ms`,
      '',
      `${T.found}:`,
      ...r.findings.flatMap((f) => { const x = findingText(f); return [`- [${f.level}] ${x.title}`, `  ${x.detail}`].concat(x.fix ? [`  → ${x.fix}`] : []); }),
      '',
      'Pulse Test · Made by XODpedro',
    ];
    return lines.join('\n');
  }

  /* ---------- computer benchmark ---------- */
  const PC_STEPS = ['cpu1', 'cpuN', 'mem', 'disk'];
  function renderInfo(sel, i) {
    $(sel).innerHTML = [
      [T.info.cpu, i.cpu], [T.info.threads, i.threads], [T.info.ram, `${Math.round(i.ramGB)} GB`], [T.info.gpu, i.gpu || '—'], [T.info.os, `${i.os} · ${i.arch}`],
    ].map(([k, v]) => `<dt>${esc(k)}</dt><dd title="${esc(v)}">${esc(v)}</dd>`).join('');
  }
  const tierIdx = (s) => (s < 700 ? 0 : s < 1100 ? 1 : s < 1600 ? 2 : 3);

  api.onBench(({ step, state, data }) => {
    const el = $('#pcSteps');
    if (state === 'run') return stepSet(el, step, 'run', '');
    if (data?.skipped) return stepSet(el, step, 'info', '—');
    stepSet(el, step, 'ok', `${fmtInt(data?.score)} pts`);
  });

  async function runPc() {
    const view = $('#pc');
    stepsInit($('#pcSteps'), PC_STEPS);
    view.dataset.state = 'running';
    const r = await api.runBench();
    if (!r || r.error) {
      view.dataset.state = pcResult ? 'result' : 'idle';
      toast(r?.error === 'busy' ? T.busy : tpl(T.failed, { e: r?.error || '?' }));
      return;
    }
    pcResult = r;
    renderPc(r);
    view.dataset.state = 'result';
  }

  function renderPc(r) {
    const tier = tierIdx(r.total);
    $('#score').innerHTML = `<span class="n">${fmtInt(r.total)}</span><span class="u">${esc(T.scoreUnit)}</span><span class="tier">${esc(T.tiers[tier])}</span>`;
    const rows = [
      [T.steps.cpu1, r.cpu1.score, `${fmtInt(r.cpu1.units)} op/s`],
      [T.steps.cpuN, r.cpuN.score, `${fmtInt(r.cpuN.units)} op/s · ${r.cpuN.scaling.toFixed(1)}×`],
      [T.steps.mem, r.mem.score, `${r.mem.gbps.toFixed(1)} GB/s`],
      r.disk.skipped ? [T.steps.disk, null, T.diskSkip]
        : [T.steps.disk, r.disk.score, `${T.write} ${fmtInt(r.disk.seqWrite)} MB/s · ${fmtInt(r.disk.randWrite)} ${T.iops4k} · ${T.diskRead} ${fmtInt(r.disk.seqRead)} MB/s`],
    ];
    $('#bars').innerHTML = rows.map(([k, s, d]) => `<div class="row"><div class="lb">${esc(k)}<small>${esc(d)}</small></div><div class="tr"><i data-w="${s == null ? 0 : Math.min(100, (s / 2000) * 100)}"></i></div><div class="sc">${s == null ? '—' : fmtInt(s)}</div></div>`).join('');
    requestAnimationFrame(() => requestAnimationFrame(() => $('#bars').querySelectorAll('i').forEach((i) => { i.style.width = i.dataset.w + '%'; })));
    renderInfo('#info2', r.info);
  }

  function pcReport(r) {
    const i = r.info;
    return [
      `Pulse Test — ${lang === 'pt' ? 'benchmark do PC' : 'computer benchmark'} — ${new Date(r.finishedAt).toLocaleString()}`,
      '',
      `${T.info.cpu}: ${i.cpu} (${i.threads} threads)`, `${T.info.ram}: ${Math.round(i.ramGB)} GB`, `${T.info.gpu}: ${i.gpu || '—'}`, `${T.info.os}: ${i.os} ${i.arch}`,
      '',
      `Total: ${fmtInt(r.total)} ${T.scoreUnit} (${T.tiers[tierIdx(r.total)]})`,
      `${T.steps.cpu1}: ${fmtInt(r.cpu1.score)}`,
      `${T.steps.cpuN}: ${fmtInt(r.cpuN.score)}`,
      `${T.steps.mem}: ${fmtInt(r.mem.score)} (${r.mem.gbps.toFixed(1)} GB/s)`,
      r.disk.skipped ? `${T.steps.disk}: —` : `${T.steps.disk}: ${fmtInt(r.disk.score)} (${T.write} ${fmtInt(r.disk.seqWrite)} MB/s, ${fmtInt(r.disk.randWrite)} ${T.iops4k})`,
      '',
      T.scoreNote,
      'Pulse Test · Made by XODpedro',
    ].join('\n');
  }

  /* ---------- wiring ---------- */
  $('#netGo').onclick = runNet;
  $('#netAgain').onclick = runNet;
  $('#pcGo').onclick = runPc;
  $('#pcAgain').onclick = runPc;
  $('#netCopy').onclick = async () => { if (netResult) { await api.copy(netReport(netResult)); toast(T.copied); } };
  $('#pcCopy').onclick = async () => { if (pcResult) { await api.copy(pcReport(pcResult)); toast(T.copied); } };
  $('#lang').onclick = () => setLang(lang === 'pt' ? 'en' : 'pt');

  (async () => {
    const meta = await api.meta();
    platform = meta.platform;
    document.body.classList.add(platform === 'darwin' ? 'mac' : platform === 'win32' ? 'win' : 'linux');
    $('#ver').textContent = `v${meta.version}`;
    let saved = null;
    try { saved = localStorage.getItem('pulse.lang'); } catch {}
    setLang(saved || 'en'); // English by default; PT is one click away
    tab('net');
    sysInfo = await api.sysinfo();
    renderInfo('#info', sysInfo);
  })();
})();
