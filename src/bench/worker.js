'use strict';
/** Benchmark worker. Runs one job and posts the result back. */
const { parentPort, workerData } = require('worker_threads');
const crypto = require('crypto');
const fs = require('fs');

/* ---- CPU: a mix of native hashing, float math and integer/sort work ---- */
function cpu(ms) {
  const buf = crypto.randomBytes(64 * 1024);
  const arr = new Float64Array(4096);
  let units = 0, sink = 0;
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // hashing (native code paths, like compression/encryption workloads)
    sink ^= crypto.createHash('sha256').update(buf).digest()[0];
    // float math: a small mandelbrot tile
    for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) {
      const cr = x / 12 - 1.5, ci = y / 12 - 1;
      let zr = 0, zi = 0, i = 0;
      while (i < 64 && zr * zr + zi * zi < 4) { const t = zr * zr - zi * zi + cr; zi = 2 * zr * zi + ci; zr = t; i++; }
      sink += i;
    }
    // integer / memory-access work
    for (let i = 0; i < arr.length; i++) arr[i] = ((i * 2654435761) >>> 0) % 1000;
    arr.sort();
    sink += arr[100];
    units++;
  }
  return { units: (units * 1000) / ms, sink };
}

/* ---- Memory bandwidth: large buffer copies ---- */
function memory(ms) {
  const size = 128 * 1024 * 1024;
  const a = Buffer.alloc(size, 1), b = Buffer.allocUnsafe(size);
  let bytes = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) { a.copy(b); bytes += size; b.copy(a); bytes += size; }
  const secs = (performance.now() - t0) / 1000;
  return { gbps: bytes / secs / 1e9 };
}

/* ---- Disk: sequential + 4K random, in a temp file that is always removed ---- */
function disk(file) {
  const MB = 1024 * 1024, total = 512 * MB, chunk = 8 * MB;
  const data = crypto.randomBytes(chunk);
  const res = {};
  let fd;
  try {
    fd = fs.openSync(file, 'w+');
    let t = performance.now();
    for (let off = 0; off < total; off += chunk) fs.writeSync(fd, data, 0, chunk, off);
    fs.fsyncSync(fd);
    res.seqWrite = total / MB / ((performance.now() - t) / 1000);

    const rbuf = Buffer.allocUnsafe(chunk);
    t = performance.now();
    for (let off = 0; off < total; off += chunk) fs.readSync(fd, rbuf, 0, chunk, off);
    res.seqRead = total / MB / ((performance.now() - t) / 1000);

    const blk = Buffer.allocUnsafe(4096), blocks = total / 4096;
    let ops = 0;
    t = performance.now();
    while (performance.now() - t < 2000) {
      fs.writeSync(fd, data, 0, 4096, Math.floor(Math.random() * blocks) * 4096);
      if (++ops % 32 === 0) fs.fsyncSync(fd);
    }
    fs.fsyncSync(fd);
    res.randWrite = ops / ((performance.now() - t) / 1000);

    ops = 0;
    t = performance.now();
    while (performance.now() - t < 2000) { fs.readSync(fd, blk, 0, 4096, Math.floor(Math.random() * blocks) * 4096); ops++; }
    res.randRead = ops / ((performance.now() - t) / 1000);
  } finally {
    try { if (fd !== undefined) fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(file); } catch {}
  }
  return res;
}

const { job, ms, file } = workerData;
try {
  const out = job === 'cpu' ? cpu(ms) : job === 'mem' ? memory(ms) : disk(file);
  parentPort.postMessage({ ok: true, out });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e && e.message || e) });
}
