# Lensa Fee — DLMM Meteora

Satu fitur, tiga angka dari API publik Gnomon buat menilai pool DLMM sebelum masuk:

1. **Fee di dalam range** — % fee 1 jam & 6 jam terakhir yang jatuh di bin dalam range rencana (slider −10% s/d −90%, default −55%).
2. **Pace sekarang** — berapa kali lipat fee berjalan dibanding biasanya (storm ≥ 4×).
3. **Pita bin yang dibayar** — bin terjauh di bawah harga aktif yang masih kena fee 6 jam terakhir, plus distribusi per pita bin.

Plus form catat hasil close (tiga angka terisi otomatis, hasil aktual wallet, riwayat localStorage, ekspor CSV) buat menilai edge dari data seminggu.

Tanpa wallet, tanpa transaksi, tanpa entry otomatis. Data pihak ketiga gratis tanpa SLA; angka lensa bukan penentu entry.

Statis, tanpa build: `index.html` + `css/` + `js/`, plus `api/gnomon.js` — proxy
same-origin (allowlist ketat) yang meneruskan endpoint Gnomon yang dipakai app,
karena fetch langsung dari browser HP ke gnomon.network gagal (jaringan/CORS).
Deploy Vercel preset Other, root `./`.
