'use strict';
const os = require('os');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');
const { run } = require('../util');

// Worker must live outside the asar archive once packaged.
const WORKER = path.join(__dirname, 'worker.js').replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);

/* Reference machine = 1000 points per test (roughly a recent mid-range laptop, 8 threads, NVMe SSD).
   Scores are relative: 2000 = twice as fast as the reference.
   Disk reads are shown but not scored: the OS cache makes them unreliable. */
const REF = { cpu1: 2400, cpuN: 14000, mem: 7, seqWrite: 900, randWrite: 8000 };

function job(name, data = {}) {
  return new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { workerData: { job: name, ...data } });
    w.once('message', (m) => (m.ok ? resolve(m.out) : reject(new Error(m.error))));
    w.once('error', reject);
  });
}

async function gpuName() {
  try {
    if (process.platform === 'win32') {
      const out = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_VideoController).Name'], { timeout: 12000 });
      return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).filter((s) => !/basic display|remote|virtual|parsec|meta/i.test(s)).join(' + ') || null;
    }
    if (process.platform === 'darwin') {
      const j = JSON.parse(await run('system_profiler', ['SPDisplaysDataType', '-json'], { timeout: 20000 }));
      return (j.SPDisplaysDataType || []).map((g) => g.sppci_model).filter(Boolean).join(' + ') || null;
    }
    const out = await run('lspci');
    return out.split('\n').filter((l) => /vga|3d|display/i.test(l)).map((l) => l.replace(/^.*?:\s*[^:]*:\s*/, '')).join(' + ') || null;
  } catch { return null; }
}

function osName() {
  const p = process.platform;
  if (p === 'win32') {
    const build = parseInt(os.release().split('.')[2], 10) || 0;
    const v = (os.version?.() || 'Windows').replace(/Windows 10/, build >= 22000 ? 'Windows 11' : 'Windows 10');
    return `${v} (build ${build})`;
  }
  if (p === 'darwin') return `macOS ${process.getSystemVersion?.() || os.release()}`; // os.release() is the Darwin kernel version
  try {
    const rel = fs.readFileSync('/etc/os-release', 'utf8').match(/PRETTY_NAME="?([^"\n]+)/)?.[1];
    if (rel) return rel;
  } catch {}
  return `${os.type()} ${os.release()}`;
}

let gpuCache;
async function systemInfo() {
  const cpus = os.cpus();
  if (gpuCache === undefined) gpuCache = await gpuName();
  return {
    cpu: (cpus[0]?.model || 'CPU').replace(/\s+/g, ' ').replace(/\(R\)|\(TM\)|CPU @.*$/gi, '').trim(),
    threads: cpus.length,
    ghz: cpus[0]?.speed ? cpus[0].speed / 1000 : null,
    ramGB: os.totalmem() / 1024 ** 3,
    gpu: gpuCache,
    os: osName(),
    arch: os.arch(),
  };
}

const geo = (xs) => Math.exp(xs.reduce((s, x) => s + Math.log(Math.max(1e-6, x)), 0) / xs.length);

async function runBenchmark(progress) {
  const P = (step, state, data) => progress({ step, state, data });
  const R = { info: await systemInfo() };
  const n = Math.max(1, os.cpus().length);

  P('cpu1', 'run');
  const one = await job('cpu', { ms: 4000 });
  R.cpu1 = { units: one.units, score: (one.units / REF.cpu1) * 1000 };
  P('cpu1', 'done', R.cpu1);

  P('cpuN', 'run');
  const all = await Promise.all(Array.from({ length: n }, () => job('cpu', { ms: 5000 })));
  const sum = all.reduce((s, r) => s + r.units, 0);
  R.cpuN = { units: sum, score: (sum / REF.cpuN) * 1000, scaling: sum / one.units };
  P('cpuN', 'done', R.cpuN);

  P('mem', 'run');
  const m = await job('mem', { ms: 3000 });
  R.mem = { gbps: m.gbps, score: (m.gbps / REF.mem) * 1000 };
  P('mem', 'done', R.mem);

  P('disk', 'run');
  let free = Infinity;
  try { const s = fs.statfsSync(os.tmpdir()); free = s.bavail * s.bsize; } catch {}
  if (free < 2 * 1024 ** 3) {
    R.disk = { skipped: true };
  } else {
    const d = await job('disk', { file: path.join(os.tmpdir(), `pulse-bench-${process.pid}.tmp`) });
    const score = geo([d.seqWrite / REF.seqWrite, d.randWrite / REF.randWrite]) * 1000;
    R.disk = { ...d, score };
  }
  P('disk', 'done', R.disk);

  const parts = [R.cpu1.score, R.cpuN.score, R.mem.score].concat(R.disk.skipped ? [] : [R.disk.score]);
  R.total = geo(parts);
  R.finishedAt = new Date().toISOString();
  return R;
}

module.exports = { systemInfo, runBenchmark };
