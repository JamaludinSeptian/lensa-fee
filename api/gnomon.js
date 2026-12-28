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
// www, bukan apex: sertifikat TLS Gnomon tidak cocok untuk gnomon.network
// (ERR_TLS_CERT_ALTNAME_INVALID dari Vercel, 29 Des 2026) — itu pula yang
// membuat fetch langsung dari browser HP gagal, bukan CORS (ACAO: * ada).
const UPSTREAM = 'https://www.gnomon.network/v1';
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
  for (let attempt = 0; attempt < 2 && !upstream; attempt++) {
    try {
      upstream = await fetch(UPSTREAM + path, {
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
      error: 'Server Lensa Fee tidak bisa menghubungi API Gnomon. Coba lagi sebentar.',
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
