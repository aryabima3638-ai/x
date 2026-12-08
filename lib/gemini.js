// "Copy Dart (AI)": kirim kode Dart + gambar referensi UI ke Gemini, minta kode Dart
// yang disesuaikan supaya tampilannya meniru gambar. Pakai REST generateContent resmi.
const PROMPT = `Kamu adalah asisten pemrograman Flutter/Dart yang ahli membuat UI.
Berikut kode Dart (satu file) dan sebuah gambar referensi desain UI.
Tugasmu: ubah/lengkapi kode Dart ini supaya TAMPILANNYA meniru desain pada gambar referensi
(warna, layout, jenis komponen, spacing) semirip mungkin, sambil mempertahankan struktur,
nama class, dan logika yang sudah ada sebisa mungkin. Jangan menghapus fungsionalitas yang ada
kecuali memang bertentangan dengan desain pada gambar.

ATURAN OUTPUT (WAJIB):
- Keluarkan HANYA kode Dart lengkap yang sudah jadi (seluruh isi file, bukan potongan).
- JANGAN memberi penjelasan, catatan, atau markdown code fence (\`\`\`) apa pun.
- Jika gambar sama sekali bukan desain UI / tidak relevan, tetap kembalikan kode Dart aslinya
  tanpa perubahan.`;

function createGemini(cfg) {
  const c = cfg.gemini || {};
  const enabled = !!c.apiKey && !String(c.apiKey).startsWith('ISI_');
  const model = c.model || 'gemini-2.5-flash';
  const maxDart = 200 * 1024;
  const maxImage = 8 * 1024 * 1024;

  function stripFence(text) {
    let t = String(text || '').trim();
    const m = t.match(/^```[a-zA-Z]*\n([\s\S]*?)\n?```$/);
    if (m) t = m[1].trim();
    return t;
  }

  async function editDartWithImage({ dartCode, imageBuffer, mimeType }) {
    if (!enabled) throw new Error('Gemini belum diatur di setting.js (gemini.apiKey kosong).');
    if (Buffer.byteLength(dartCode, 'utf8') > maxDart) throw new Error(`File Dart terlalu besar (maks ${Math.round(maxDart / 1024)}KB).`);
    if (imageBuffer.length > maxImage) throw new Error(`Gambar terlalu besar (maks ${Math.round(maxImage / 1024 / 1024)}MB).`);

    const body = {
      contents: [{
        parts: [
          { text: `${PROMPT}\n\n==== KODE DART SAAT INI ====\n${dartCode}\n==== AKHIR KODE ====` },
          { inline_data: { mime_type: mimeType, data: imageBuffer.toString('base64') } },
        ],
      }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 8192 },
    };

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    let res, json;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': c.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000),
      });
      json = await res.json().catch(() => null);
    } catch (e) {
      throw new Error('Gagal menghubungi Gemini: ' + e.message);
    }
    if (!res.ok) {
      const m = json?.error?.message || `HTTP ${res.status}`;
      if (res.status === 400 && /API key/i.test(m)) throw new Error('API key Gemini tidak valid.');
      if (res.status === 429) throw new Error('Kuota/rate limit Gemini tercapai. Coba lagi beberapa saat lagi.');
      throw new Error('Gemini error: ' + m);
    }
    const block = json?.promptFeedback?.blockReason;
    if (block) throw new Error('Diblokir oleh filter keamanan Gemini (' + block + '). Coba gambar/kode lain.');
    const cand = json?.candidates?.[0];
    if (cand?.finishReason === 'SAFETY') throw new Error('Hasil diblokir oleh filter keamanan Gemini.');
    const text = (cand?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!text) throw new Error('Gemini tidak mengembalikan kode apa pun.');
    return stripFence(text);
  }

  return { enabled, model, editDartWithImage };
}

module.exports = { createGemini };
