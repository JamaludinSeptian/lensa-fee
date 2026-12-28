'use strict';
// Same-origin proxy (api/gnomon.js di Vercel) — browser tidak fetch langsung
// ke gnomon.network lagi, karena di HP Jamaludin itu gagal (jaringan/CORS).
const API = '/api/gnomon?path=';
const CACHE_MS = 3 * 60 * 1000;
const cache = new Map(); // url -> {at, data}
let current = null; // {address, name, binStep, cols, priceX, priceY, pace, recordedHours, fetchedAt}
let rangePct = -55;

const $ = id => document.getElementById(id);
const fmtUsd = v => v == null || isNaN(v) ? '—' : '$' + Number(v).toLocaleString('en-US', { maximumFractionDigits: v >= 1000 ? 0 : 2 });
const fmtPct = v => v == null || isNaN(v) ? '—' : v.toFixed(1).replace('.', ',') + '%';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function apiGet(path, force) {
  const url = API + encodeURIComponent(path);
  const hit = cache.get(url);
  if (!force && hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  let res;
  try { res = await fetch(url); }
  catch (e) { throw new Error('Tidak bisa menghubungi server Lensa Fee. Cek koneksi, lalu coba lagi sebentar.'); }
  let data = null;
  try { data = await res.json(); } catch (e) { /* bukan JSON */ }
  if (!res.ok || !data || data.ok === false) {
    const msg = (data && (data.error || data.message)) || ('HTTP ' + res.status);
    if (res.status === 429) throw new Error('Kena rate limit Gnomon (30–60/menit). Tunggu semenit, lalu refresh.');
    if (res.status === 404) throw new Error('Pool tidak ditemukan di Gnomon. Cek lagi alamatnya — harus alamat pool DLMM, bukan mint token.');
    throw new Error('API Gnomon menjawab error: ' + msg);
  }
  cache.set(url, { at: Date.now(), data });
  return data;
}

function showErr(msg) { const b = $('errBox'); b.textContent = msg; b.hidden = !msg; }

/* ---------- daftar pool teratas ---------- */
async function loadTop() {
  const sort = $('sortSel').value;
  $('topList').innerHTML = '<p class="muted">Memuat daftar pool…</p>';
  try {
    const d = await apiGet('/pools/top?sort=' + sort + '&type=dlmm&limit=25');
    const pools = (d.pools || []).filter(p => p.type === 'dlmm');
    if (!pools.length) { $('topList').innerHTML = '<p class="muted">Daftar kosong dari Gnomon.</p>'; return; }
    $('topList').innerHTML = pools.map(p =>
      '<button class="top-item" data-addr="' + esc(p.address) + '">' +
      '<span class="nm">' + esc(p.name) + '</span>' +
      '<span class="mt">binStep ' + esc(p.binStep) + ' · TVL ' + fmtUsd(p.tvlUsd) +
      ' · fee 24j ' + fmtUsd(p.fees24hUsd) + ' · fee/TVL ' + fmtPct(p.feeTvl24hPct) + '</span></button>'
    ).join('');
    document.querySelectorAll('.top-item').forEach(el =>
      el.addEventListener('click', () => { $('addrInput').value = el.dataset.addr; loadPool(el.dataset.addr); }));
  } catch (e) {
    $('topList').innerHTML = '<p class="muted">Gagal memuat daftar: ' + esc(e.message) + '</p>';
  }
}

/* ---------- hitungan lensa ---------- */
// bin = ln(1+range%)/ln(1+binStep/10000); verifikasi binStep 100, -55% -> -80,3 bin
function rangeToBins(pct, binStep) {
  return Math.round(Math.log(1 + pct / 100) / Math.log(1 + binStep / 10000));
}
// nilai fee satu bin relatif USD: (feeX*hargaX + feeY*hargaY) * units
function binValue(b) {
  return (b[1] * current.priceX + b[2] * current.priceY) * b[3];
}
// kumpulkan {offset: nilai} dari N kolom 10-menit terakhir
function offsetsWindow(colsBack) {
  const cols = current.cols.slice(-colsBack);
  const map = new Map(); let total = 0;
  for (const c of cols) {
    for (const b of c.bins || []) {
      const v = binValue(b);
      if (!(v > 0)) continue;
      const off = b[0] - c.activeStart;
      map.set(off, (map.get(off) || 0) + v);
      total += v;
    }
  }
  return { map, total, colsUsed: cols.length };
}
function feeInRangePct(win, loBin) {
  if (!win.total) return null;
  let inside = 0;
  for (const [off, v] of win.map) if (off >= loBin && off <= 0) inside += v;
  return inside / win.total * 100;
}
const BANDS = [
  { label: 'di atas aktif', test: o => o > 0, cls: 'above' },
  { label: 'bin aktif', test: o => o === 0 },
  { label: '−1 s/d −5', test: o => o >= -5 && o <= -1 },
  { label: '−6 s/d −10', test: o => o >= -10 && o <= -6 },
  { label: '−11 s/d −20', test: o => o >= -20 && o <= -11 },
  { label: '−21 s/d −40', test: o => o >= -40 && o <= -21 },
  { label: 'di bawah −40', test: o => o < -40 },
];

function renderLens() {
  if (!current) return;
  const loBin = rangeToBins(rangePct, current.binStep);
  $('rangeLabel').textContent = '−' + Math.abs(rangePct) + '%';
  $('rangeBinsLabel').textContent = '= ' + loBin + ' bin (binStep ' + current.binStep + ')';

  const w6 = offsetsWindow(36), w1 = offsetsWindow(6);
  const f6 = feeInRangePct(w6, loBin), f1 = feeInRangePct(w1, loBin);
  $('feeInRange6').textContent = fmtPct(f6);
  $('feeInRange1').textContent = '1 jam terakhir: ' + fmtPct(f1);

  // pita terjauh di bawah aktif yang dibayar (6 jam)
  let far = null;
  for (const off of w6.map.keys()) if (off < 0 && (far === null || off < far)) far = off;
  $('bandNum').textContent = far === null ? '—' : far + ' bin';
  const farPct = far === null ? null : (Math.pow(1 + current.binStep / 10000, far) - 1) * 100;
  $('bandSub').textContent = far === null ? 'tidak ada fee di bawah aktif'
    : '≈ ' + farPct.toFixed(1).replace('.', ',') + '% dari harga aktif';

  // distribusi
  const maxBand = Math.max(1, ...BANDS.map(b => {
    let s = 0; for (const [o, v] of w6.map) if (b.test(o)) s += v;
    return w6.total ? s / w6.total * 100 : 0;
  }));
  $('distBars').innerHTML = BANDS.map(b => {
    let s = 0; for (const [o, v] of w6.map) if (b.test(o)) s += v;
    const pct = w6.total ? s / w6.total * 100 : 0;
    // pita dianggap di dalam range bila seluruh pitanya >= loBin (selain di atas aktif)
    const inRange = b.label !== 'di atas aktif' && BANDS.indexOf(b) > 0 &&
      [-0, -5, -10, -20, -40, -Infinity][BANDS.indexOf(b) - 1] >= loBin;
    const cls = b.cls || (inRange ? 'inrange' : '');
    return '<div class="dist-row"><span>' + b.label + '</span>' +
      '<div class="dist-track"><div class="dist-fill ' + cls + '" style="width:' +
      (pct / maxBand * 100).toFixed(1) + '%"></div></div>' +
      '<span>' + fmtPct(pct) + '</span></div>';
  }).join('');
  const above = (() => { let s = 0; for (const [o, v] of w6.map) if (o > 0) s += v; return w6.total ? s / w6.total * 100 : 0; })();
  $('distNote').textContent =
    'Hijau = pita yang seluruhnya masuk range rencana (' + loBin + ' bin). Fee "di atas aktif" (' +
    fmtPct(above) + ') ikut terbayar karena harga bergerak naik di dalam jendela 10 menit — ' +
    'itu di luar range single-side di bawah harga. Data bin tercatat ' +
    (current.recordedHours != null ? current.recordedHours + ' jam' : '—') +
    ' dari 24 jam; jendela 6 jam memakai ' + w6.colsUsed + ' kolom 10-menit terakhir.';

  // isi otomatis form catat
  $('rPool').value = current.name;
  $('rRange').value = rangePct;
  $('rFee6').value = f6 == null ? '' : f6.toFixed(1);
  $('rFee1').value = f1 == null ? '' : f1.toFixed(1);
  $('rPace').value = current.pace == null ? '' : current.pace.toFixed(2);
  $('rBand').value = far == null ? '' : far;
  current.lastLens = { f6, f1, far, loBin };
}

/* ---------- muat satu pool ---------- */
async function loadPool(addr, force) {
  addr = (addr || '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)) {
    showErr('Alamatnya tidak kelihatan seperti alamat pool Solana (base58 32–44 karakter). Tempel alamat pool DLMM-nya, bukan mint token.');
    return;
  }
  showErr('');
  const btn = $('loadBtn'); btn.disabled = true; btn.textContent = 'Memuat…';
  try {
    const [pool, binFees, storms] = await Promise.all([
      apiGet('/pools/' + addr, force),
      apiGet('/pools/' + addr + '/bin-fees?hours=24', force),
      apiGet('/pools/' + addr + '/storms', force).catch(() => null),
    ]);
    if (pool.kind && pool.kind !== 'dlmm') throw new Error('Pool ini bukan DLMM (' + pool.kind + '). Lensa Fee khusus DLMM.');
    const s = pool.summary || {};
    const pair = pool.pair || {};
    current = {
      address: addr,
      name: s.name || ((pool.x?.symbol || '?') + '-' + (pool.y?.symbol || '?')),
      binStep: pair.binStep ?? s.binStep,
      cols: binFees.columns || [],
      priceX: pool.x?.priceUsd || 0,
      priceY: pool.y?.priceUsd || 0,
      pace: storms?.pool?.now?.pace ?? null,
      recordedHours: storms?.pool?.recordedHours ?? (binFees.columns ? Math.round(binFees.columns.length * (binFees.stepMinutes || 10) / 60) : null),
      fetchedAt: new Date(),
    };
    if (!current.cols.length) throw new Error('Gnomon belum punya data bin-fees untuk pool ini (pool mungkin terlalu baru). Coba pool lain.');
    $('lensCard').hidden = false;
    $('poolName').textContent = current.name;
    const mode = pair.collectFeeMode;
    const modeTxt = mode === 'y' ? 'OnlyY — fee dibayar token quote (' + (pool.y?.symbol || 'Y') + ')'
      : mode === 'x' ? 'OnlyX — fee dibayar token base (' + (pool.x?.symbol || 'X') + ')'
      : 'fee dua sisi (X+Y)';
    $('poolMeta').textContent =
      'binStep ' + current.binStep + ' · base fee ' + (s.baseFeePct ?? '—') + '% · ' + modeTxt +
      ' · TVL ' + fmtUsd(s.tvlUsd) + ' · fee 24j ' + fmtUsd(s.fees24hUsd) +
      ' · fee/TVL ' + fmtPct(s.feeTvl24hPct);
    $('poolFlags').innerHTML = (pool.flags || []).map(f =>
      '<span class="flag' + (f.severity === 'info' ? ' info' : '') + '">' + esc(f.code) + '</span>').join('');
    $('dataTime').textContent = 'Data dimuat ' + current.fetchedAt.toLocaleTimeString('id-ID') +
      ' · kolom bin terakhir ' + (current.cols.length ? new Date(current.cols[current.cols.length - 1].end).toLocaleTimeString('id-ID') : '—');
    const pace = current.pace;
    $('paceNum').textContent = pace == null ? '—' : pace.toFixed(2).replace('.', ',') + '×';
    $('paceNum').className = 'big-num' + (pace >= 4 ? ' storm' : '');
    $('paceSub').textContent = pace == null ? 'data pace tidak tersedia'
      : pace >= 4 ? '🔥 STORM — fee ≥4× biasanya' : pace >= 2 ? 'lagi deras, belum storm' : pace >= 0.8 ? 'jalan normal' : 'lagi sepi';
    renderLens();
    $('lensCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) {
    showErr(e.message);
  } finally {
    btn.disabled = false; btn.textContent = 'Lihat Lensa';
  }
}

/* ---------- catatan close ---------- */
const REC_KEY = 'lensaFeeRecords';
const loadRecs = () => { try { return JSON.parse(localStorage.getItem(REC_KEY)) || []; } catch (e) { return []; } };
const saveRecs = r => localStorage.setItem(REC_KEY, JSON.stringify(r));

function renderRecs() {
  const recs = loadRecs();
  $('recCount').textContent = recs.length ? '(' + recs.length + ' catatan)' : '';
  $('recEmpty').hidden = recs.length > 0;
  const num = (v, suf) => v === '' || v == null || isNaN(v) ? '—' : Number(v).toLocaleString('id-ID', { maximumFractionDigits: 4 }) + (suf || '');
  $('recTable').querySelector('tbody').innerHTML = recs.slice().reverse().map((r, ri) => {
    const i = recs.length - 1 - ri;
    const cls = v => v === '' || v == null || isNaN(v) ? '' : (Number(v) >= 0 ? 'pos' : 'neg');
    return '<tr><td>' + esc(new Date(r.at).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })) + '</td>' +
      '<td>' + esc(r.pool) + '</td><td>' + num(r.range, '%') + '</td><td>' + num(r.fee6, '%') + '</td>' +
      '<td>' + num(r.pace, '×') + '</td><td>' + num(r.band) + '</td>' +
      '<td class="' + cls(r.sol) + '">' + num(r.sol) + '</td><td class="' + cls(r.usd) + '">' + num(r.usd) + '</td>' +
      '<td>' + esc(r.note) + '</td><td><button data-del="' + i + '" title="Hapus">✕</button></td></tr>';
  }).join('');
  document.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => {
    const recs2 = loadRecs(); recs2.splice(Number(b.dataset.del), 1); saveRecs(recs2); renderRecs();
  }));
}

$('recForm').addEventListener('submit', e => {
  e.preventDefault();
  const v = id => $(id).value.trim();
  const rec = {
    at: new Date().toISOString(), pool: v('rPool'), range: v('rRange'), fee6: v('rFee6'),
    fee1: v('rFee1'), pace: v('rPace'), band: v('rBand'), sol: v('rSol'), usd: v('rUsd'), note: v('rNote'),
  };
  if (!rec.pool) { $('recMsg').textContent = 'Isi nama pool dulu.'; return; }
  const recs = loadRecs(); recs.push(rec); saveRecs(recs); renderRecs();
  $('rSol').value = ''; $('rUsd').value = ''; $('rNote').value = '';
  $('recMsg').textContent = 'Tersimpan ✓';
  setTimeout(() => $('recMsg').textContent = '', 2500);
});

$('csvBtn').addEventListener('click', () => {
  const recs = loadRecs();
  if (!recs.length) { $('recMsg').textContent = 'Belum ada catatan buat diekspor.'; return; }
  const head = 'waktu,pool,range_persen,fee_di_range_6j_persen,fee_di_range_1j_persen,pace_x,pita_bin,hasil_sol,hasil_usd,catatan';
  const cell = x => '"' + String(x ?? '').replace(/"/g, '""') + '"';
  const rows = recs.map(r => [r.at, r.pool, r.range, r.fee6, r.fee1, r.pace, r.band, r.sol, r.usd, r.note].map(cell).join(','));
  const blob = new Blob([head + '\n' + rows.join('\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'lensa-fee-catatan.csv'; a.click();
  URL.revokeObjectURL(a.href);
});

/* ---------- wiring ---------- */
$('loadBtn').addEventListener('click', () => loadPool($('addrInput').value));
$('addrInput').addEventListener('keydown', e => { if (e.key === 'Enter') loadPool($('addrInput').value); });
$('sortSel').addEventListener('change', loadTop);
$('topRefresh').addEventListener('click', () => { cache.clear(); loadTop(); });
$('refreshBtn').addEventListener('click', () => { if (current) loadPool(current.address, true); });
$('rangeSlider').addEventListener('input', e => { rangePct = Number(e.target.value); renderLens(); });

loadTop();
renderRecs();
