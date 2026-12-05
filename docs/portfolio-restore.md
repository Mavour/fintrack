# Seed privat bank dan investasi ke VPS

File `data/portfolio-snapshot.json` dihasilkan dari database lokal. Direktori
`data/` diabaikan Git sehingga data ini tidak diunggah ke GitHub. Password/hash
login, sesi, transaksi, private key dan isi `.env` tidak disertakan.

## Siapkan snapshot lokal

```sh
node scripts/export-portfolio.mjs
```

Ekspor membaca database dalam satu transaksi agar saldo, unit/modal, posisi,
dan harga tersimpan berasal dari snapshot yang konsisten.

## VPS dengan database kosong

1. Siapkan kode, jalankan `npm ci` dan `npm run build`.
2. Salin file privat ke `<direktori-fintrack>/data/portfolio-snapshot.json`
   menggunakan SCP/SFTP. Jangan tambahkan file ini ke Git.
3. Jalankan aplikasi. Database kosong otomatis diisi sekali dari snapshot.

Startup berikutnya tidak menimpa data yang sudah ada. Konfigurasi login tetap
mengikuti `.env`/database VPS. Setelah restore berhasil, file snapshot di VPS
boleh dihapus karena datanya sudah tersimpan di SQLite.

## VPS yang sudah berisi data

Hentikan aplikasinya, salin snapshot, lalu jalankan dari direktori proyek:

```sh
node scripts/restore-portfolio.mjs --replace
```

Skrip mencadangkan database lama ke `backups/`, lalu mengganti data keuangan
sesuai snapshot. Transaksi/tren lama dibersihkan tanpa membalik efek saldo.
Riwayat perubahan, anggaran, dan jadwal berulang lama ikut dibersihkan.
Konfirmasi simpan lama ditutup agar percobaan ulang tidak mencatatnya kembali.
Login dan `.env` dipertahankan. Setelah itu jalankan ulang aplikasi.

Saldo bank, jumlah unit, modal, alamat wallet dan posisi tersimpan mengikuti
snapshot lokal. Nilai pasar dapat berubah setelah sinkron harga/on-chain aktif;
itu bukan selisih hasil impor. Harga streaming di memori mengikuti feed terbaru.
`PORTFOLIO_SNAPSHOT_PATH` bisa dipakai untuk lokasi file privat lain.

## Uji pemulihan backup SQLite harian

Backup harian berisi database lengkap, termasuk transaksi dan data autentikasi.
Simpan salinan secara privat. Untuk menguji pemulihan, buat database sementara
di direktori privat yang belum berisi `restored.db`.

```sh
sqlite3 'backups/app-YYYY-MM-DD.db' ".backup '/path/privat/restored.db'"
sqlite3 -readonly '/path/privat/restored.db' 'PRAGMA integrity_check; SELECT id, name, balance_idr FROM accounts ORDER BY id; SELECT COUNT(*) FROM transactions;'
```

Pastikan pemeriksaan mengembalikan `ok` dan cocokkan saldo serta jumlah transaksi
dengan catatan saat backup dibuat. `restored.db` dapat diuji dengan instance lokal
yang menunjuk `DATABASE_PATH` ke salinan tersebut. Hentikan instance sebelum
memindahkan database aktif. Simpan salinan database aktif beserta file WAL/SHM
terkait jika ada, lalu pasang database hasil pemulihan dan jalankan ulang aplikasi.
