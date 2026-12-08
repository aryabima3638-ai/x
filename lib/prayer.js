// Broadcast otomatis 5 waktu sholat wajib, dari Aladhan API (gratis, tanpa API key).
const NAMES = { Fajr: 'Subuh', Dhuhr: 'Dzuhur', Asr: 'Ashar', Maghrib: 'Maghrib', Isha: 'Isya' };
const ORDER = ['Fajr', 'Dhuhr', 'Asr', 'Maghrib', 'Isha'];

function createPrayer({ db, cfg, broadcast }) {
  const c = () => cfg.prayerTimes || {};
  db.d.settings.prayer ||= { enabled: !!c().enabled, lastSent: {} }; // lastSent: { 'YYYY-MM-DD:Fajr': true }

  let cache = null; // { dateKey, tz, timings: {Fajr:'04:30', ...} }

  async function fetchToday(tz) {
    const dateKey = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date()); // YYYY-MM-DD
    if (cache && cache.dateKey === dateKey && cache.tz === tz) return cache;
    const p = c();
    const u = new URL(`https://api.aladhan.com/v1/timingsByCity/${dateKey}`);
    u.searchParams.set('city', p.city);
    u.searchParams.set('country', p.country);
    u.searchParams.set('method', String(p.method ?? 20));
    u.searchParams.set('school', String(p.school ?? 0));
    const res = await fetch(u, { signal: AbortSignal.timeout(20000) });
    const j = await res.json().catch(() => null);
    if (!res.ok || j?.code !== 200 || !j?.data?.timings) throw new Error(`Aladhan API gagal (${res.status}): ${j?.data || j?.status || 'respons tidak valid'}`);
    const timings = {};
    for (const k of ORDER) timings[k] = String(j.data.timings[k] || '').slice(0, 5); // "HH:MM"
    cache = { dateKey, tz, timings, hijri: j.data.date?.hijri ? `${j.data.date.hijri.day} ${j.data.date.hijri.month?.en} ${j.data.date.hijri.year} H` : '' };
    return cache;
  }

  function nowHM(tz) {
    const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
    return f.format(new Date()); // "HH:MM"
  }

  async function tick() {
    const s = db.d.settings.prayer;
    if (!s.enabled) return;
    const p = c();
    if (!p.city || !p.country || !p.timezone) return;
    let today;
    try { today = await fetchToday(p.timezone); }
    catch (e) { console.error('[prayer]', e.message); return; }
    const hm = nowHM(p.timezone);
    for (const key of ORDER) {
      if (today.timings[key] !== hm) continue;
      const id = `${today.dateKey}:${key}`;
      if (s.lastSent[id]) continue;
      s.lastSent[id] = true;
      // simpan ringan: buang entri lebih dari 2 hari supaya file tidak membesar terus
      const cutoff = Date.now() - 2 * 86400e3;
      for (const k of Object.keys(s.lastSent)) {
        const d = Date.parse(k.split(':')[0]);
        if (d && d < cutoff) delete s.lastSent[k];
      }
      db.save();
      const text = `🕌 <b>WAKTU ${NAMES[key].toUpperCase()} TELAH TIBA</b>\n━━━━━━━━━━━━━━\n📍 ${esc(p.city)}, ${esc(p.country)}\n⏰ ${today.timings[key]} WIB${today.hijri ? `\n📅 ${esc(today.hijri)}` : ''}\n\nYuk, tunaikan sholat ${NAMES[key]} 🤲`;
      broadcast(text).catch((e) => console.error('[prayer] broadcast gagal:', e.message));
    }
  }

  function esc(s) { return String(s ?? '').replace(/[&<>]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch])); }

  let timer = null;
  function start() {
    if (timer) return;
    timer = setInterval(() => tick().catch((e) => console.error('[prayer]', e.message)), 20000);
    tick().catch(() => {});
  }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }

  function setEnabled(on) { db.d.settings.prayer.enabled = on; db.save(); if (on) start(); }
  const isEnabled = () => !!db.d.settings.prayer.enabled;

  async function preview() {
    const p = c();
    if (!p.city || !p.country) throw new Error('Kota/negara belum diatur di setting.js (prayerTimes).');
    const today = await fetchToday(p.timezone || 'Asia/Jakarta');
    return { ...today, names: NAMES, order: ORDER };
  }

  return { start, stop, setEnabled, isEnabled, preview, tick };
}

module.exports = { createPrayer, NAMES, ORDER };
