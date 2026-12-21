# Impor profil KPR lokal

Gunakan Node yang dipilih repo dan jalankan `npm run build`. Simpan JSON pribadi di luar checkout Git. Format tersedia di [skema impor](kpr-import.schema.json) dan [contoh sintetis](kpr.example.json).

Jalankan dari folder proyek. Preview memeriksa profil serta keseluruhan jadwal tanpa membuka SQLite.

```sh
node scripts/import-kpr.mjs preview "/path/privat/profil.json"
```

Saat pemilik siap mengisi profil, pilih file SQLite aplikasi yang sudah diinisialisasi oleh versi dengan fitur KPR. Perintah berikut menyimpan satu profil secara atomik. Menjalankannya lagi akan melewati profil yang sudah ada, termasuk profil yang telah diedit.

```sh
node scripts/import-kpr.mjs apply "/path/privat/profil.json" "/path/privat/fintrack.db"
```

Buka **Kelola → KPR**. Semua cicilan awal berstatus estimasi. Catat tanggal dan nominal pembayaran berdasarkan bukti bank. Simpan baki debet menggunakan tanggal acuan, sumber, dan posisi sebelum atau sesudah cicilan. Simulator hanya bekerja pada proyeksi. Angka sisa pokok adalah saldo model. Untuk nominal pelunasan resmi, gunakan kutipan bank.

Fase dimulai pada bulan 1, bersambung, dan berakhir tepat pada tenor. Suku bunga diisi sebagai persen tahunan. Fase floating, penalti, minimum pembayaran ekstra dan jarak antarpembayaran adalah asumsi yang bisa diperbarui. Mode kurangi tenor mempertahankan cicilan sampai pergantian fase; saat bunga berganti model menghitung kembali dengan sisa tenor kontrak. Ekstra diterapkan setelah cicilan reguler. Untuk simulasi rutin, pembayaran ekstra pertama jatuh di bulan acuan. Alokasi berikutnya mengumpulkan pokok ekstra dan penalti sampai pembayaran berikutnya.
