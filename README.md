# 🤖 Flutter SC Builder (Telegram → APK / Web)

Bot Telegram yang menerima ZIP project Flutter lalu membuild **APK (Release/Debug)** atau **Web**.
Bot berjalan di **panel (Pterodactyl)**, proses compile dikerjakan **GitHub Actions (ubuntu-latest)**.

> Panel hanya menjalankan bot (ringan). Flutter/Android SDK TIDAK perlu ada di panel.

## Alur kerja
`ZIP (file/link, s/d 2GB)` → validasi aman → upload ke **GitHub Release** (asset maks 2GB) → workflow build → hasil APK/ZIP diambil → dikirim ke user → release & file sementara dihapus.

## File
| File | Fungsi |
|---|---|
| `index.js` | Menu utama, role, credit, maintenance, command |
| `package.json` | Dependency & `npm start` untuk panel |
| `telegram.js` | **ID owner Telegram** (hanya ID ini yang boleh maintenance) |
| `setting.js` | Token bot, foto URL, channel, GitHub, limit |
| `lib/builder.js` | Siklus job, progres nyata, log error, refund, anti-stuck |
| `lib/github.js` | Release, upload 2GB, dispatch, polling Actions |
| `lib/mtproto.js` | Unduh ZIP besar via MTProto (api_id/api_hash) |
| `lib/mediafire.js` | Upload hasil build ke MediaFire → link |
| `lib/netlify.js` | Deploy situs web ke Netlify |
| `lib/servers.js` | Pool server build (banyak repo GitHub, failover) |
| `lib/diagnose.js` | Diagnosa penyebab build gagal (tanpa membocorkan log) |
| `lib/prayer.js` | Broadcast otomatis 5 waktu sholat (Aladhan API) |
| `lib/gemini.js` | Copy Dart (AI): edit kode Dart meniru gambar referensi via Gemini |
| `lib/zip.js` | Validasi ZIP (zip-slip, symlink, enkripsi, ukuran) |
| `lib/db.js` | Database JSON atomik (user, role, credit) |
| `.github/workflows/build.yml` | Workflow build (di-push otomatis ke repo oleh bot) |

## Instalasi
1. **Buat bot** di @BotFather → salin token.
2. **Buat channel**, jadikan bot **admin** channel.
3. **Buat repo GitHub** (boleh private) dan isi minimal 1 commit (mis. README).
4. **Buat token GitHub**: Classic PAT scope `repo` + `workflow` (atau fine-grained: Contents, Actions, Workflows = Read & Write).
5. Edit **`telegram.js`** → ID Telegram owner. Edit **`setting.js`** → token bot, `photoUrl`, `channel`, `github`.
6. Upload semua file ke panel. Egg **Node.js 18 atau lebih baru**. Startup: `npm install && node index.js` (atau `npm start`).
7. Saat start, bot otomatis memasang/memperbarui `build.yml` di repo. Cek log: `[GitHub] build.yml dibuat`.

## Role & Command
| Role | Hak |
|---|---|
| 👤 Member | Semua fitur build, **5 credit gratis**; habis → reset 24 jam |
| 💼 Reseller | Build **unlimited** + `/addcredit` |
| 👑 Owner | Semua + `/address`, `/addowner`, maintenance, broadcast |

- `/addcredit ID [jumlah]` — reseller & owner (default 5; reseller maks 100/command)
- `/address ID` — owner: naikkan member → reseller
- `/addowner ID` — owner: jadikan owner
- `/gencode`, `/codes`, `/delcode`, `/redeem`
- `/delreseller ID`, `/broadcast teks`, `/maintenance on|off`, `/id`, `/menu`, `/cancel`
- User biasa yang memakai command terlarang mendapat teks **WARNING**.

## Maintenance
Dinyalakan dari **Panel Owner** atau `/maintenance on` — **hanya ID di `telegram.js`**. Semua build yang sedang jalan dihentikan (run GitHub dibatalkan), credit dikembalikan, user melihat:
`MAAF BOT SEDANG DITUTUP OLEH OWNER DIKARENAKAN ADA SEDIKIT MASALAH`
Build baru ditolak sampai maintenance dimatikan.

## 🔗 Link MediaFire otomatis
Setelah build selesai, hasil (APK / ZIP web) otomatis di-upload ke **MediaFire** dan dikirim sebagai **link** + tombol ⬇️ Download. Bila hasil kecil, file juga tetap dikirim langsung di Telegram; bila besar (> batas Telegram), user menerima link saja.
- Isi `mediafire.email`, `mediafire.password`, `mediafire.appId` (+ `apiKey` jika ada, + `folderKey` opsional) di `setting.js`. Kosongkan/biarkan `ISI_...` untuk menonaktifkan.
- Jika upload MediaFire gagal: file tetap dikirim lewat Telegram (atau link GitHub jika terlalu besar) disertai alasan gagalnya.
- Password hanya dipakai di panel kamu dan otomatis disamarkan dari pesan error/log.

## 🖥 Server Build (khusus OWNER)
Satu **server** = satu repo GitHub + token yang menjalankan Actions. Server utama diisi di `setting.js`; owner bisa **menambah server lain** langsung dari bot, jadi build berjalan lebih banyak sekaligus dan tidak bergantung pada satu akun.
- Tambah: Panel Owner → 🖥 Server Build → ➕ Tambah Server, kirim `TOKEN owner/repo [branch]` (atau `/addserver TOKEN owner/repo [branch]`). Bot menguji akses tulis, memasang `build.yml`, dan **menghapus pesan berisi token**.
- Token: GitHub PAT scope `repo` + `workflow`. Repo boleh private, minimal 1 commit.
- Kelola: 🔄 Tes, ⏸/▶️ Nonaktifkan/Aktifkan, 🗑 Hapus (server utama hanya bisa dinonaktifkan). Command: `/servers`, `/testserver ID`, `/delserver ID`.
- **Bagi beban otomatis** ke server paling ringan (`perServerConcurrent` build per server; kapasitas total = jumlah server aktif × angka itu).
- **Failover**: jika upload/dispatch ke satu server gagal (token mati, rate limit, dll), build otomatis pindah ke server lain; server bermasalah dinonaktifkan 10 menit dan owner diberi tahu lewat DM. Jika semua server gagal, credit dikembalikan.
- Token server tambahan disimpan di `data/db.json` pada panel (sama seperti token di `setting.js`), dan disamarkan dari semua pesan/log.

## ZIP besar (sampai 2GB)
- **Upload langsung di Telegram** (butuh `api_id` + `api_hash`): isi `mtproto.apiId` & `mtproto.apiHash` di `setting.js` (ambil di https://my.telegram.org). Bot login lewat MTProto (GramJS) untuk **mengunduh ZIP besar** dan juga **mengirim hasil build besar langsung ke user** (APK debug > 49MB, dll) tanpa link GitHub.
- **Link direct download** (http/https): sampai ~2GB, tanpa setup tambahan.
- Tanpa `api_id/api_hash`, Bot API biasa hanya bisa mengunduh **20MB** dan mengirim **50MB** (tetap bisa pakai link / MediaFire).
- Fallback terakhir untuk hasil besar: link MediaFire (jika diaktifkan), lalu link GitHub (hanya bisa dibuka jika repo public).

## Catatan ZIP
- Folder pembungkus di awal ZIP otomatis dibuang; project dipindah ke base.
- **Symlink** bawaan Flutter (`linux/flutter/ephemeral/.plugin_symlinks`, `ios/.symlinks`, dll) tidak lagi membuat ZIP ditolak: bot mengabaikannya, dan workflow membuang symlink yang menunjuk ke luar project.

## ⏱ Kecepatan build
- **Cache Gradle/Pub selalu tersimpan** (sekali seminggu per kunci), **walau build gagal** — build berikutnya tidak mulai dari nol. Build pertama setelah update tetap lebih lama karena cache masih kosong; setelah itu jauh lebih cepat.
- Tidak lagi mengunduh semua engine Android (`flutter precache` dihapus) — hanya yang dibutuhkan.
- JDK 17 bawaan runner dipakai (tanpa unduh); pembersihan disk runner hanya untuk ZIP > 300MB.
- **Bot tidak menunggu penutup workflow**: begitu APK/hasil sudah di-upload, langsung dikirim ke user (penyimpanan cache berjalan di belakang).
- **⚡ Build Cepat** memakai shrink R8 (APK kecil). Ingin lebih cepat dengan APK jauh lebih besar: `quickShrink: false` di `setting.js`.
- Progres menampilkan **durasi tiap langkah**, jadi terlihat langkah mana yang paling lama.

## ✨ Copy Dart (AI) — semua user
Tombol **✨ Copy Dart (AI)**: user mengirim file `.dart`, lalu gambar referensi desain UI, dan **Gemini** mengembalikan kode Dart yang disesuaikan supaya tampilannya meniru gambar tersebut (warna, layout, komponen), sambil mempertahankan struktur/logika yang ada.
1. Kirim file `.dart` (maks 200KB)
2. Kirim gambar referensi (foto atau file gambar, maks 8MB)
3. Bot mengirim balik `<nama>_ai.dart` berisi kode hasil AI

**Setup:** isi `gemini.apiKey` di `setting.js` (API key gratis di https://aistudio.google.com/apikey). Model bisa diganti lewat `gemini.model` (default `gemini-2.5-flash`).
**Biaya:** `copyDartCost` credit per pemakaian (default 1; reseller/owner gratis; isi `0` untuk gratiskan semua orang). Kalau gagal (API key salah, diblokir filter keamanan, dll), credit dikembalikan otomatis dan bot menjelaskan penyebabnya.

## 💡 Rekomendasi Fitur (semua user → owner)
Tombol **💡 Rekomendasi Fitur** di menu utama: user menulis ide fiturnya, lalu bot meneruskannya ke owner.
- Ide dikirim sebagai **DM ke semua owner** dan tersimpan di daftar (sampai 500 ide terakhir).
- Owner melihat lewat Panel Owner → 💡 Ide dari User, atau `/fiturlist`. Tiap ide bisa dilihat detail dan dihapus (`/hapusfitur ID`).
- Batasan sederhana anti-spam: minimal 5 karakter, maksimal 500 karakter, dan jeda 2 menit antar kiriman per user.
- **Ide ini murni untuk owner baca dan putuskan sendiri** — bot tidak otomatis membangun atau memasang fitur apa pun dari ide yang masuk.

## 🕌 Waktu Sholat (khusus OWNER)
Panel Owner → 🕌 Waktu Sholat (atau `/sholat on|off`): saat **AKTIF**, bot otomatis mengirim pesan ke **semua user terverifikasi** tepat saat masuk salah satu dari **5 waktu wajib** — Subuh, Dzuhur, Ashar, Maghrib, Isya.
- Jadwal diambil dari **Aladhan API** (gratis, tanpa API key), metode `20` = Kemenag RI.
- **Real-time**: bot mengecek setiap 20 detik, membandingkan jam saat ini (sesuai `timezone`) dengan jadwal hari itu, dan mengirim tepat saat jam-nya cocok — masing-masing waktu hanya **sekali** per hari.
- **Lokasi** diatur di `setting.js` → `prayerTimes`: `city`, `country`, `timezone` (nama zona IANA, mis. `Asia/Jakarta`), `method` (ganti jika target di luar Indonesia), `school` (0 Syafi'i / 1 Hanafi untuk Ashar). Ubah lalu restart bot.
- Menu menampilkan jadwal hari ini untuk dicek sebelum mengaktifkan.
- Status on/off tersimpan dan tetap menyala setelah bot di-restart.

## 📦 Ukuran APK
Target: APK hasil build sedekat mungkin dengan build lokal, tidak membengkak.
- **`minSdk` project tidak lagi dinaikkan di awal.** Dulu bot memaksa minSdk ≥ 24, yang membuat library native (`.so`) disimpan tanpa kompresi di APK (lebih besar belasan MB) dan memutus HP lama. Sekarang dinaikkan **hanya jika** plugin memintanya, dan hanya sampai angka yang diminta.
- **Shrink R8 + resource shrinker aktif** (di update sebelumnya sempat dimatikan demi kecepatan).
- **Library native dikompres di dalam APK** untuk release (`smallApk: true`) lewat `useLegacyPackaging`.
- APK Flutter hanya arm64 (HP modern); Debug otomatis jauh lebih besar (±3×) — pakai Release untuk ukuran kecil.
- Pesan hasil menampilkan **rincian isi APK** (assets / lib / dex / res dan status kompresi `.so`) supaya jelas apa yang paling besar. Kalau `assets` yang dominan, ukuran itu berasal dari gambar/font/video di project dan tidak bisa dikecilkan oleh build.

## Versi Flutter
Satu versi untuk semua build, diatur di `setting.js` → `flutterVersion` (default `3.38.x`; isi `latest` untuk stable terbaru). Tidak ada fallback ke versi lain; retry otomatis hanya untuk jaringan, R8, minSdk, dan validasi Gradle.

## Jika build gagal
Log GitHub **tidak dilihat siapa pun secara langsung di GitHub, dan tidak ada link GitHub yang dikirim ke siapa pun**. Yang dikirim ke user:
- **Prioritas utama: error kode project asli.** Kalau build gagal karena error Dart/Kotlin/Java, workflow mengutip langsung dari file project di server build — **nama file, nomor baris, dan cuplikan kode di sekitarnya** (bukan teks Gradle/workflow generik). Contoh: `lib/dashboard_page.dart baris 100` beserta 7 baris kode di sekitarnya dan baris yang error ditandai `>>`.
- Kalau bukan error kode (jaringan server, versi Gradle/AGP, dependensi, plugin, aset hilang, dll), bot tetap menjelaskan penyebabnya dalam bahasa biasa beserta saran perbaikan.
- **Log build lengkap sebagai lampiran file `.zip`** langsung dari bot (bukan link ke GitHub). Isinya satu file `.txt` berisi log yang sudah **disamarkan dari token/password** (bot token, token GitHub, token server lain, password MediaFire, token Netlify) sebelum dikirim. Kalau log tidak berhasil diambil, lampiran ini dilewati tanpa membuat build gagal.
- Kegagalan sisi server (jaringan, disk, semua server bermasalah) → credit selalu dikembalikan. Kegagalan akibat kode project mengikuti `refundOnBuildError`.
- Owner tetap mendapat DM ringkas berisi jenis penyebab (bukan log) — matikan dengan `notifyOwnerOnBuildFail: false`.
- Matikan baris error kode project pada pesan ringkas dengan `showProjectErrors: false` (lampiran ZIP tetap terkirim; hanya cuplikan di pesan yang disembunyikan).

## 💡 Rekomendasi Fitur (semua user → owner)
Tombol **💡 Rekomendasi Fitur** di menu utama: user menulis ide fiturnya, lalu bot meneruskannya ke owner.
- Ide dikirim sebagai **DM ke semua owner** dan tersimpan di daftar (sampai 500 ide terakhir).
- Owner melihat lewat Panel Owner → 💡 Ide dari User, atau `/fiturlist`. Tiap ide bisa dilihat detail dan dihapus (`/hapusfitur ID`).
- Batasan sederhana anti-spam: minimal 5 karakter, maksimal 500 karakter, dan jeda 2 menit antar kiriman per user.
- **Ide ini murni untuk owner baca dan putuskan sendiri** — bot tidak otomatis membangun atau memasang fitur apa pun dari ide yang masuk.

## 🕌 Waktu Sholat (khusus OWNER)
Panel Owner → 🕌 Waktu Sholat (atau `/sholat on|off`): saat **AKTIF**, bot otomatis mengirim pesan ke **semua user terverifikasi** tepat saat masuk salah satu dari **5 waktu wajib** — Subuh, Dzuhur, Ashar, Maghrib, Isya.
- Jadwal diambil dari **Aladhan API** (gratis, tanpa API key), metode `20` = Kemenag RI.
- **Real-time**: bot mengecek setiap 20 detik, membandingkan jam saat ini (sesuai `timezone`) dengan jadwal hari itu, dan mengirim tepat saat jam-nya cocok — masing-masing waktu hanya **sekali** per hari.
- **Lokasi** diatur di `setting.js` → `prayerTimes`: `city`, `country`, `timezone` (nama zona IANA, mis. `Asia/Jakarta`), `method` (ganti jika target di luar Indonesia), `school` (0 Syafi'i / 1 Hanafi untuk Ashar). Ubah lalu restart bot.
- Menu menampilkan jadwal hari ini untuk dicek sebelum mengaktifkan.
- Status on/off tersimpan dan tetap menyala setelah bot di-restart.

## 📦 Ukuran APK
Target: APK hasil build sedekat mungkin dengan build lokal, tidak membengkak.
- **`minSdk` project tidak lagi dinaikkan di awal.** Dulu bot memaksa minSdk ≥ 24, yang membuat library native (`.so`) disimpan tanpa kompresi di APK (lebih besar belasan MB) dan memutus HP lama. Sekarang dinaikkan **hanya jika** plugin memintanya, dan hanya sampai angka yang diminta.
- **Shrink R8 + resource shrinker aktif** (di update sebelumnya sempat dimatikan demi kecepatan).
- **Library native dikompres di dalam APK** untuk release (`smallApk: true`) lewat `useLegacyPackaging`.
- APK Flutter hanya arm64 (HP modern); Debug otomatis jauh lebih besar (±3×) — pakai Release untuk ukuran kecil.
- Pesan hasil menampilkan **rincian isi APK** (assets / lib / dex / res dan status kompresi `.so`) supaya jelas apa yang paling besar. Kalau `assets` yang dominan, ukuran itu berasal dari gambar/font/video di project dan tidak bisa dikecilkan oleh build.

## Versi Flutter
Satu versi untuk semua build, diatur di `setting.js` → `flutterVersion` (default `3.38.x`; isi `latest` untuk stable terbaru). Tidak ada fallback ke versi lain; retry otomatis hanya untuk jaringan, R8, minSdk, dan validasi Gradle.

## Jika build gagal (tanpa log mentah)
**Log GitHub dan link GitHub tidak dikirim ke siapa pun** (user maupun owner). Bot menganalisis log di dalam, lalu menjelaskan penyebabnya dengan bahasa biasa:
- Jenis penyebab: jaringan server, namespace/plugin lama, signing, manifest, library ganda/hilang, versi Java, versi Gradle/AGP, dependensi (`pubspec`), kode Dart, plugin Kotlin/Java, aset hilang, R8, memori/disk, atau tidak dikenali — masing-masing dengan **saran perbaikan**.
- Penyebab sebenarnya (bagian *What went wrong* / baris error kompilasi) ditampilkan setelah dibersihkan dari path, nama server, token, dan link (maks 5 baris) — tanpa file log dan tanpa link. Matikan lewat `showProjectErrors: false`.
- Kegagalan sisi server (jaringan, disk, semua server bermasalah) → credit **selalu dikembalikan**. Kegagalan akibat kode project mengikuti `refundOnBuildError`.
- Pesan error teknis (token/GitHub/dll) tidak pernah tampil ke user; user hanya melihat pesan umum. Owner mendapat DM ringkas berisi jenis penyebab (matikan dengan `notifyOwnerOnBuildFail: false`).
- Tahap/pesan progres tidak menyebut nama repo atau GitHub.

**Perbaikan otomatis saat retry:** jika build gagal karena resource/namespace plugin lama (`processDebugResources`, `AAPT: error`, `Namespace not specified`, `compile against version N`), workflow memasang init script Gradle yang menaikkan compileSdk plugin ke ≥34 dan mengisi namespace dari AndroidManifest, lalu mengulang build sekali. Hanya dipasang setelah gagal, jadi build yang sudah berjalan normal tidak terpengaruh.

**Ketahanan jaringan di workflow:** `flutter precache --android` dengan retry, timeout & retry repositori Gradle diperpanjang, serta retry otomatis sampai 4× (dengan jeda bertahap dan `gradlew --stop`) untuk error seperti *"Gradle threw an error while downloading artifacts from the network"*.

## ⚡ Build Cepat (semua member)
Tombol **⚡ Build Cepat** di menu utama: member cukup **upload ZIP** (atau kirim link), tanpa memilih apa pun. Bot dan workflow mendeteksi sendiri jenis project:
- **Flutter** (`pubspec.yaml` dengan `sdk: flutter`) → build APK lewat Flutter.
- **Android native** (`settings.gradle` / `settings.gradle.kts`) → build lewat Gradle (`assembleRelease`, atau `assembleDebug`). APK release yang belum bertanda tangan otomatis ditandatangani dengan keystore sementara agar bisa dipasang; jika signing release gagal, otomatis turun ke Debug.
- Folder pembungkus ZIP dibuang otomatis; ZIP yang bukan project Flutter maupun Android ditolak dengan pesan jelas.
- Mode default `quickMode: 'release'` di `setting.js` (`'debug'` lebih cepat). Build Web tetap hanya untuk Flutter.

## Troubleshooting
| Gejala | Solusi |
|---|---|
| `401 Bad credentials` | Token GitHub salah / kedaluwarsa |
| `404` saat dispatch | Repo kosong, nama repo salah, atau token tanpa scope `workflow` |
| Verifikasi gagal | Bot belum admin di channel / `channel.id` salah |
| Workflow tidak muncul | Aktifkan Actions di repo (Settings → Actions) |
| `Gradle` / `compileSdk` error | Lihat log; sering karena dependency project lama vs Flutter stable terbaru |
| Bot tidak jalan | Pastikan Node ≥ 18 dan `npm install` sukses |
