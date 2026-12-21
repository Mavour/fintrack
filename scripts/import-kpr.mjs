import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loanSchema, schedule } from '../dist/shared/kpr.js';

const root = fs.realpathSync(fileURLToPath(new URL('..', import.meta.url)));
export function importKpr(action, input, database) {
  if (!['preview', 'apply'].includes(action) || !input || (action === 'apply' && !database))
    throw Error('Gunakan preview <profil.json> atau apply <profil.json> <database.sqlite>.');
  const relative = path.relative(root, fs.realpathSync(input));
  if (!(relative.startsWith('..' + path.sep) || path.isAbsolute(relative)))
    throw Error('JSON privat harus di luar checkout Git.');
  const loan = loanSchema.strict().parse(JSON.parse(fs.readFileSync(input, 'utf8').replace(/^\uFEFF/, '')));
  if (loan.paid.length || loan.extras.length || loan.snapshot)
    throw Error('Importer hanya menerima profil tanpa realisasi dan baki debet.');
  schedule(loan);
  if (action === 'preview') return 'Profil valid. Belum ada data yang ditulis.';
  const db = new Database(database, { fileMustExist: true });
  try {
    const saved = db
      .transaction(() =>
        db
          .prepare('INSERT OR IGNORE INTO kpr_profile (id,revision,profile_json) VALUES (1,1,?)')
          .run(JSON.stringify(loan)),
      )
      .immediate();
    return saved.changes ? 'Profil berhasil diimpor.' : 'Profil sudah ada. Impor dilewati.';
  } finally {
    db.close();
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(importKpr(...process.argv.slice(2)));
  } catch (e) {
    console.error('Impor gagal.', e.name === 'ZodError' ? 'Isian tidak sesuai skema profil.' : e.message);
    process.exitCode = 1;
  }
}
