# Background DOM update regression

Jalankan `npm run build`, `npx playwright-core install chromium`, lalu
`npm run test:browser` untuk menguji pergantian versi PWA, cache API,
indikator valuasi live, tampilan Meteora DLMM, serta formulir akun, transaksi, dan
portofolio di Chromium. Set
`FINTRACK_CHROMIUM_EXECUTABLE` ke path Chrome lokal jika Chromium bawaan belum
diunduh. Pengujian menggunakan database in-memory dan data sintetis. Alur
keuangan mencocokkan hasil simpan, edit, hapus, transfer, tarik tunai, dan
pencairan investasi dengan transaksi serta saldo di database. Respons provider
untuk tombol sinkronisasi dan penyegaran harga disimulasikan.

After `npm run build`, compile `src/web/lib/patchContent.ts` with TypeScript
(`--target ES2022 --module ES2022 --lib ES2022,DOM,DOM.Iterable --skipLibCheck`)
into `dist/public/__regression/`. Copy `patchContent.mjs` from this directory
there as `check.mjs`, and add an `index.html` containing:

```html
<!doctype html><html><head><title>DOM update regression</title></head>
<body><script type="module" src="./check.mjs"></script></body></html>
```

Open `/__regression/index.html` on the local server. All ten checks must pass;
the body receives `data-result="passed"`. The test uses synthetic DOM data and
does not call portfolio APIs. The next production build removes this harness.

## Home updates

Bundle the harness so the browser can resolve frontend dependencies. From
`src/web` in PowerShell, run:

```powershell
Get-Content -Raw ../../tests/browser/homeUpdates.mjs |
  npx --no-install esbuild --bundle --format=esm --jsx=automatic --loader:.css=empty --outfile=../../dist/public/__home-regression/check.mjs
```

Use the same HTML wrapper in `dist/public/__home-regression/`.
Open `/__home-regression/index.html`. All eight checks must pass. This harness
stubs its own fetch calls with synthetic balances and verifies that background
sync changes values without inserting/removing nodes or fetching charts again.
