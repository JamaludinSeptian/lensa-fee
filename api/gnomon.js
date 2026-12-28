'use strict';
/*
 * Proxy same-origin ke API publik Gnomon.
 *
 * Kenapa ada: browser HP Jamaludin gagal fetch langsung ke gnomon.network
 * ("Tidak bisa menghubungi API Gnomon (jaringan/CORS)"). Dengan proxy ini
 * browser hanya bicara ke origin sendiri (/api/gnomon), server Vercel yang
 * meneruskan ke Gnomon — CORS dan jaringan klien tidak lagi jadi penentu.
 *
 * Keamanan: BUKAN proxy terbuka. Hanya endpoint yang dipakai Lensa Fee yang
 * diteruskan, divalidasi regex ketat (allowlist path, alamat base58,
 * query terbatas). Di luar itu: 400.
 */
// Diagnosis 29 Des 2026: bukan CORS (API mengirim access-control-allow-origin: *).
// Backend Railway Gnomon mati ("Application not found" di domain *.up.railway.app),
// domain custom menyajikan sertifikat fallback sehingga TLS gagal
// ERR_TLS_CERT_ALTNAME_INVALID — itu yang membuat fetch dari browser HP gagal.
// Proxy mencoba apex lalu www dengan TLS ketat; begitu Gnomon hidup lagi,
// Lensa Fee pulih sendiri tanpa perubahan.
const UPSTREAMS = ['https://gnomon.network/v1', 'https://www.gnomon.network/v1'];
const ADDR = '[1-9A-HJ-NP-Za-km-z]{32,44}';

// [regex path+query yang diizinkan, cache s-maxage detik]
const ALLOW = [
  [new RegExp('^/pools/top\\?sort=(fees|fee_tvl|volume|tvl)&type=dlmm&limit=([1-9]|[1-4][0-9]|50)$'), 60],
  [new RegExp('^/pools/' + ADDR + '$'), 60],
  [new RegExp('^/pools/' + ADDR + '/bin-fees\\?hours=(6|24|168)$'), 60],
  [new RegExp('^/pools/' + ADDR + '/storms$'), 30],
];

function sendJson(res, status, obj, cacheSec) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (cacheSec) {
    res.setHeader('Cache-Control',
      'public, s-maxage=' + cacheSec + ', stale-while-revalidate=' + (cacheSec * 2));
  } else {
    res.setHeader('Cache-Control', 'no-store');
  }
  res.end(JSON.stringify(obj));
}

module.exports = async (req, res) => {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, error: 'Hanya GET yang diizinkan.' });
  }
  let path = '';
  try {
    path = new URL(req.url, 'http://localhost').searchParams.get('path') || '';
  } catch (e) { /* path tetap kosong -> 400 di bawah */ }

  const hit = ALLOW.find(([re]) => re.test(path));
  if (!hit) {
    return sendJson(res, 400, {
      ok: false,
      error: 'Endpoint tidak diizinkan. Proxy ini hanya meneruskan data pool DLMM yang dipakai Lensa Fee.',
    });
  }

  let upstream = null, lastErr = null;
  for (const base of UPSTREAMS) {
    if (upstream) break;
    try {
      upstream = await fetch(base + path, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (compatible; lensa-fee-proxy/1.0)',
          Origin: 'https://gnomon.network',
          Referer: 'https://gnomon.network/api',
        },
        signal: AbortSignal.timeout(15000),
      });
    } catch (e) { lastErr = e; }
  }
  if (!upstream) {
    const code = (lastErr && lastErr.cause && lastErr.cause.code) || (lastErr && lastErr.name) || 'unknown';
    return sendJson(res, 502, {
      ok: false,
      error: 'API Gnomon sedang tidak bisa dihubungi (server mereka bermasalah). Coba lagi nanti.',
      detail: String(code),
    });
  }

  let data = null;
  try { data = await upstream.json(); } catch (e) { /* bukan JSON */ }

  if (!upstream.ok || !data) {
    const status = upstream.status === 404 || upstream.status === 429 ? upstream.status : 502;
    const error = status === 404
      ? 'Pool tidak ditemukan di Gnomon. Cek lagi alamatnya — harus alamat pool DLMM, bukan mint token.'
      : status === 429
        ? 'Kena rate limit Gnomon (30–60/menit). Tunggu semenit, lalu refresh.'
        : 'API Gnomon menjawab error (HTTP ' + upstream.status + '). Coba lagi sebentar.';
    return sendJson(res, status, { ok: false, error });
  }

  return sendJson(res, 200, data, hit[1]);
};
