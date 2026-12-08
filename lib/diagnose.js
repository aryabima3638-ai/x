// Menganalisis log build SECARA INTERNAL lalu menghasilkan ringkasan penyebab yang aman ditampilkan.
// Log mentah, path runner, dan link GitHub TIDAK PERNAH dikirim ke siapa pun.

const RULES = [
  {
    kind: 'network', infra: true,
    re: /downloading artifacts from the network|Gradle threw an error while downloading|Could not (GET|HEAD|download|read)|Connection (reset|refused|timed out)|Read timed out|Connect timed out|Premature end|Remote host terminated|Received status code 5\d\d|SSLHandshakeException|UnknownHostException|Unable to download|Failed to download|Unexpected end of stream/i,
    user: 'Server build gagal mengunduh dependensi dari internet (gangguan jaringan sementara). Sudah dicoba ulang otomatis.',
    tip: 'Coba build lagi beberapa menit lagi. Credit kamu dikembalikan.',
    ownerTip: 'Gangguan jaringan di runner. Tambah server cadangan agar build dipindah otomatis; jika berulang, cek dependensi project yang host-nya sering down.',
  },
  {
    kind: 'disk', infra: true,
    re: /No space left on device|not enough space/i,
    user: 'Server build kehabisan ruang disk saat membuild project ini.',
    tip: 'Kurangi ukuran project (hapus folder build/ dan aset yang tidak dipakai) lalu coba lagi.',
    ownerTip: 'Disk runner penuh. Project terlalu besar atau cache menumpuk.',
  },
  {
    kind: 'namespace', infra: false,
    re: /Namespace not specified|namespace.{0,40}(not|isn't) (specified|set)/i,
    user: 'Salah satu plugin/modul Android belum mendukung Android Gradle Plugin versi baru (namespace belum diatur).',
    tip: 'Perbarui plugin tersebut di pubspec.yaml ke versi terbaru, lalu kirim ulang.',
    ownerTip: 'Plugin lama vs AGP baru; menurunkan flutterVersion bisa membantu project lama.',
  },
  {
    kind: 'sdk_license', infra: true,
    re: /licen[cs]e.{0,60}not (been )?accepted|Failed to install the following Android SDK packages/i,
    user: 'Server build belum menyetujui lisensi/paket Android SDK yang dibutuhkan project ini.',
    tip: 'Credit dikembalikan. Owner sudah diberi tahu.',
    ownerTip: 'Lisensi/paket Android SDK kurang di runner; project meminta compileSdk/NDK yang belum terpasang.',
  },
  {
    kind: 'signing', infra: false,
    re: /Keystore file .* not found|Failed to read key|keystore.{0,40}(password|tampered)|SigningConfig/i,
    user: 'Pengaturan signing (keystore) pada project bermasalah.',
    tip: 'Hapus pengaturan signing release dari build.gradle atau sertakan keystore-nya. Bot sudah mencoba build Debug.',
    ownerTip: 'Masalah keystore dari sisi project.',
  },
  {
    kind: 'manifest', infra: false,
    re: /Manifest merger failed|Attribute .* is also present at|must be explicitly specified.{0,40}android:exported/i,
    user: 'AndroidManifest bentrok saat digabung (manifest merger gagal).',
    tip: 'Biasanya atribut android:exported belum diisi atau ada plugin dengan versi bentrok. Perbarui plugin atau perbaiki AndroidManifest.xml.',
    ownerTip: 'Manifest merger gagal pada project user.',
  },
  {
    kind: 'duplicate', infra: false,
    re: /Duplicate class|Duplicate resources|Program type already present/i,
    user: 'Ada library/class ganda di project (duplicate class).',
    tip: 'Dua dependensi membawa library yang sama. Samakan versinya atau exclude salah satunya.',
    ownerTip: 'Dependensi ganda pada project user.',
  },
  {
    kind: 'aapt', infra: false,
    re: /AAPT: error|Android resource linking failed|process(Debug|Release)Resources|resource (android:)?attr\/\w+ not found/i,
    user: 'Gagal memproses resource Android (ikon, layout, style, atau manifest).',
    tip: 'Lihat baris penyebab di atas. Paling umum: plugin lama dengan compileSdk baru (bot sudah mencoba perbaikan otomatis), atau ikon/resource hilang dari ZIP — pastikan folder android/app/src/main/res ikut di ZIP.',
    ownerTip: 'Resource Android gagal diproses; biasanya plugin lama vs SDK baru atau resource hilang dari ZIP.',
  },
  {
    kind: 'missing_dep', infra: false,
    re: /Could not find [\w.-]+:[\w.-]+|Could not resolve [\w.-]+:[\w.-]+|Failed to resolve:/i,
    user: 'Salah satu dependensi tidak ditemukan di repositori (versi salah atau library sudah dihapus).',
    tip: 'Periksa versi library/plugin. Library yang hanya ada di jcenter sudah tidak tersedia; ganti ke versi terbaru.',
    ownerTip: 'Dependensi tidak ada di repositori; masalah project user.',
  },
  {
    kind: 'java_version', infra: false,
    re: /Unsupported class file major version|requires Java \d+|invalid source release|Unsupported major\.minor|Android Gradle plugin requires Java/i,
    user: 'Versi Java yang dipakai project tidak cocok dengan JDK 17 di server.',
    tip: 'Atur sourceCompatibility/targetCompatibility ke Java 17 (atau lebih rendah) di build.gradle.',
    ownerTip: 'Project butuh JDK berbeda dari 17.',
  },
  {
    kind: 'gradle_version', infra: false,
    re: /minimum supported version|Gradle version .* (is required|is too old)|Unsupported Gradle|Android Gradle plugin .* requires|requires Gradle|Failed to apply plugin ['"]com\.android|Plugin \[id: ['"]com\.android.*not found|Unsupported class file major version|compileSdk|Android Gradle Plugin/i,
    user: 'Versi Gradle / Android Gradle Plugin di project tidak cocok dengan versi Flutter di server.',
    tip: 'Perbarui bagian Android project: di lokal jalankan flutter upgrade lalu flutter create --platforms=android . lalu ZIP ulang.',
    ownerTip: 'Coba ubah flutterVersion di setting.js: gunakan "latest" untuk project baru, atau "3.35.x" untuk project lama.',
  },
  {
    kind: 'dependency', infra: false,
    re: /version solving failed|Because .* depends on|pub get failed|requires SDK version|current Dart SDK version|Could not find a file named "pubspec\.yaml"/i,
    user: 'Dependensi di pubspec.yaml tidak bisa diselesaikan (konflik versi atau versi SDK Dart tidak cocok).',
    tip: 'Jalankan flutter pub get di lokal sampai sukses, lalu ZIP ulang bersama pubspec.lock.',
    ownerTip: 'Constraint SDK project mungkin tidak cocok dengan flutterVersion server; coba sesuaikan.',
  },
  {
    kind: 'assets', infra: false,
    re: /unable to find (directory|file) .*asset|asset .* does not exist|No file or variants found for asset|Error detected in pubspec\.yaml/i,
    user: 'Ada aset/font di pubspec.yaml yang tidak ditemukan di dalam ZIP.',
    tip: 'Pastikan folder assets dan fonts ikut di ZIP dan path di pubspec.yaml benar (huruf besar/kecil berpengaruh).',
    ownerTip: 'Error aset dari sisi user.',
  },
  {
    kind: 'dart_code', infra: false, showErrors: true,
    re: /\.dart:\d+:\d+: Error:|Compilation failed|Target kernel_snapshot.* failed|Error: (The (getter|method|named parameter)|Undefined|Method not found|A value of type|Expected|Can't)/i,
    user: 'Kode Dart pada project mengandung error kompilasi.',
    tip: 'Jalankan flutter build apk di lokal sampai lolos sebelum mengirim ZIP.',
    ownerTip: 'Error kode dari sisi user; tidak perlu tindakan di server.',
  },
  {
    kind: 'kotlin_java', infra: false, showErrors: true,
    re: /^e: .*\.kt|error: .*\.java|Execution failed for task ':[^']*:compile[^']*(Kotlin|JavaWithJavac)/im,
    user: 'Kode Android (Kotlin/Java) pada project atau salah satu plugin gagal dikompilasi.',
    tip: 'Biasanya versi plugin terlalu lama untuk Flutter/Gradle terbaru. Perbarui plugin di pubspec.yaml lalu coba lagi.',
    ownerTip: 'Plugin lama vs toolchain baru; jika sering terjadi, turunkan flutterVersion.',
  },
  {
    kind: 'r8', infra: false,
    re: /R8|Missing classes|minifyReleaseWithR8|missing_rules/i,
    user: 'Proses shrink (R8/ProGuard) gagal pada build release.',
    tip: 'Coba build Debug, atau tambahkan aturan ProGuard / matikan minify di android/app/build.gradle.',
    ownerTip: 'Masalah shrink pada project user.',
  },
  {
    kind: 'oom', infra: false,
    re: /OutOfMemoryError|Java heap space|GC overhead limit|Metaspace/i,
    user: 'Build kehabisan memori karena project terlalu berat.',
    tip: 'Kurangi ukuran project/aset besar, lalu coba lagi.',
    ownerTip: 'Project berat; runner standar mungkin tidak cukup.',
  },
];
const UNKNOWN = {
  kind: 'unknown', infra: false,
  user: 'Build gagal karena kesalahan yang tidak dikenali.',
  tip: 'Pastikan project bisa di-build di lokal dengan flutter build apk, lalu kirim ulang.',
  ownerTip: 'Penyebab tidak dikenali oleh pendeteksi. Cek manual di tab Actions repo build jika perlu.',
};

// Hanya ekor log yang dianalisis: bagian itu berasal dari percobaan terakhir.
function classify(log) {
  const tail = String(log || '').split('\n').slice(-300).join('\n');
  if (!tail.trim()) return { ...UNKNOWN, kind: 'unknown', user: 'Build gagal dan penyebabnya tidak bisa dibaca.' };
  return RULES.find((r) => r.re.test(tail)) || UNKNOWN;
}

function sanitizeLine(line) {
  let s = String(line).trim();
  s = s.replace(/(?:file:\/\/)?\/home\/runner\/work\/_temp\/w\/app\//g, '');
  s = s.replace(/(?:file:\/\/)?\/home\/runner\/[^\s)'"]*/g, '…');
  s = s.replace(/\s+/g, ' ');
  return s.slice(0, 170);
}

// Error kompilasi dari KODE PROJECT user (tanpa path/nama infrastruktur).
function projectErrors(log, max = 5) {
  const out = [];
  const seen = new Set();
  for (const raw of String(log || '').split('\n')) {
    if (!/(\.dart:\d+:\d+: Error:|^e: .*\.kt|error: .*\.java)/.test(raw)) continue;
    const s = sanitizeLine(raw);
    if (!s || /(?<!com\.)github|runner|token|secret|ghp_/i.test(s) || seen.has(s)) continue;
    seen.add(s); out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

// Penyebab dari blok "What went wrong" (atau baris error terakhir), sudah dibersihkan.
function causeLines(log, max = 8) {
  const lines = String(log || '').split('\n');
  const picked = [];
  let i = -1;
  for (let k = lines.length - 1; k >= 0; k--) if (/What went wrong/.test(lines[k])) { i = k; break; }
  if (i >= 0) {
    for (let k = i + 1; k < lines.length && picked.length < max * 2; k++) {
      if (/^\* Try|^\* Get more help|^BUILD FAILED/.test(lines[k])) break;
      const s = sanitizeLine(lines[k]);
      if (s && !s.startsWith('*')) picked.push(s);
    }
  }
  if (!picked.length) {
    const re = /(error|exception|failed|unable|could not|cannot|not found)/i;
    for (let k = lines.length - 1; k >= 0 && picked.length < max; k--) {
      const s = sanitizeLine(lines[k]);
      if (s && re.test(s)) picked.unshift(s);
    }
  }
  // baris AAPT biasanya penyebab sebenarnya error resource
  const aapt = lines.filter((l) => /AAPT: error|error: resource|Invalid file name|resource .* not found/i.test(l)).map(sanitizeLine).filter(Boolean).slice(0, 3);
  for (const a of aapt) if (!picked.includes(a)) picked.push(a);
  const seen = new Set();
  return picked.filter((s) => !/(?<!com\.)github|runner|token|secret|ghp_/i.test(s) && !seen.has(s) && seen.add(s)).slice(0, max);
}

// Blok ##KODE-ERROR## yang disisipkan workflow (file + baris + cuplikan kode ASLI project).
// Ini paling diutamakan karena menunjuk langsung ke kode user, bukan teks Gradle/GitHub.
function codeContexts(log, max = 3) {
  const lines = String(log || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (lines[i].trim() !== '##KODE-ERROR##') continue;
    const rec = { file: '', line: '', msg: '', snippet: [] };
    let j = i + 1;
    for (; j < lines.length && lines[j].trim() !== '##SNIPPET-START##'; j++) {
      const l = lines[j];
      if (l.startsWith('FILE:')) rec.file = l.slice(5).trim();
      else if (l.startsWith('LINE:')) rec.line = l.slice(5).trim();
      else if (l.startsWith('MSG:')) rec.msg = l.slice(4).trim();
    }
    for (j++; j < lines.length && lines[j].trim() !== '##SNIPPET-END##'; j++) rec.snippet.push(lines[j]);
    if (rec.file && rec.line) out.push(rec);
    i = j;
  }
  return out;
}

module.exports = { classify, projectErrors, causeLines, codeContexts, sanitizeLine };
