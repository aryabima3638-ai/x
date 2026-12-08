const fs = require('fs');
const http = require('http');
const https = require('https');

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fmtBytes(n) {
  n = Number(n) || 0;
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (x) => String(x).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(ss)}` : `${p(m)}:${p(ss)}`;
}

// Download streaming ke file, ikut redirect, bisa dibatalkan, ada batas ukuran.
function download(url, dest, { headers = {}, maxBytes = Infinity, onProgress, signal, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    if (redirects > 8) return reject(new Error('Terlalu banyak redirect'));
    let u;
    try { u = new URL(url); } catch { return reject(new Error('URL tidak valid')); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('Hanya link http/https yang didukung'));
    const lib = u.protocol === 'https:' ? https : http;

    const req = lib.get(u, { headers }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        const next = new URL(res.headers.location, u);
        const h = { ...headers };
        if (next.host !== u.host) delete h.Authorization; // jangan bocorkan token ke host lain
        return resolve(download(next.toString(), dest, { headers: h, maxBytes, onProgress, signal, redirects: redirects + 1 }));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Server membalas HTTP ${res.statusCode}`));
      }
      const total = Number(res.headers['content-length'] || 0);
      if (total > maxBytes) {
        res.destroy();
        return reject(new Error(`File ${fmtBytes(total)} melebihi batas ${fmtBytes(maxBytes)}`));
      }
      const out = fs.createWriteStream(dest);
      let got = 0;
      res.on('data', (c) => {
        got += c.length;
        if (got > maxBytes) return req.destroy(new Error('File melebihi batas ukuran'));
        if (onProgress) onProgress(got, total);
      });
      res.on('aborted', () => reject(new Error('Koneksi download terputus')));
      res.on('error', (e) => { out.destroy(); reject(e); });
      out.on('error', reject);
      out.on('finish', () => {
        if (total && got < total) return reject(new Error('Download tidak lengkap'));
        resolve(got);
      });
      res.pipe(out);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('Timeout koneksi (60 detik tanpa data)')));
    if (signal) {
      const onAbort = () => req.destroy(new Error('Dibatalkan'));
      if (signal.aborted) return onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

// ---- ZIP minimal (metode "stored" / tanpa kompresi) agar tidak perlu dependency tambahan ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const dosDateTime = () => { const t = Buffer.alloc(4); t.writeUInt16LE(0, 0); t.writeUInt16LE(0x21, 2); return t; }; // tanggal/jam tidak signifikan untuk log

// entries: [{ name: 'log.txt', data: Buffer|string }] -> Buffer (file .zip, satu atau lebih entri, tanpa kompresi)
function makeZip(entries) {
  const dt = dosDateTime();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored, tanpa kompresi
    dt.copy(local, 10);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, name, data);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(0, 10);
    dt.copy(cd, 12);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += local.length + name.length + data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...parts, centralBuf, end]);
}

module.exports = { esc, sleep, fmtBytes, fmtDur, download, makeZip };
