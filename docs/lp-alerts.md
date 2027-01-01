# LP Center Screening dan Web Push

FinTrack membaca API internal ScreeningLP v1 pada commit `f4a349a`. Rute browser terautentikasi `/api/lp-screening` dan `/api/lp-screening/:address/:resource` membaca results, detail, candle, Supertrend, aktivitas, dan holder melalui backend. Worker membaca health dan event feed dengan cursor SQLite. [Kontrak upstream](https://github.com/Mavour/screeningLP/blob/f4a349a9f4bd1fb2c207dcb094913364407d4539/technical-scanner/AUDIT.md)

Profil scanner memakai ID akun tunggal FinTrack setelah pemeriksaan sesi. Wallet yang dipilih harus terdaftar di FinTrack. Worker sinkronisasi watchlist dan wallet ke scanner melalui loopback. Preset yang disimpan di browser mempertahankan filter pengguna per perangkat.

## Audit HYPE/USDC

Replay upstream untuk kandidat `ANCx141SujgVdbKz9NTEH8F38qWsnyyXsVju64aU3qLB` mereproduksi kuotasi 72,2680250521 dari bucket 5m pukul 21.20 WITA. Harga dipakai bersama ST 1h (10,3) terkonfirmasi 70,3699381435 dari candle yang tutup pukul 21.00 WITA. Jaraknya −2,626454%. Screenshot Meteora menampilkan harga pool 72,41 USDC/HYPE, chart USD 72,34 dan ST USD 69,74. Alamat dan parameter widget, sumber OHLCV USD dan waktu titik ST pada screenshot belum terkonfirmasi. FinTrack memakai OHLCV kuotasi dari scanner, menandai candle sementara, dan menampilkan USD historis sebagai N/A bila sumber sepadan tidak tersedia.

## Konfigurasi

- `SCANNER_API_URL` memakai loopback `http://127.0.0.1:9012/internal/technical-scanner/v1` pada VPS yang sama. Host terpisah memakai koneksi privat HTTPS atau tunnel ke loopback. Jangan publikasikan port 9012.
- `SCANNER_API_ENV_FILE` menunjuk file konfigurasi scanner yang dapat dibaca user PM2. `SCANNER_API_TOKEN` dapat disuntikkan langsung oleh pengelola secret. Simpan keduanya di server.
- `VAPID_SUBJECT`, `VAPID_PUBLIC_KEY`, dan `VAPID_PRIVATE_KEY` diperlukan untuk push. Pertahankan pasangan key saat deploy berikutnya. Rotasi key mengharuskan perangkat membuat subscription baru.
- `SOLANA_RPC_URL` menentukan RPC untuk rekonsiliasi DLMM. `LP_ALERT_RPC_WS_URL` mengaktifkan langganan akun untuk mempercepat cek DLMM klasik. `LP_ALERT_POLL_MS` default 10.000 dan minimum 5.000. Indeks Meteora, rate limit, dan kedalaman antrean memengaruhi latensi. Worker dan aplikasi memakai database SQLite yang sama.
- `JUPITER_API_KEY` dipakai untuk estimasi USD dari harga mata uang kuotasi pada detail pool. Jika sumber USD tidak tersedia, detail menampilkan N/A.

- Pengaturan baru memakai target ROI 3% dan satuan per aturan. Baris lama yang tersimpan dengan unit global tetap mengikuti unit lama sampai diubah. IDR memerlukan kurs USD/IDR yang tersedia dari cache 24 jam terakhir.
- Alert kesehatan memerlukan minimal lima menit dan tiga kegagalan berturut-turut secara default. Nilainya dapat diubah di Pengaturan alert. Status sumber tersimpan, pengingat berkala dinonaktifkan, dan pemulihan dikirim sekali untuk insiden yang sudah diberitahukan. Respons dengan daftar kosong dianggap berhasil.
- Nilai menunggu penarikan memakai nilai output spot order terbuka yang terisi penuh dan tercakup dalam escrow. Saldo spot wallet memakai snapshot token FinTrack yang berumur maksimal 15 menit. Nilai yang belum lengkap tampil sebagai N/A.

## Deployment dan rollback

`scripts/deploy-lp-alerts.sh` ditujukan untuk PM2 Linux dengan proses `dompet-saya`, checkout `codex/fintrack-midnight-crypto`, port 3100, dan `./data/app.db`. Script memverifikasi konfigurasi itu dan akses loopback ScreeningLP, mencadangkan konfigurasi dan SQLite, memvalidasi kontrak dari adapter FinTrack, lalu melakukan migrasi. PM2 menjalankan `fintrack-lp-alerts` dalam proses tersendiri. Docker membutuhkan kontainer worker kedua dengan perintah `npm run start:lp-alerts`, volume SQLite yang sama dan koneksi privat ke ScreeningLP.

Jika cek sesudah restart gagal, hentikan proses `fintrack-lp-alerts` dengan `pm2 stop fintrack-lp-alerts`. Rebuild revisi lama dari file `revision` di direktori backup dan restart hanya `dompet-saya`. Salin kembali `fintrack.env` dari backup jika perlu membatalkan konfigurasi. Migrasi alert bersifat aditif, sehingga versi lama dapat memakai SQLite yang ada sambil mempertahankan transaksi setelah deploy. Pemulihan snapshot database memerlukan jendela pemeliharaan tersendiri karena mengembalikan keadaan ke waktu backup.

## Memeriksa operasi

- LP Center → Notifikasi menampilkan heartbeat, riwayat alert, status setiap pengiriman, dan pengaturan cakupan. Alert posisi berasal dari wallet Solana tersimpan.
- Pasang FinTrack ke Layar Utama di perangkat iOS yang mendukung Web Push. Buka ikon FinTrack, masuk, dan aktifkan push. Centang **Jeda tes 15 detik**, tekan **Test Push**, lalu tutup aplikasi dan kunci perangkat. Catat waktu push terlihat dan periksa apakah mengetuk notifikasi membuka LP Center. Label **Diterima layanan push** menandai respons 2xx dari penyedia push. [Web Push on iOS](https://webkit.org/blog/13878/)
- SQLite `lp_alert_events` menyimpan waktu kondisi, observasi, dan antrean. `lp_push_outbox` menyimpan waktu upaya terakhir, kode HTTP, waktu hasil, dan jumlah percobaan. Untuk target 5 detik, ukur `submitted - queued` pada pengiriman percobaan pertama dan `queued - occurred` untuk keterlambatan sumber. Ambang batas close/fill indexed mengikuti waktu observasi bila timestamp transaksi tidak tersedia.
- Data yang terlambat atau tidak lolos rekonsiliasi tidak dipakai untuk ambang PnL. Pro dan limit order mengikuti snapshot indeks. Transisi intrabar yang tak teramati selama interval polling tidak dapat dipulihkan.
