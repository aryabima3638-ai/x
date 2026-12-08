const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { esc, sleep, fmtBytes, fmtDur, download, makeZip } = require('./util');
const { validateZip } = require('./zip');
const { classify, projectErrors, causeLines, codeContexts } = require('./diagnose');

class AbortError extends Error { constructor(reason) { super('aborted:' + reason); this.reason = reason; } }
class BuildError extends Error { constructor(msg, o = {}) { super(msg); Object.assign(this, o); } }

const MAINT_TEXT = 'MAAF BOT SEDANG DITUTUP OLEH OWNER DIKARENAKAN ADA SEDIKIT MASALAH';

function createBuilder({ tg, db, cfg, pool, mt, netlify, mf, notify = () => {} }) {
  const jobs = new Map();
  const root = path.resolve(cfg.workspaceRoot);
  fs.mkdirSync(root, { recursive: true });
  const tgLimit = cfg.localBotApi ? 1900 * 1024 * 1024 : 49 * 1024 * 1024;
  const MT_MAX = 1900 * 1024 * 1024;
  const scrub = (t) => [cfg.botToken, ...pool.secrets(), cfg.mediafire?.password, cfg.netlify?.token]
    .filter((x) => x && !String(x).startsWith('ISI_'))
    .reduce((s, x) => s.split(x).join('***'), String(t));

  const label = (j) => {
    if (j.siteName) return `🌍 Situs Web <code>${j.siteName}</code>`;
    if (j.target === 'web') return '🌐 Flutter Web';
    const m = j.mode === 'debug' ? 'Debug 🐞' : 'Release 🚀';
    if (j.target === 'auto') return `⚡ Build Cepat${j.kind ? (j.kind === 'android' ? ' • Android' : ' • Flutter') : ''} ${m}`;
    return `🐦 Flutter APK ${m}`;
  };
  const ICON = { wait: '⬜', run: '⏳', ok: '✅', fail: '❌' };

  // ---------- tampilan progres (hanya tahap nyata) ----------
  function stage(job, name, s, extra) {
    let st = job.local.find((x) => x.n === name);
    if (!st) { st = { n: name }; job.local.push(st); }
    st.s = s; st.x = extra || '';
    refresh(job);
  }
  const HIDDEN_STEP = /Ringkasan|Upload log|Cache \(simpan\)|\(unduh\)|\(terbaru\)/;
  function ghIcon(s) {
    if (s.status === 'completed') return { success: '✅', failure: '❌', skipped: '⏭', cancelled: '🚫' }[s.conclusion] || '✅';
    return s.status === 'in_progress' ? '⏳' : '⬜';
  }
  function render(job) {
    const lines = job.local.map((s) => `${ICON[s.s]} ${esc(s.n)}${s.x ? ` <i>${esc(s.x)}</i>` : ''}`);
    (job.steps || []).filter((s) => !HIDDEN_STEP.test(s.name) && s.conclusion !== 'skipped').forEach((s) => {
      const t0 = s.started_at ? Date.parse(s.started_at) : 0;
      const t1 = s.completed_at ? Date.parse(s.completed_at) : Date.now();
      const d = t0 ? t1 - t0 : 0;
      lines.push(`${ghIcon(s)} ${esc(s.name)}${d >= 3000 ? ` <i>${fmtDur(d)}</i>` : ''}`);
    });
    return `🔨 <b>BUILD BERJALAN</b>\n━━━━━━━━━━━━━━\n🆔 <code>${job.id}</code>\n📦 ${label(job)}\n⏱ ${fmtDur(Date.now() - job.t0)}\n━━━━━━━━━━━━━━\n${lines.join('\n')}`;
  }
  const cancelKb = (job) => ({ inline_keyboard: [[{ text: '❌ Batalkan Build', callback_data: 'cancel:' + job.id }]] });
  async function edit(job, text, kb) {
    try { await tg.editMessageText(job.chatId, job.msgId, undefined, text, { parse_mode: 'HTML', reply_markup: kb }); }
    catch (e) { if (!/not modified|429|Too Many|message to edit not found/i.test(e.message)) console.error('[edit]', e.message); }
  }
  function refresh(job, force) {
    if (job.done) return;
    const now = Date.now();
    if (!force && now - (job.lastEdit || 0) < 3000) return;
    const t = render(job);
    if (t === job.lastText) return;
    job.lastText = t; job.lastEdit = now;
    edit(job, t, cancelKb(job));
  }
  const send = (chatId, text, extra = {}) => tg.sendMessage(chatId, text, { parse_mode: 'HTML', ...extra }).catch((e) => console.error('[send]', e.message));

  // ---------- util job ----------
  const checkAbort = (job) => { if (job.aborted) throw new AbortError(job.aborted); };
  async function wait(job, ms) { await sleep(ms); checkAbort(job); }

  async function fetchSource(job, zipPath) {
    const onProgress = (g, t) => stage(job, 'Unduh ZIP', 'run', t ? `${fmtBytes(g)} / ${fmtBytes(t)}` : fmtBytes(g));
    const opts = { maxBytes: cfg.limits.maxZipBytes, onProgress, signal: job.ac.signal };
    if (job.source.type === 'url') return download(job.source.url, zipPath, { ...opts, headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (job.source.type === 'mt') return mt.download(job.source.key, zipPath, { onProgress, signal: job.ac.signal });
    const f = await tg.getFile(job.source.fileId);
    if (path.isAbsolute(f.file_path)) { // Local Bot API server
      await fsp.copyFile(f.file_path, zipPath);
      return (await fsp.stat(zipPath)).size;
    }
    return download(`${cfg.telegramApiRoot.replace(/\/$/, '')}/file/bot${cfg.botToken}/${f.file_path}`, zipPath, opts);
  }

  async function waitRun(job) {
    let run = null;
    for (let i = 0; i < 40 && !run; i++) {
      checkAbort(job);
      run = await job.gh.findRun(job.id).catch(() => null);
      if (!run) await wait(job, 3000);
    }
    if (!run) throw new BuildError('Workflow tidak muncul di Actions (pastikan Actions aktif di repo dan token punya scope workflow).');
    job.runId = run.id;
    stage(job, 'Build di server', 'run');
    const started = Date.now();
    let errs = 0;
    for (;;) {
      checkAbort(job);
      if (Date.now() - started > cfg.buildTimeoutMinutes * 60e3) {
        await job.gh.cancelRun(run.id);
        throw new BuildError(`Build melebihi batas waktu ${cfg.buildTimeoutMinutes} menit dan dihentikan.`, { pub: true });
      }
      try {
        run = await job.gh.getRun(run.id);
        const js = await job.gh.getJobs(run.id);
        if (js[0]) {
          job.ghJob = js[0];
          job.steps = (js[0].steps || []).filter((s) => !/^(Set up job|Complete job|Post )/.test(s.name));
        }
        errs = 0;
        refresh(job);
        const st = js[0]?.steps || [];
        const upl = st.find((x) => /Upload hasil/.test(x.name));
        const lg = st.find((x) => /Upload log/.test(x.name));
        if (upl && upl.status === 'completed' && upl.conclusion === 'success') return { ...run, status: 'completed', conclusion: 'success', early: true };
        if (st.some((x) => x.conclusion === 'failure') && lg && lg.status === 'completed') return { ...run, status: 'completed', conclusion: 'failure', early: true };
        if (run.status === 'completed') return run;
      } catch (e) {
        if (++errs >= 8) throw new BuildError('Gagal memantau Actions berulang kali: ' + e.message);
      }
      await wait(job, 5000);
    }
  }

  async function collectLog(job) {
    let text = '';
    try {
      const rel = await job.gh.getRelease(job.release.id);
      const a = (rel.assets || []).find((x) => x.name === 'log.txt');
      if (a) { const p = path.join(job.dir, 'log.txt'); await job.gh.downloadAsset(a, p, {}); text = await fsp.readFile(p, 'utf8'); }
    } catch {}
    if (!text && job.ghJob) {
      try { const p = path.join(job.dir, 'joblog.txt'); await job.gh.downloadJobLog(job.ghJob.id, p); text = (await fsp.readFile(p, 'utf8')).split('\n').slice(-4000).join('\n'); } catch {}
    }
    return scrub(text);
  }

  // Pesan penyebab tetap bersih (tanpa path/nama server). Log LENGKAP (sudah disamarkan dari token/password)
  // dikirim sebagai LAMPIRAN .zip ke user yang build-nya gagal -- bukan link GitHub.
  async function reportFailure(job) {
    const log = await collectLog(job);
    // Prioritas utama: error KODE PROJECT dengan file + baris + cuplikan asli (lebih berguna
    // daripada teks Gradle/workflow generik) -- ini yang langsung menunjuk ke kode user.
    const codes = codeContexts(log);
    const d = codes.length ? { kind: codes.length === 1 && /\.dart:/.test(log) ? 'dart_code' : 'project_code', infra: false, user: 'Ada error pada kode project kamu.', tip: 'Perbaiki baris yang ditunjuk di bawah, lalu kirim ulang ZIP-nya.' } : classify(log);
    const rawStep = (job.steps || []).find((s) => s.conclusion === 'failure')?.name || '';
    const failedStep = /Ringkasan/.test(rawStep) ? 'Build' : rawStep.replace(/^[^\p{L}\p{N}]+/u, '');
    let msg = `❌ <b>BUILD GAGAL</b>\n🆔 <code>${job.id}</code> • ${label(job)}\n\n${esc(d.user)}`;
    if (codes.length) {
      for (const c of codes) {
        msg += `\n\n📄 <b>${esc(c.file)}</b> baris <b>${esc(c.line)}</b>${c.msg ? `\n<i>${esc(c.msg)}</i>` : ''}\n<pre>${esc(c.snippet.join('\n')).slice(0, 700)}</pre>`;
      }
    } else {
      const hints = cfg.showProjectErrors !== false && !d.infra ? (d.showErrors ? projectErrors(log) : causeLines(log)) : [];
      if (hints.length) msg += `\n\n<b>Penyebab:</b>\n<pre>${esc(hints.join('\n'))}</pre>`;
      else if (d.kind === 'unknown' && failedStep) msg += `\n🧱 Tahap yang gagal: <b>${esc(failedStep)}</b>`;
    }
    if (d.tip) msg += `\n\n💡 ${esc(d.tip)}`;
    await send(job.chatId, msg);
    if (log && log.trim()) {
      try {
        const zipBuf = makeZip([{ name: `log-${job.id}.txt`, data: log }]);
        await tg.sendDocument(job.chatId, { source: zipBuf, filename: `log-${job.id}.zip` }, { caption: '📦 Log build lengkap (terlampir sebagai ZIP, bukan link GitHub)' });
      } catch (e) { console.error('[log zip]', e.message); }
    }
    db.addFailure({ id: job.id, userId: job.userId, kind: d.kind, infra: d.infra, target: job.target, mode: job.mode, at: Date.now(), server: job.srv?.id, flutter: cfg.flutterVersion });
    if (cfg.notifyOwnerOnBuildFail !== false) notify(`⚠️ Build <code>${job.id}</code> gagal • <b>${d.kind}</b> ${d.infra ? '(sisi server)' : '(sisi project)'} • user <code>${job.userId}</code>\n💡 ${esc(d.ownerTip)}`);
    return d;
  }

  // ---------- alur utama ----------
  async function run(job) {
    let refund = true, outcome = 'failed';
    try {
      // 1. unduh
      stage(job, 'Unduh ZIP', 'run');
      const zip = path.join(job.dir, 'project.zip');
      let size;
      try { size = await fetchSource(job, zip); }
      catch (e) { if (job.aborted) throw new AbortError(job.aborted); throw new BuildError('Gagal mengunduh ZIP: ' + scrub(e.message), { pub: true }); }
      checkAbort(job);
      stage(job, 'Unduh ZIP', 'ok', fmtBytes(size));

      // 2. validasi
      stage(job, 'Validasi ZIP', 'run');
      let info;
      try { info = await validateZip(zip, { maxEntries: cfg.limits.maxEntries, maxUncompressed: cfg.limits.maxUncompressedBytes }); }
      catch (e) { throw new BuildError('ZIP ditolak: ' + e.message, { pub: true }); }
      checkAbort(job);
      job.kind = info.kind;
      if (job.target === 'web' && info.kind !== 'flutter') throw new BuildError('Build Web hanya untuk project Flutter. Untuk project Android native gunakan ⚡ Build Cepat.', { pub: true });
      const baseDir = info.root;
      stage(job, 'Validasi ZIP', 'ok', `${info.kind === 'android' ? 'Android' : 'Flutter'} • ${info.entries} file${baseDir !== '.' ? ' • folder: ' + baseDir : ''}${info.symlinks ? ` • ${info.symlinks} symlink diabaikan` : ''}`);

      // 3-4. upload ke server build + jalankan workflow (pindah server otomatis jika gagal)
      const tried = new Set();
      let lastErr = null;
      for (;;) {
        const srv = pool.pick(tried);
        if (!srv) {
          if (tried.size) notify(`🔴 Semua server build gagal untuk job <code>${job.id}</code>: ${esc(scrub(lastErr?.message || '')).slice(0, 250)}`);
          throw new BuildError(tried.size ? 'Semua server build sedang bermasalah. Credit kamu dikembalikan, coba lagi sebentar lagi.' : 'Semua server build sedang penuh atau tidak aktif. Coba lagi sebentar lagi.', { pub: true, kind: 'servers', infra: true });
        }
        tried.add(srv.id);
        job.gh = srv.gh; job.srv = srv; job.held = srv; pool.acquire(srv);
        stage(job, 'Upload ke server build', 'run', tried.size > 1 ? 'pindah server' : '');
        try {
          job.release = await job.gh.createRelease('job-' + job.id, 'Job ' + job.id);
          let lastP = 0;
          await job.gh.uploadAsset(job.release.id, zip, 'project.zip', (s, t) => {
            if (Date.now() - lastP > 2500) { lastP = Date.now(); stage(job, 'Upload ke server build', 'run', `${fmtBytes(s)} / ${fmtBytes(t)}`); }
          }, job.ac.signal);
          checkAbort(job);
          stage(job, 'Upload ke server build', 'ok');
          stage(job, 'Build di server', 'run', 'memulai...');
          job.dispatched = true;
          await job.gh.dispatch({ job_id: job.id, target: job.target === 'web' ? 'web' : 'apk', mode: job.mode, flutter_version: cfg.flutterVersion || '3.38.x', free_disk: size > 300 * 1024 * 1024 ? 'true' : 'false', fast: job.target === 'auto' && cfg.quickShrink === false ? 'true' : 'false', small: cfg.smallApk !== false && job.mode === 'release' ? 'true' : 'false' });
          pool.markOk(srv);
          break;
        } catch (e) {
          job.dispatched = false;
          if (job.aborted) throw new AbortError(job.aborted);
          if (e instanceof AbortError) throw e;
          lastErr = e;
          console.error(`[job ${job.id}] server ${srv.name} gagal:`, e.message);
          if (job.release) { job.gh.deleteRelease(job.release.id, 'job-' + job.id).catch(() => {}); job.release = null; }
          pool.release(srv); job.held = null;
          pool.markFail(srv, e);
          stage(job, 'Upload ke server build', 'fail', 'mencoba server lain');
        }
      }
      await fsp.rm(zip, { force: true }); // hemat disk panel
      const result = await waitRun(job);

      if (result.conclusion !== 'success') {
        if (result.conclusion === 'cancelled' && job.aborted) throw new AbortError(job.aborted);
        job.buildFailed = true;
        const diag = await reportFailure(job);
        refund = diag.infra ? true : cfg.refundOnBuildError;
        return;
      }

      // 5. ambil & verifikasi hasil
      stage(job, 'Mengambil hasil build', 'run');
      const want = job.target === 'web' ? 'result.zip' : 'result.apk';
      const rel = await job.gh.getRelease(job.release.id);
      const asset = (rel.assets || []).find((a) => a.name === want);
      if (!asset || !asset.size) throw new BuildError(`Workflow sukses tetapi file hasil (${want}) tidak ada / kosong.`);
      let sizeNote = '';
      const sizeAsset = (rel.assets || []).find((a) => a.name === 'size.txt');
      if (sizeAsset && job.target !== 'web') {
        try {
          const sp = path.join(job.dir, 'size.txt');
          await job.gh.downloadAsset(sizeAsset, sp, {});
          sizeNote = (await fsp.readFile(sp, 'utf8')).replace(/\s+/g, ' ').trim().slice(0, 160);
        } catch {}
      }
      if (job.siteName) { // owner: deploy hasil web ke Netlify
        const zipOut = path.join(job.dir, 'site.zip');
        stage(job, 'Mengambil hasil build', 'run');
        await job.gh.downloadAsset(asset, zipOut, { signal: job.ac.signal });
        checkAbort(job);
        stage(job, 'Mengambil hasil build', 'ok', fmtBytes(asset.size));
        stage(job, 'Deploy ke Netlify', 'run', job.siteName);
        const prev = db.d.sites[job.siteName];
        let r;
        try { r = await netlify.deploy(job.siteName, zipOut, prev?.siteId, job.ac.signal); }
        catch (e) { if (job.aborted) throw new AbortError(job.aborted); throw new BuildError(e.message, { pub: /sudah dipakai|terlalu besar/.test(e.message) }); }
        stage(job, 'Deploy ke Netlify', 'ok');
        db.d.sites[job.siteName] = { userId: prev?.userId || job.userId, url: r.url, siteId: r.siteId, at: Date.now() };
        db.save(); db.settle(job.id); refund = false; outcome = 'success';
        await send(job.chatId, `✅ <b>WEB TERPUBLIKASI</b>\n━━━━━━━━━━━━━━\n🌍 Nama: <b>${esc(job.siteName)}</b>\n🔗 <code>${esc(r.url)}</code>\n⏱ ${fmtDur(Date.now() - job.t0)}${r.ready ? '' : '\n\n<i>Deploy masih diproses Netlify, tunggu sebentar lalu buka URL.</i>'}\n\n🙏 Terima kasih sudah menggunakan <b>${esc(cfg.botBuildName || 'bot ini')}</b>`, { disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: '🌍 Buka Situs', url: r.url }]] } });
        return;
      }
      const outName = job.target === 'web' ? `web-${job.id}.zip` : `app-${job.mode}-${job.id}.apk`;
      const outPath = path.join(job.dir, outName);

      const tooBig = asset.size > tgLimit;
      const viaMt = tooBig && !!mt?.ready && asset.size <= MT_MAX; // > batas Bot API -> kirim langsung lewat MTProto
      const githubLinkFallback = async () => { // hasil besar tak bisa dikirim: user tidak diberi link GitHub
        job.keepRelease = true;
        db.settle(job.id); refund = false; outcome = 'success';
        await send(job.chatId, `✅ <b>BUILD BERHASIL</b>\nUkuran hasil <b>${fmtBytes(asset.size)}</b> terlalu besar untuk dikirim otomatis saat ini.\nOwner sudah diberi tahu dan akan mengirimkannya kepadamu. ${esc(cfg.ownerUsername)}`);
        notify(`📦 Build <code>${job.id}</code> (user <code>${job.userId}</code>) berhasil tetapi file ${fmtBytes(asset.size)} tidak bisa dikirim ke user.\nFile disimpan ${cfg.retainHours} jam: ${esc(asset.browser_download_url)}\n💡 Aktifkan api_id/api_hash atau MediaFire agar file besar terkirim otomatis.`);
      };

      if (tooBig && !viaMt && !mf.enabled) {
        await githubLinkFallback();
      } else {
        const got = await job.gh.downloadAsset(asset, outPath, { signal: job.ac.signal });
        const st = await fsp.stat(outPath);
        if (!st.size || st.size !== asset.size || got !== asset.size) throw new BuildError('File hasil rusak/tidak lengkap saat diunduh.');
        if (job.target !== 'web') {
          const fd = await fsp.open(outPath, 'r'); const b = Buffer.alloc(2); await fd.read(b, 0, 2, 0); await fd.close();
          if (b.toString() !== 'PK') throw new BuildError('File hasil bukan APK yang valid.');
        }
        checkAbort(job);
        stage(job, 'Mengambil hasil build', 'ok', fmtBytes(st.size));

        // upload otomatis ke MediaFire -> link
        let link = '', mfNote = '';
        if (mf.enabled) {
          stage(job, 'Upload ke MediaFire', 'run');
          try {
            link = await mf.upload(outPath, outName, { signal: job.ac.signal, onProgress: (s, t) => stage(job, 'Upload ke MediaFire', 'run', `${fmtBytes(s)} / ${fmtBytes(t)}`) });
            stage(job, 'Upload ke MediaFire', 'ok');
          } catch (e) {
            if (job.aborted) throw new AbortError(job.aborted);
            console.error('[mediafire]', e.message);
            stage(job, 'Upload ke MediaFire', 'fail');
            mfNote = `\n⚠️ Upload MediaFire gagal: ${esc(scrub(e.message)).slice(0, 160)}`;
          }
        }

        if (tooBig && !viaMt && !link) {
          await githubLinkFallback();
        } else {
          db.settle(job.id); refund = false; outcome = 'success';
          const caption = `✅ <b>BUILD BERHASIL</b>\n📦 ${label(job)}\n📏 ${fmtBytes(st.size)} • ⏱ ${fmtDur(Date.now() - job.t0)}\n💳 Sisa credit: <b>${esc(db.creditText(job.userId))}</b>${sizeNote ? `\n📊 Isi APK: ${esc(sizeNote)}` : ''}\n\n🙏 Terima kasih sudah menggunakan <b>${esc(cfg.botBuildName || 'bot ini')}</b>${link ? `\n\n🔗 <b>Link MediaFire:</b>\n<code>${esc(link)}</code>` : ''}${mfNote}`;
          const markup = link ? { inline_keyboard: [[{ text: '⬇️ Download (MediaFire)', url: link }]] } : undefined;
          if (viaMt) {
            stage(job, 'Mengirim ke Telegram', 'run');
            try {
              await mt.sendFile(job.userId, outPath, outName, { caption: caption.slice(0, 1000), onProgress: (s, t) => stage(job, 'Mengirim ke Telegram', 'run', `${fmtBytes(s)} / ${fmtBytes(t)}`) });
              stage(job, 'Mengirim ke Telegram', 'ok');
            } catch (e) {
              console.error('[mt.sendFile]', e.message);
              stage(job, 'Mengirim ke Telegram', 'fail');
              if (link) await send(job.chatId, caption + `\n⚠️ Kirim langsung gagal (${esc(scrub(e.message)).slice(0, 100)}), pakai link di atas.`, { reply_markup: markup, disable_web_page_preview: true });
              else await githubLinkFallback();
            }
          } else if (tooBig) await send(job.chatId, caption, { reply_markup: markup, disable_web_page_preview: true });
          else await tg.sendDocument(job.chatId, { source: fs.createReadStream(outPath), filename: outName }, { parse_mode: 'HTML', caption, reply_markup: markup });
        }
      }
    } catch (e) {
      if (e instanceof AbortError) {
        outcome = e.reason;
        const text = e.reason === 'maintenance' ? `🔧 <b>${MAINT_TEXT}</b>\n\n💳 Credit kamu sudah dikembalikan.`
          : e.reason === 'user' ? '🚫 <b>Build dibatalkan.</b>\n💳 Credit kamu sudah dikembalikan.'
          : e.reason === 'shutdown' ? '♻️ <b>Bot sedang restart.</b> Build dihentikan dan credit dikembalikan. Silakan coba lagi sebentar lagi.'
          : '⏱ <b>Build dihentikan (timeout).</b>\n💳 Credit kamu sudah dikembalikan.';
        await send(job.chatId, text);
      } else {
        console.error(`[job ${job.id}]`, e);
        const pub = e instanceof BuildError && e.pub;
        const reason = pub ? scrub(e.message).slice(0, 400) : 'Terjadi kendala pada server build.';
        await send(job.chatId, `❌ <b>BUILD GAGAL</b>\n🆔 <code>${job.id}</code>\n\n${esc(reason)}\n💳 Credit kamu dikembalikan.${pub ? '' : '\nSilakan coba lagi sebentar lagi.'}`);
        db.addFailure({ id: job.id, userId: job.userId, kind: e.kind || (pub ? 'user_input' : 'internal'), infra: e.infra ?? !pub, target: job.target, mode: job.mode, at: Date.now(), server: job.srv?.id, flutter: cfg.flutterVersion });
        if (!pub && cfg.notifyOwnerOnBuildFail !== false) notify(`⚠️ Job <code>${job.id}</code> gagal (internal): ${esc(scrub(e.message || String(e))).slice(0, 300)}`);
      }
    } finally {
      job.done = true;
      if (job.held) { pool.release(job.held); job.held = null; }
      clearInterval(job.timer); clearTimeout(job.guard);
      const refunded = refund ? db.refund(job.id) : false;
      if (outcome === 'success') db.settle(job.id);
      if (job.buildFailed && refunded) await send(job.chatId, '💳 Credit dikembalikan.');
      if (job.buildFailed && !refunded && !cfg.refundOnBuildError) await send(job.chatId, '💳 Credit tetap terpakai karena build gagal akibat kode project.');
      // batalkan run yang masih menggantung
      if (job.aborted && job.gh) {
        try { const r = job.runId ? { id: job.runId } : (job.dispatched ? await job.gh.findRun(job.id) : null); if (r) await job.gh.cancelRun(r.id); } catch {}
      }
      const final = outcome === 'success' ? '✅ Selesai' : outcome === 'failed' ? '❌ Gagal' : '🚫 Dihentikan';
      await edit(job, `${render(job).split('\n')[0].replace('BUILD BERJALAN', 'BUILD SELESAI')}\n🆔 <code>${job.id}</code> • ${label(job)}\n⏱ ${fmtDur(Date.now() - job.t0)}\n${final}`, { inline_keyboard: [] });
      db.addHistory({ id: job.id, userId: job.userId, target: job.target, mode: job.mode, state: outcome === 'success' ? 'success' : outcome === 'failed' ? 'failed' : 'aborted', at: Date.now(), dur: Date.now() - job.t0 });
      // bersihkan file lokal & release GitHub
      try { const d = path.resolve(job.dir); if (d.startsWith(root + path.sep)) await fsp.rm(d, { recursive: true, force: true }); } catch {}
      if (job.release && !job.keepRelease) job.gh.deleteRelease(job.release.id, 'job-' + job.id).catch(() => {});
      jobs.delete(job.id);
    }
  }

  function start(job) {
    job.dir = path.resolve(root, job.id);
    if (!job.dir.startsWith(root + path.sep)) throw new Error('Path job tidak valid');
    fs.mkdirSync(job.dir, { recursive: true });
    job.t0 = Date.now(); job.local = []; job.ac = new AbortController(); job.aborted = null;
    jobs.set(job.id, job);
    if (jobs.size > (db.d.settings.peakConcurrent || 0)) { db.d.settings.peakConcurrent = jobs.size; db.save(); }
    job.timer = setInterval(() => refresh(job), 5000);
    // pengaman terakhir: job tidak pernah boleh menggantung selamanya
    job.guard = setTimeout(() => abort(job.id, 'timeout'), (cfg.buildTimeoutMinutes + 15) * 60e3);
    refresh(job, true);
    run(job).catch((e) => console.error('[run]', e));
  }

  function abort(id, reason) {
    const job = jobs.get(id);
    if (!job || job.done) return false;
    job.aborted = reason;
    try { job.ac.abort(); } catch {}
    if (job.runId && job.gh) job.gh.cancelRun(job.runId);
    return true;
  }
  function abortAll(reason) { let n = 0; for (const id of [...jobs.keys()]) if (abort(id, reason)) n++; return n; }

  return {
    start, abort, abortAll,
    get: (id) => jobs.get(id),
    count: () => jobs.size,
    userActive: (uid) => [...jobs.values()].some((j) => j.userId === uid),
    activeTags: () => [...jobs.keys()].map((i) => 'job-' + i),
    MAINT_TEXT,
  };
}

module.exports = { createBuilder, MAINT_TEXT };
