import { readNumber, wireNumericInputs } from '../lib/numericInput.js';
import { Decimal } from 'decimal.js';
import { loanSchema, schedule, shiftMonth, type Loan, type Scenario } from '../../shared/kpr.js';
import { api } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { formatIdr } from '../lib/format.js';
import { isPrivat } from '../lib/state.js';

const currency = (v: Decimal | number) =>
  isPrivat() ? '••••••' : formatIdr(new Decimal(v).round().toNumber());
const input = (name: string, label: string, value: unknown = '', type = 'text', optional = false) =>
  {
    const numeric = type === 'number' || type === 'decimal';
    const attributes = numeric ? `type="text" data-number="${type === 'decimal' ? 'decimal' : ''}" inputmode="${type === 'decimal' ? 'decimal' : 'numeric'}"` : `type="${type}"`;
    return `<label>${label}<input name="${name}" ${attributes} value="${escAttr(String(value ?? ''))}" ${optional ? '' : 'required'}></label>`;
  };
const select = (name: string, label: string, items: string[][], value?: string) =>
  `<label>${label}<select name="${name}">${items.map(([v, l]) => `<option value="${escAttr(v)}" ${value === v ? 'selected' : ''}>${escHtml(l)}</option>`).join('')}</select></label>`;
const monthLabel = (period: string) =>
  new Intl.DateTimeFormat('id-ID', { month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(period + '-01T00:00:00Z'),
  );
const rateLabel = (value: number) => value.toLocaleString('id-ID') + '%';
const sides = [
  ['after', 'Sesudah cicilan'],
  ['before', 'Sebelum cicilan'],
];
const modes = [
  ['payment', 'Kurangi cicilan'],
  ['term', 'Kurangi tenor'],
];
const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Makassar' }).format(new Date());
type Rows = ReturnType<typeof schedule>;
const sum = (rows: Rows, key: 'interest' | 'fee' | 'payment' | 'extra') =>
  rows.reduce((a, r) => a.plus(r[key]), new Decimal(0));

export async function renderKpr(el: HTMLElement, route: string) {
  const simulation = route === '#/kelola/kpr/simulasi';
  if (location.hash.split('?')[0] !== route) return;
  const state = (await api.get('/api/kpr')) as { revision: number; loan: Loan | null };
  if (location.hash.split('?')[0] !== route) return;
  let loan = state.loan;
  let selected = new URLSearchParams(location.hash.split('?')[1]).get('bulan') || today().slice(0, 7),
    side = 'after';
  let editExtra = -1;
  const draw = () => {
    const p = loan;
    const rows = p ? schedule(p) : [];
    const row =
      rows.find((r) => r.period === selected) ?? (selected < (p?.first ?? '') ? rows[0] : rows.at(-1));
    if (row) selected = row.period;
    const snap = p?.snapshot;
    const next = p?.phases.find((f) => f.from > (row?.i ?? 0));
    const paid = row?.actual;
    const extra = p?.extras[editExtra];
    const phaseText =
      p?.phases.map((f) => [f.from, f.to, f.rate, f.floating ? 'floating' : 'fixed'].join(' ')).join('\n') ??
      '';
    const summary = () => `<a href="#/kelola">← Kembali ke Kelola</a>
    <section class="card"><div class="kpr-heading"><h2>Ringkasan</h2>
    ${p && row ? `<a class="kpr-sim-link" href="#/kelola/kpr/simulasi?bulan=${row.period}">Simulasi KPR <span aria-hidden="true">→</span></a>` : ''}</div>
    ${
      p && row
        ? `<h3 class="kpr-lender">${escHtml(p.label)} · ${escHtml(p.bank)}</h3>
    <div class="kpr-overview"><div class="kpr-balance">
      <span>Estimasi sisa pokok</span><strong>${currency(side === 'before' ? row.opening : row.balance)}</strong>
      <small>${side === 'before' ? 'Sebelum' : 'Sesudah'} cicilan ke-${row.i} · ${monthLabel(selected)}</small>
    </div><div class="kpr-installment">
      <small>Cicilan ${row.actual ? 'tercatat' : 'estimasi'} · ${monthLabel(selected)}</small><strong>${currency(row.payment)}</strong>
      ${!isPrivat() && row.payment.gt(0) ? `<div class="kpr-split" aria-hidden="true"><i style="width:${row.principal.div(row.payment).times(100).clamp(0, 100).toNumber()}%"></i></div>` : ''}
      <div class="kpr-legend"><span>Pokok <b>${currency(row.principal)}</b></span><span>Bunga <b>${currency(row.interest)}</b></span></div>
    </div></div>
    <dl class="kpr-facts"><div><dt>Bunga aktif per tahun</dt><dd>${rateLabel(row.annual)}</dd></div>
    <div><dt>Perubahan berikutnya</dt><dd>${next ? rateLabel(next.rate) + ' · ' + monthLabel(shiftMonth(p.first, next.from - 1)) : 'Tidak terjadwal'}</dd></div>
    <div><dt>Sisa tenor proyeksi</dt><dd>${rows.length - row.i + (side === 'before' ? 1 : 0)} bulan</dd></div>
    <div><dt>Proyeksi lunas</dt><dd>${rows.at(-1)!.balance.isZero() ? monthLabel(rows.at(-1)!.period) : 'Saldo masih tersisa'}</dd></div></dl>
    <div class="kpr-controls"><label>Bulan acuan<input id="k-month" type="month" min="${p.first}" max="${rows.at(-1)!.period}" value="${selected}"></label>
    ${select('side', 'Posisi saldo', sides, side)}</div>
    ${snap ? `<p>Baki debet bank · ${currency(snap.balance)} pada ${snap.date}, ${snap.side === 'before' ? 'sebelum' : 'sesudah'} cicilan · ${escHtml(snap.source)}</p>` : ''}`
        : '<p>Isi profil pinjaman untuk melihat proyeksi.</p>'
    }
    <details ${p ? '' : 'open'}><summary>Profil dan asumsi bank</summary><form id="profile">
    ${input('label', 'Label pinjaman', p?.label)}${input('bank', 'Bank', p?.bank)}${input('principal', 'Plafon (Rp)', p?.principal, 'number')}
    ${input('first', 'Bulan cicilan pertama', p?.first, 'month')}${input('due', 'Tanggal jatuh tempo (1–31, opsional)', p?.due, 'number', true)}
    ${input('term', 'Tenor (bulan)', p?.term, 'number')}
    <label>Fase bunga per baris: bulan awal, bulan akhir, persen tahunan, fixed/floating
    <textarea name="phases" rows="4" required placeholder="1 12 5 fixed&#10;13 24 8 floating">${escHtml(phaseText)}</textarea></label>
    <h4>Pembayaran ekstra · asumsi / konfirmasi bank</h4>
    ${input('fixedFee', 'Penalti saat fixed (%)', p?.fixedFee ?? 0, 'decimal')}${input('floatFee', 'Penalti saat floating (%)', p?.floatFee ?? 0, 'decimal')}
    ${input('minimum', 'Minimum ekstra (kelipatan cicilan)', p?.minimum ?? 0, 'decimal')}${input('frequency', 'Jarak minimum ekstra (bulan)', p?.frequency ?? 1, 'number')}
    ${select('mode', 'Mode proyeksi setelah ekstra', modes, p?.mode)}
    <button class="btn-primary">Simpan profil</button></form></details>
    ${
      p
        ? `<details><summary>Rekonsiliasi baki debet</summary><form id="snapshot">
    ${input('date', 'Tanggal acuan bank', snap?.date, 'date')}${select('side', 'Urutan pada bulan acuan', sides, snap?.side)}
    ${input('balance', 'Baki debet (Rp)', snap?.balance, 'number')}${input('source', 'Sumber (mis. rekening koran)', snap?.source)}
    <button>Simpan baki debet</button></form></details>`
        : ''
    }</section>
    <section class="card"><h2>Jadwal &amp; Realisasi</h2>
    ${
      p && row
        ? `<details><summary>Jadwal bulanan (${rows.length} bulan)</summary><div class="tbl-wrap"><table class="data"><thead><tr>
    ${['No.', 'Bulan', 'Saldo awal', 'Bunga %', 'Cicilan', 'Bunga', 'Pokok', 'Ekstra', 'Biaya', 'Saldo akhir model', 'Status'].map((s) => '<th>' + s + '</th>').join('')}</tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${r.i}</td><td>${r.period}</td><td>${currency(r.opening)}</td><td>${r.annual}</td>${[r.payment, r.interest, r.principal, r.extra, r.fee, r.closing].map((n) => '<td>' + currency(n) + '</td>').join('')}<td>${r.actual ? 'Cicilan tercatat' : 'Cicilan estimasi'}${r.actual && (r.actual.interest == null || r.actual.principal == null || r.actual.fee == null) ? ' · rincian estimasi' : ''}${r.extras.length ? ' · ekstra tercatat' : ''}</td></tr>`).join('')}</tbody></table></div></details>
    <details><summary>Catat / edit cicilan · ${selected}</summary><form id="paid">
    ${input('date', 'Tanggal dibayar', paid?.date, 'date')}${input('amount', 'Total dibayar termasuk biaya (Rp)', paid?.amount, 'number')}
    ${input('principal', 'Pokok aktual (opsional)', paid?.principal, 'number', true)}${input('interest', 'Bunga aktual (opsional)', paid?.interest, 'number', true)}
    ${input('fee', 'Biaya aktual (opsional)', paid?.fee, 'number', true)}<small>Rincian kosong diestimasi. Biaya kosong diasumsikan nol.</small><button>Simpan cicilan</button></form></details>
    <details ${editExtra >= 0 ? 'open' : ''}><summary>Pembayaran ekstra aktual</summary>
    ${p.extras.map((v, i) => `<button data-extra="${i}">Ubah · ${v.date} · ${currency(v.amount)}</button>`).join('')}
    <form id="extra">${input('date', 'Tanggal pembayaran', extra?.date, 'date')}${input('amount', 'Ekstra pokok (Rp)', extra?.amount, 'number')}${input('fee', 'Penalti / biaya aktual (Rp)', extra?.fee ?? 0, 'number')}
    <button>${extra ? 'Simpan perubahan' : 'Catat pembayaran ekstra'}</button></form></details>`
        : ''
    }</section>`;
    el.innerHTML = `<div class="kpr-page" data-kpr>${
      simulation
        ? `<a href="#/kelola/kpr?bulan=${row?.period ?? ''}">← Kembali ke ringkasan KPR</a>
    <section class="card kpr-simulator"><h2>Simulasi KPR</h2>${
      p && row
        ? `<p class="muted">Bandingkan waktu lunas dan biaya bunga dengan atau tanpa pembayaran ekstra.</p>
    <form id="sim"><fieldset><legend>Anggaran &amp; periode</legend><div class="sim-fields">${input('start', 'Bulan acuan sebelum cicilan', selected, 'month')}
    ${input('budget', 'Dana tersedia per bulan termasuk cicilan (Rp)', undefined, 'number')}
    </div></fieldset><fieldset><legend>Pembayaran ekstra</legend><div class="sim-fields">${input('extra', 'Ekstra pokok per pembayaran (Rp)', 0, 'number')}${input('every', 'Frekuensi dalam bulan (0 = satu kali)', p.frequency, 'number')}
    ${input('target', 'Target lunas opsional (hitung ekstra rutin)', null, 'month', true)}
    ${select('mode', 'Mode simulasi', modes, p.mode)}</div></fieldset><details class="sim-assumptions"><summary>Asumsi bunga dan penalti</summary><fieldset><legend>Tarif simulasi</legend><div class="sim-fields">${input('floating', 'Skenario bunga floating tahunan (%), opsional', null, 'decimal', true)}
    ${input('fixedFee', 'Penalti fixed (%)', p.fixedFee, 'decimal')}${input('floatFee', 'Penalti floating (%)', p.floatFee, 'decimal')}
    </div></fieldset><p>Ekstra dibayar setelah cicilan reguler. Pada mode kurangi tenor, cicilan dihitung ulang saat bunga berubah berdasarkan sisa tenor kontrak.</p></details><button class="btn-primary">Bandingkan</button></form><div id="results" aria-live="polite"></div>`
        : '<p>Isi profil pinjaman di ringkasan KPR untuk mulai simulasi.</p>'
    }</section>`
        : summary()
    }
    <p role="alert" id="k-error"></p></div>`;
    wireNumericInputs(el);
    const bind = (id: string, fn: (d: FormData) => Promise<void> | void) => {
      const form = el.querySelector<HTMLFormElement>('#' + id);
      if (!form) return;
      form.onsubmit = async (e) => {
        e.preventDefault();
        const button = form.querySelector('button')!;
        if (button.disabled) return;
        button.disabled = true;
        try {
          const data = new FormData(form);
          for (const field of form.querySelectorAll<HTMLInputElement>('input[data-number]')) {
            if (field.value !== '') data.set(field.name, String(readNumber(field)));
          }
          await fn(data);
        } catch (err) {
          const msg = el.querySelector('#k-error');
          if (msg) {
            msg.textContent = (err as Error).message;
            msg.scrollIntoView({ block: 'nearest' });
          }
        } finally {
          button.disabled = false;
        }
      };
    };
    if (simulation) {
      if (!p) return;
      bind('sim', (d) => {
        const start = String(d.get('start')),
          target = String(d.get('target') ?? '');
        if (
          !rows.some((r) => r.period === start) ||
          (p.snapshot &&
            (start < p.snapshot.date.slice(0, 7) ||
              (start === p.snapshot.date.slice(0, 7) && p.snapshot.side === 'after')))
        )
          throw Error('Pilih bulan proyeksi sesudah baki debet terbaru.');
        if (p.paid.some((v) => v.period >= start) || p.extras.some((v) => v.date.slice(0, 7) >= start))
          throw Error('Mulai simulasi setelah pembayaran aktual terakhir.');
        const sc: Scenario = {
          start,
          every: Number(d.get('every')),
          extra: Number(d.get('extra')),
          mode: d.get('mode') as Loan['mode'],
          floating: d.get('floating') ? Number(d.get('floating')) : undefined,
          fixedFee: Number(d.get('fixedFee')),
          floatFee: Number(d.get('floatFee')),
        };
        const run = (extra: number) => schedule(p, { ...sc, extra }).filter((r) => r.period >= start);
        const base = run(0);
        if (target) {
          if (target < start || target > base.at(-1)!.period)
            throw Error('Target harus berada dalam periode simulasi.');
          let low = 0,
            high = Math.ceil(base[0].opening.toNumber());
          while (low < high) {
            const mid = low + Math.floor((high - low) / 2);
            if (run(mid).at(-1)!.period <= target) high = mid;
            else low = mid + 1;
          }
          sc.extra = low;
        }
        const alt = run(sc.extra);
        const cost = (rs: Rows) => sum(rs, 'payment').plus(sum(rs, 'extra')).plus(sum(rs, 'fee'));
        const allocation = sc.every > 0 ? new Decimal(sc.extra).div(sc.every) : new Decimal(sc.extra);
        const monthly = alt.map((r) => r.payment);
        let previous = -1;
        alt.forEach((r, i) => {
          if (r.simulated.isZero()) return;
          const saving = r.simulated.plus(r.penalty).div(i - previous);
          for (let j = previous + 1; j <= i; j++) monthly[j] = monthly[j].plus(saving);
          previous = i;
        });
        const peak = Decimal.max(...monthly);
        const insufficient = peak.gt(Number(d.get('budget')));
        const under = alt.some((r) => r.simulated.gt(0) && r.simulated.lt(r.payment.mul(p.minimum)));
        el.querySelector('#results')!.innerHTML =
          `<h3>Hasil perbandingan</h3><div class="sim-impact"><div><small>Penghematan bersih setelah penalti</small><strong>${currency(cost(base).minus(cost(alt)))}</strong></div><div><small>Waktu dihemat</small><strong>${base.length-alt.length} bulan</strong></div></div>
      <div class="sim-comparison">${[base,alt].map((rs,i)=>`<section><h4>${i?'Dengan ekstra':'Tanpa ekstra'}</h4><dl>${[['Proyeksi lunas',monthLabel(rs.at(-1)!.period)],['Total bunga',currency(sum(rs,'interest'))],['Penalti / biaya',currency(sum(rs,'fee'))],['Arus kas sejak '+monthLabel(start),currency(cost(rs))]].map(([label,value])=>`<div><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl></section>`).join('')}</div>
      <p>Alokasi bulanan tertinggi termasuk penalti ${currency(peak)}.</p><p>Cicilan awal ${currency(alt[0].payment)} · Ekstra pertama ${currency(alt[0].simulated)} setelah cicilan bulan acuan. ${sc.every ? 'Tabungan pokok ekstra per bulan ' + currency(allocation) : 'Ekstra satu kali'}.</p>
      ${insufficient ? '<p>Dana tersedia belum cukup.</p>' : ''}${under ? '<p>Ekstra di bawah minimum asumsi bank.</p>' : ''}${sc.every > 0 && sc.every < p.frequency ? '<p>Frekuensi lebih sering dari asumsi bank.</p>' : ''}`;
      });
      return;
    }
    const save = async (candidate: Loan) => {
      const validated = loanSchema.safeParse(candidate);
      if (!validated.success) throw Error('Periksa tanggal, nominal, tenor, dan fase bunga.');
      schedule(validated.data);
      const result = (await api.put('/api/kpr', { revision: state.revision, loan: validated.data })) as {
        revision: number;
      };
      state.revision = result.revision;
      loan = validated.data;
      editExtra = -1;
      if (location.hash.split('?')[0] === '#/kelola/kpr') draw();
    };
    bind('profile', (d) => {
      const phases = String(d.get('phases'))
        .trim()
        .split(/\r?\n/)
        .map((line) => {
          const parts = line.trim().split(/\s+/);
          if (parts.length !== 4 || !['fixed', 'floating'].includes(parts[3]))
            throw Error('Gunakan empat kolom, misalnya 1 12 5 fixed.');
          return {
            from: +parts[0],
            to: +parts[1],
            rate: Number(parts[2].replace(',', '.')),
            floating: parts[3] === 'floating',
          };
        });
      return save({
        label: String(d.get('label')),
        bank: String(d.get('bank')),
        principal: Number(d.get('principal')),
        first: String(d.get('first')),
        due: d.get('due') ? Number(d.get('due')) : null,
        term: Number(d.get('term')),
        phases,
        fixedFee: Number(d.get('fixedFee')),
        floatFee: Number(d.get('floatFee')),
        minimum: Number(d.get('minimum')),
        frequency: Number(d.get('frequency')),
        mode: d.get('mode') as Loan['mode'],
        snapshot: p?.snapshot ?? null,
        paid: p?.paid ?? [],
        extras: p?.extras ?? [],
      });
    });
    if (!p) return;
    el.querySelector<HTMLInputElement>('#k-month')!.onchange = (e) => {
      selected = (e.target as HTMLInputElement).value;
      draw();
    };
    el.querySelector<HTMLSelectElement>('[name="side"]')!.onchange = (e) => {
      side = (e.target as HTMLSelectElement).value;
      draw();
    };
    bind('snapshot', (d) =>
      save({
        ...p,
        snapshot: {
          date: String(d.get('date')),
          side: d.get('side') as 'before' | 'after',
          balance: Number(d.get('balance')),
          source: String(d.get('source')),
        },
      }),
    );
    bind('paid', (d) => {
      const optional = (name: string) => (d.get(name) === '' ? null : Number(d.get(name)));
      return save({
        ...p,
        paid: [
          ...p.paid.filter((v) => v.period !== selected),
          {
            period: selected,
            date: String(d.get('date')),
            amount: Number(d.get('amount')),
            principal: optional('principal'),
            interest: optional('interest'),
            fee: optional('fee'),
          },
        ],
      });
    });
    el.querySelectorAll<HTMLButtonElement>('[data-extra]').forEach((b) => {
      b.onclick = () => {
        editExtra = Number(b.dataset.extra);
        draw();
      };
    });
    bind('extra', (d) => {
      const extras = [...p.extras];
      extras[editExtra < 0 ? extras.length : editExtra] = {
        date: String(d.get('date')),
        amount: Number(d.get('amount')),
        fee: Number(d.get('fee')),
      };
      return save({ ...p, extras });
    });
  };
  draw();
}
