import { api } from '../lib/api.js';
import { postFinance } from '../lib/financeRequests.js';
import { formatIdr, formatCompactIdr, fmtTransactionDate } from '../lib/format.js';
import { readDecimal, readNumber } from '../lib/numericInput.js';
import { parseTimestamp, toWitaInput, witaMonth } from '../../shared/time.js';
import { cashTransferKind, cashTransferKinds, cashTransfers, externalTransferCategory, supportsAdminFee, normalizeDestinationBank, commonDestinationBanks, defaultBankTransferFee } from '../../shared/cashTransfer.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { openModal, txForm, wireCatOptions, wireTxAccounts, wireTxNotes, readOccurredAt, type TxFormInit, type TxAccountRef } from '../components/modal.js';
import { icons } from '../components/icons.js';
import { isDesktop, isPrivat } from '../lib/state.js';

interface Tx {
  id: number; kind: string; amount_idr: number; account_id: number | null;
  to_account_id: number | null; category: string; note: string; occurred_at: string;
  fee_idr?: number;
  destination_bank?: string | null;
  transfer_method?: string | null;
  fee_parent_id?: number | null;
  investment_symbol?: string | null;
  investment_asset_key?: string | null;
}

function transactionNote(tx: Tx): string {
  const assetKey = tx.investment_asset_key;
  const [, chain, contract] = assetKey?.split(':') ?? [];
  const asset = [tx.investment_symbol, chain, contract ? `…${contract.slice(-8)}` : ''].filter(Boolean).join(' · ');
  const text = escHtml([asset, tx.note].filter(Boolean).join(' • '));
  return assetKey ? `<span title="${escAttr(assetKey)}">${text}</span>` : text;
}

type AccountRef = TxAccountRef;
type CashflowKind = 'income' | 'expense';

let sortKey: 'date' | 'amount' = 'date';
let sortDir: 1 | -1 = -1;
let fSearch = '';
let fMonth = '';
let fCat = '';
let fAcc = '';
let selectedDay = '';
let cashflowView: CashflowKind | null = null;
let monthCache: { month: string; rows: Promise<Tx[]> } | null = null;
const PAGE = 200;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthFormat = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const dayFormat = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const weekdays = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
const transactionLabels: Record<string, string> = {
  expense: 'Pengeluaran', income: 'Pemasukan', transfer: 'Transfer',
  ...Object.fromEntries(cashTransferKinds.map(key => [key, cashTransfers[key].category])),
  external_transfer: externalTransferCategory,
};

/** Dipanggil dari luar (mis. quick action di main) setelah transaksi dibuat agar cache tidak basi. */
export function invalidateTxCache(): void {
  monthCache = null;
}

async function fetchMonth(month: string): Promise<Tx[]> {
  const rows: Tx[] = [];
  // Include all pages before publishing daily amounts.
  for (let offset = 0; ; offset += PAGE) {
    const page = await api.get(`/api/transactions?limit=${PAGE}&offset=${offset}&month=${month}`) as Tx[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

function loadMonth(month: string): Promise<Tx[]> {
  if (monthCache?.month === month) return monthCache.rows;
  const rows = fetchMonth(month).catch((err) => {
    if (monthCache?.rows === rows) invalidateTxCache();
    throw err;
  });
  monthCache = { month, rows };
  return rows;
}

function calendarDate(day: string): Date {
  return new Date(`${day}T00:00:00Z`);
}

function adjacentMonth(month: string, direction: number): string {
  const date = calendarDate(`${month}-01`);
  date.setUTCMonth(date.getUTCMonth() + direction);
  return date.toISOString().slice(0, 7);
}

function cashflowKind(tx: Tx): CashflowKind | undefined {
  if (tx.kind === 'expense' && !tx.investment_symbol) return 'expense';
  if (tx.kind === 'income' && !tx.investment_symbol) return 'income';
}

function cashflow(rows: Tx[]): { income: number; expense: number } {
  let income = 0;
  let expense = 0;
  for (const row of rows) {
    const kind = cashflowKind(row);
    if (kind === 'expense') expense += row.amount_idr;
    if (kind === 'income') income += row.amount_idr;
  }
  return { income, expense };
}

function flowClass(net: number): string {
  return net < 0 ? 'neg' : net > 0 ? 'pos' : '';
}

const showAmount = (amount: number): string => isPrivat() ? '••••••' : formatIdr(amount);

function transactionAmount(tx: Tx): string {
  const sign = isPrivat() ? '' : tx.kind === 'expense' && !tx.investment_symbol ? '−' : tx.kind === 'income' ? '+' : '';
  return sign + showAmount(tx.amount_idr);
}

function totals(rows: Tx[], interactive = false): string {
  const { income, expense } = cashflow(rows);
  const label = (kind: CashflowKind) => interactive
    ? `<button type="button" class="tx-total-button" data-cashflow="${kind}" aria-controls="tx-day-detail"
        aria-pressed="${cashflowView === kind}">${transactionLabels[kind]}</button>`
    : transactionLabels[kind];
  return `<dl class="tx-totals">
    <div><dt>${label('income')}</dt><dd class="pos">${showAmount(income)}</dd></div>
    <div><dt>${label('expense')}</dt><dd class="neg">${showAmount(expense)}</dd></div>
    <div><dt>Selisih</dt><dd class="${flowClass(income - expense)}">${showAmount(income - expense)}</dd></div>
  </dl>`;
}

function calendar(month: string, groups: Map<string, Tx[]>): string {
  const start = calendarDate(`${month}-01`);
  const leading = (start.getUTCDay() + 6) % 7;
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  const today = toWitaInput(new Date().toISOString()).slice(0, 10);
  const gaps = (count: number) => '<span class="tx-day-gap" aria-hidden="true"></span>'.repeat(count);
  const cells = Array.from({ length: end.getUTCDate() }, (_, i) => {
    const day = `${month}-${String(i + 1).padStart(2, '0')}`;
    const dayRows = groups.get(day) ?? [];
    const { income, expense } = cashflow(dayRows);
    const net = income - expense;
    const compact = formatCompactIdr(net).replace(/Rp\s*/, '');
    const amount = isPrivat() ? '•••' : `${net > 0 ? '+' : ''}${compact}`;
    const description = `${dayFormat.format(calendarDate(day))}, ${dayRows.length} transaksi${dayRows.length && !isPrivat() ? `, selisih ${formatIdr(net)}` : ''}`;
    const label = `<span class="tx-day-number">${i + 1}</span>`;
    const current = day === today ? ' aria-current="date"' : '';
    if (!dayRows.length) return `<span class="tx-day tx-day-empty" aria-label="${escAttr(description)}"${current}>${label}</span>`;
    return `<button type="button" class="tx-day" data-day="${day}" aria-controls="tx-day-detail" aria-expanded="${day === selectedDay}"
      aria-label="${escAttr(description)}" title="${escAttr(description)}"${current}>
      ${label}<strong class="tx-day-amount ${flowClass(net)}">${amount}</strong>
      <span class="tx-day-count">${dayRows.length} transaksi</span>
    </button>`;
  }).join('');
  const trailing = (7 - (leading + end.getUTCDate()) % 7) % 7;
  return `<p class="tx-calendar-caption muted">Selisih harian (Rp). Pilih tanggal untuk melihat transaksi.</p>
    <div class="tx-calendar" role="group" aria-label="Kalender transaksi ${monthFormat.format(start)}">
      ${weekdays.map((day) => `<span class="tx-weekday" aria-hidden="true">${day}</span>`).join('')}
      ${gaps(leading)}${cells}${gaps(trailing)}
    </div>`;
}

function matchesFilters(tx: Tx, query: string): boolean {
  return (!fCat || tx.category === fCat)
    && (!fAcc || String(tx.account_id) === fAcc || String(tx.to_account_id) === fAcc)
    && (!query || [tx.note, tx.category, tx.investment_symbol, tx.investment_asset_key].some((value) => value?.toLowerCase().includes(query)));
}

function refreshAfterSave(el: HTMLElement, tx: Tx): void {
  invalidateTxCache();
  if (location.hash.split('?')[0] !== '#/transaksi') return;
  selectedDay = toWitaInput(tx.occurred_at).slice(0, 10);
  fMonth = selectedDay.slice(0, 7) || witaMonth();
  void renderTransactions(el);
}

export async function renderTransactions(el: HTMLElement): Promise<void> {
  const month = fMonth ||= witaMonth();
  el.innerHTML = `<section class="card tx-calendar-card" aria-labelledby="tx-calendar-title">
    <h2 id="tx-calendar-title">Kalender Transaksi</h2>
    <div class="toolbar tx-filters" role="search">
      <input type="search" id="t-search" placeholder="Cari catatan / kategori…" value="${escAttr(fSearch)}" aria-label="Cari transaksi" disabled />
      <select id="t-cat" aria-label="Filter kategori" disabled><option value="">Semua kategori</option></select>
      <select id="t-acc" aria-label="Filter akun" disabled><option value="">Semua akun</option></select>
    </div>
    <div class="tx-month-controls">
      <button type="button" class="btn-ghost icon-btn" id="tx-prev" aria-label="Bulan sebelumnya"${month === '0001-01' ? ' disabled' : ''}>${icons.chevronLeft}</button>
      <div class="tx-month-picker"><input type="month" id="t-month" value="${month}" min="0001-01" max="9999-12" aria-label="Pilih bulan" /></div>
      <button type="button" class="btn-ghost icon-btn" id="tx-next" aria-label="Bulan berikutnya"${month === '9999-12' ? ' disabled' : ''}>${icons.chevronRight}</button>
    </div>
    <div id="tx-month-content" aria-busy="true"><p class="muted" role="status">Memuat transaksi…</p></div>
  </section>
  <section class="card tx-day-detail" id="tx-day-detail" aria-labelledby="tx-day-heading" hidden></section>`;

  const content = el.querySelector<HTMLElement>('#tx-month-content')!;
  const detail = el.querySelector<HTMLElement>('#tx-day-detail')!;
  const current = () => content.isConnected && location.hash.split('?')[0] === '#/transaksi';
  const monthInput = el.querySelector<HTMLInputElement>('#t-month')!;
  const changeMonth = (next: string, focusId: string) => {
    if (!MONTH_PATTERN.test(next) || next.startsWith('0000-') || next === month) {
      monthInput.value = month;
      return;
    }
    fMonth = next;
    selectedDay = '';
    void renderTransactions(el);
    el.querySelector<HTMLElement>(`#${focusId}`)?.focus({ preventScroll: true });
  };
  el.querySelector<HTMLButtonElement>('#tx-prev')!.onclick = () => changeMonth(adjacentMonth(month, -1), 'tx-prev');
  el.querySelector<HTMLButtonElement>('#tx-next')!.onclick = () => changeMonth(adjacentMonth(month, 1), 'tx-next');
  monthInput.onchange = () => changeMonth(monthInput.value || witaMonth(), 't-month');

  let txs: Tx[];
  let accounts: AccountRef[];
  try {
    [txs, accounts] = await Promise.all([loadMonth(month), api.get('/api/accounts') as Promise<AccountRef[]>]);
  } catch (err) {
    if (!current()) return;
    content.setAttribute('aria-busy', 'false');
    content.innerHTML = `<div class="empty" role="status"><p>${escHtml((err as Error).message)}</p><button class="btn-ghost">Coba lagi</button></div>`;
    content.querySelector('button')!.onclick = () => void renderTransactions(el);
    return;
  }
  if (!current()) return;
  content.setAttribute('aria-busy', 'false');

  const accName = new Map(accounts.map((a) => [a.id, a.name]));
  const search = el.querySelector<HTMLInputElement>('#t-search')!;
  const categories = el.querySelector<HTMLSelectElement>('#t-cat')!;
  const accountFilter = el.querySelector<HTMLSelectElement>('#t-acc')!;
  const cats = [...new Set(txs.map((t) => t.category))].sort();
  if (fCat && !cats.includes(fCat)) fCat = '';
  for (const category of cats) categories.add(new Option(category, category));
  for (const account of accounts) accountFilter.add(new Option(account.name, String(account.id)));
  search.disabled = categories.disabled = accountFilter.disabled = false;
  categories.value = fCat;
  accountFilter.value = fAcc;
  fAcc = accountFilter.value;

  const groups = new Map<string, Tx[]>();
  const renderRows = (rows: Tx[]) => {
    const sorted = rows.slice().sort((a, b) => {
      const delta = sortKey === 'amount' ? a.amount_idr - b.amount_idr
        : parseTimestamp(a.occurred_at).getTime() - parseTimestamp(b.occurred_at).getTime();
      return (delta || a.id - b.id) * sortDir;
    });
    return isDesktop() ? `<div class="tbl-wrap">${txTable(sorted, accName)}</div>` : txCards(sorted, accName);
  };
  const updateDetail = (focus = false) => {
    const dayRows = groups.get(selectedDay);
    detail.hidden = !cashflowView && !dayRows;
    detail.innerHTML = '';
    if (cashflowView) {
      const kind = cashflowView;
      const days = [...groups.keys()].sort().reverse().map((day) => {
        const rows = groups.get(day)!.filter((tx) => cashflowKind(tx) === kind);
        if (!rows.length) return '';
        const subtotal = rows.reduce((sum, tx) => sum + tx.amount_idr, 0);
        return `<section class="tx-cashflow-day" data-cashflow-day="${day}">
          <div class="between wrap">
            <h3>${dayFormat.format(calendarDate(day))}</h3>
            <strong class="${kind === 'income' ? 'pos' : 'neg'}">${showAmount(subtotal)}</strong>
          </div>
          ${renderRows(rows)}
        </section>`;
      }).join('');
      detail.innerHTML = `<div class="between wrap">
        <h2 id="tx-day-heading" tabindex="-1">${transactionLabels[kind]} per hari</h2>
        <button type="button" class="btn-ghost" data-close-cashflow>Kembali ke kalender</button>
      </div>
      ${days || `<p class="tx-calendar-empty muted" role="status">Tidak ada ${transactionLabels[kind].toLowerCase()} yang cocok di bulan ini.</p>`}`;
    } else {
      for (const button of content.querySelectorAll<HTMLButtonElement>('button[data-day]')) {
        button.setAttribute('aria-expanded', String(button.dataset.day === selectedDay));
      }
      if (!dayRows) return;
      detail.innerHTML = `<div class="between"><div>
        <h2 id="tx-day-heading" tabindex="-1">${dayFormat.format(calendarDate(selectedDay))}</h2>
        <div class="muted">${dayRows.length} transaksi</div>
      </div><button class="btn-ghost" data-close-day>Tutup</button></div>
      ${totals(dayRows)}
      ${renderRows(dayRows)}`;
    }
    if (focus) detail.querySelector<HTMLElement>('#tx-day-heading')!.focus();
  };
  const updateView = () => {
    groups.clear();
    const query = fSearch.trim().toLowerCase();
    const filtered = txs.filter((tx) => {
      if (!matchesFilters(tx, query)) return false;
      const day = toWitaInput(tx.occurred_at).slice(0, 10);
      if (!day.startsWith(month)) return false;
      const group = groups.get(day);
      if (group) group.push(tx);
      else groups.set(day, [tx]);
      return true;
    });
    if (!groups.has(selectedDay)) selectedDay = '';
    const calendarView = cashflowView ? '' : calendar(month, groups)
      + (filtered.length ? '' : '<p class="tx-calendar-empty muted" role="status">Tidak ada transaksi yang cocok di bulan ini.</p>');
    content.innerHTML = totals(filtered, true) + calendarView;
    updateDetail();
  };
  const closeCashflow = () => {
    const kind = cashflowView;
    cashflowView = null;
    selectedDay = '';
    updateView();
    content.querySelector<HTMLButtonElement>(`[data-cashflow="${kind}"]`)?.focus();
  };
  search.oninput = () => { fSearch = search.value; updateView(); };
  categories.onchange = () => { fCat = categories.value; updateView(); };
  accountFilter.onchange = () => { fAcc = accountFilter.value; updateView(); };
  content.onclick = (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    const kind = button?.dataset.cashflow;
    if (kind === 'income' || kind === 'expense') {
      if (cashflowView === kind) {
        closeCashflow();
      } else {
        cashflowView = kind;
        selectedDay = '';
        updateView();
        detail.querySelector<HTMLElement>('#tx-day-heading')!.focus();
      }
      return;
    }
    const day = button?.dataset.day;
    if (!day) return;
    selectedDay = selectedDay === day ? '' : day;
    updateDetail(!!selectedDay);
  };
  detail.onclick = async (e) => {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    const cashflowDay = button.closest<HTMLElement>('[data-cashflow-day]')?.dataset.cashflowDay;
    if (button.hasAttribute('data-close-cashflow')) {
      closeCashflow();
    } else if (button.hasAttribute('data-close-day')) {
      const dayButton = content.querySelector<HTMLButtonElement>(`[data-day="${selectedDay}"]`);
      selectedDay = '';
      updateDetail();
      dayButton?.focus();
    } else if (button.dataset.sort === 'date' || button.dataset.sort === 'amount') {
      const key = button.dataset.sort;
      sortDir = sortKey === key && sortDir === -1 ? 1 : -1;
      sortKey = key;
      updateDetail();
      const group = cashflowDay ? detail.querySelector(`[data-cashflow-day="${cashflowDay}"]`) : detail;
      group?.querySelector<HTMLButtonElement>(`[data-sort="${key}"]`)?.focus();
    } else if (button.dataset.editId) {
      const tx = groups.get(cashflowDay ?? selectedDay)?.find((row) => row.id === Number(button.dataset.editId));
      if (tx) openEdit(el, tx, accounts);
    } else if (button.dataset.del && !button.disabled && confirm('Hapus transaksi ini? Saldo akan disesuaikan kembali.')) {
      button.disabled = true;
      button.classList.add('btn-loading');
      try {
        await api.del(`/api/transactions/${button.dataset.del}`);
        invalidateTxCache();
        if (current()) await renderTransactions(el);
      } catch (err) {
        alert((err as Error).message);
        button.disabled = false;
        button.classList.remove('btn-loading');
      }
    }
  };
  updateView();

  const kind = new URLSearchParams(location.hash.split('?')[1] ?? '').get('baru');
  if (kind) {
    history.replaceState(null, '', '#/transaksi');
    openNewTransaction(accounts, kind, (tx) => refreshAfterSave(el, tx));
  }
}

function txTable(txs: Tx[], accName: Map<number, string>): string {
  const arrow = (k: string) => (sortKey === k ? (sortDir === 1 ? ' ▲' : ' ▼') : '');
  return `<table class="data fixed"><thead><tr>
    <th${sortKey === 'date' ? ` aria-sort="${sortDir === 1 ? 'ascending' : 'descending'}"` : ''}><button class="tx-sort" data-sort="date" aria-label="Urutkan tanggal">Tanggal${arrow('date')}</button></th>
    <th>Keterangan</th><th>Kategori</th><th>Akun</th>
    <th style="text-align:right"${sortKey === 'amount' ? ` aria-sort="${sortDir === 1 ? 'ascending' : 'descending'}"` : ''}><button class="tx-sort" data-sort="amount" aria-label="Urutkan nominal">Nominal${arrow('amount')}</button></th><th style="text-align:right">Aksi</th>
  </tr></thead><tbody>${txs
    .map(
      (t) => `<tr><td style="white-space:nowrap">${escHtml(fmtTransactionDate(t.occurred_at))}</td>
      <td>${transactionNote(t) || '—'}${t.kind === 'transfer' ? `<div class="muted">→ ${escHtml(accName.get(t.to_account_id ?? -1) ?? '')}</div>` : ''}</td>
      <td>${escHtml(t.category)}</td><td>${escHtml(accName.get(t.account_id ?? -1) ?? '—')}</td>
      <td style="text-align:right" class="${t.kind === 'expense' && !t.investment_symbol ? 'neg' : t.kind === 'income' ? 'pos' : ''}"><strong>${transactionAmount(t)}</strong></td>
      <td style="text-align:right;white-space:nowrap">${t.fee_parent_id ? '<span class="muted">Ikut transaksi asal</span>' : `<button class="btn-ghost" data-edit-id="${t.id}" style="min-height:40px">Ubah</button> <button class="btn-ghost" data-del="${t.id}" style="min-height:40px">Hapus</button>`}</td></tr>`,
    )
    .join('')}</tbody></table>`;
}

function txCards(txs: Tx[], accName: Map<number, string>): string {
  return txs
    .map((t) => {
      const avatarBg = t.kind === 'expense' && !t.investment_symbol ? '#e5484d' : t.kind === 'income' ? '#0e9f6e' : '#2b3445';
      const avatarSign = t.kind === 'expense' && !t.investment_symbol ? '−' : t.kind === 'income' ? '+' : '⇄';
      const amtCls = t.kind === 'expense' && !t.investment_symbol ? 'neg' : t.kind === 'income' ? 'pos' : '';
      return `<div class="between tx-detail-row">
      <div class="row"><span class="avatar" style="width:38px;height:38px;font-size:15px;background:${avatarBg}">${avatarSign}</span>
      <div><strong>${escHtml(t.category)}</strong><div class="muted">${transactionNote(t)}${t.kind === 'transfer' ? ` → ${escHtml(accName.get(t.to_account_id ?? -1) ?? '')}` : ''} • ${escHtml(accName.get(t.account_id ?? -1) ?? '')} • ${escHtml(fmtTransactionDate(t.occurred_at))}</div></div></div>
      <div style="text-align:right"><div class="${amtCls}"><strong>${transactionAmount(t)}</strong></div>
      <div class="row" style="gap:6px;justify-content:flex-end;margin-top:4px">${t.fee_parent_id ? '<span class="muted">Ikut transaksi asal</span>' : `<button class="btn-ghost" data-edit-id="${t.id}" style="min-height:40px;font-size:12px;padding:4px 10px">Ubah</button><button class="btn-ghost" data-del="${t.id}" style="min-height:40px;font-size:12px;padding:4px 10px">Hapus</button>`}</div></div></div>`;
    })
    .join('');
}

function wireBankPicker(body: HTMLElement, id: 'origin' | 'destination') {
  const kind = body.querySelector<HTMLInputElement | HTMLSelectElement>('#f-kind')!;
  const select = body.querySelector<HTMLSelectElement>(`#f-${id}-bank`)!;
  const custom = body.querySelector<HTMLInputElement>(`#f-${id}-custom-bank`)!;
  const customWrap = body.querySelector<HTMLElement>(`#f-${id}-custom-bank-wrap`)!;
  let loaded = false;
  const load = async () => {
    if (loaded || !['external_transfer', 'transfer'].includes(kind.value)) return;
    loaded = true;
    try {
      const banks = await api.get('/api/transactions/destination-banks') as string[];
      const known = new Set([...select.options].map(option => option.value.toLowerCase()));
      for (const bank of banks) {
        if (known.has(bank.toLowerCase())) continue;
        select.add(new Option(bank, bank), select.options.length - 1);
        known.add(bank.toLowerCase());
      }
    } catch { loaded = false; }
  };
  select.addEventListener('change', () => {
    customWrap.hidden = select.value !== '__other__';
    if (!customWrap.hidden) custom.focus();
  });
  kind.addEventListener('change', () => void load());
  void load();
  return () => normalizeDestinationBank(select.value === '__other__' ? custom.value : select.value);
}

export function openNewTransaction(accounts: AccountRef[], kind: string, onSaved: (tx: Tx) => void): void {
  if (document.querySelector('.modal-back')) return;
  const activeAccounts = accounts.filter((account) => account.is_active);
  if (activeAccounts.length === 0) {
    location.hash = '#/akun';
    return;
  }
  const { close, el: body } = openModal('Catat Transaksi', txForm(activeAccounts, kind));
  wireCatOptions(body);
  wireTxAccounts(body, activeAccounts);
  wireTxNotes(body);
  const destinationBank = wireBankPicker(body, 'destination');
  const originBank = wireBankPicker(body, 'origin');
  const save = body.querySelector<HTMLButtonElement>('#f-save')!;
  const type = body.querySelector<HTMLSelectElement>('#f-kind')!;
  const fields = body.querySelector<HTMLElement>('#purchase-fields')!;
  const assetType = fields.querySelector<HTMLSelectElement>('#p-type')!;
  const asset = fields.querySelector<HTMLSelectElement>('#p-symbol')!;
  const custom = fields.querySelector<HTMLInputElement>('#p-custom')!;
  let options: { type: string; symbol: string; name: string }[] = [];
  const fillAssets = () => {
    const seen = new Set<string>();
    asset.innerHTML = options.filter(a => a.type === assetType.value && !seen.has(a.symbol) && seen.add(a.symbol))
      .map(a => `<option value="${escAttr(a.symbol)}">${escHtml(a.name || a.symbol)} (${escHtml(a.symbol)})</option>`).join('') + '<option value="">Aset lain…</option>';
    custom.hidden = Boolean(asset.value);
  };
  asset.onchange = () => { custom.hidden = Boolean(asset.value); };
  assetType.onchange = fillAssets;
  type.addEventListener('change', () => { fields.hidden = type.value !== 'purchase'; });
  const feeWrap = body.querySelector<HTMLElement>('#f-fee-wrap')!;
  const originWrap = body.querySelector<HTMLElement>('#f-origin-bank-wrap')!;
  const destinationWrap = body.querySelector<HTMLElement>('#f-destination-bank-wrap')!;
  const fee = body.querySelector<HTMLInputElement>('#f-fee')!;
  const feeStatus = body.querySelector<HTMLElement>('#f-fee-status')!;
  let revision = 0;
  let feeEdited = false;
  let suggested = false;
  let feeLookup = false;
  let previousSource = '';
  let previousTarget = '';
  const knownBank = (name: string | undefined) =>
    commonDestinationBanks.find(bank => bank === normalizeDestinationBank(name ?? '')) ?? '';
  const prefillBank = (id: 'origin' | 'destination', name: string | undefined) => {
    body.querySelector<HTMLSelectElement>(`#f-${id}-bank`)!.value = knownBank(name);
    body.querySelector<HTMLElement>(`#f-${id}-custom-bank-wrap`)!.hidden = true;
  };
  fee.addEventListener('input', () => {
    feeEdited = true;
    suggested = false;
    feeStatus.textContent = '';
  });
  const syncFee = async () => {
    const current = ++revision;
    feeLookup = false;
    const kind = type.value;
    feeWrap.hidden = !supportsAdminFee(kind);
    const from = body.querySelector<HTMLSelectElement>('#f-acc')!.value;
    const to = body.querySelector<HTMLSelectElement>('#f-to')!.value;
    const source = activeAccounts.find(account => String(account.id) === from);
    const target = activeAccounts.find(account => String(account.id) === to);
    const bankTransfer = source?.type === 'bank' && (kind === 'external_transfer' || (kind === 'transfer' && target?.type === 'bank'));
    originWrap.hidden = !bankTransfer;
    destinationWrap.hidden = kind !== 'external_transfer' && !bankTransfer;
    if (previousSource !== from) {
      prefillBank('origin', source?.type === 'bank' ? source.name : undefined);
      previousSource = from;
    }
    const targetKey = kind === 'transfer' ? to : '';
    if (previousTarget !== targetKey) {
      prefillBank('destination', targetKey && target?.type === 'bank' ? target.name : undefined);
      previousTarget = targetKey;
    }
    if (suggested) fee.value = '';
    suggested = false;
    feeStatus.textContent = '';
    if (feeWrap.hidden || feeEdited) return;
    const method = body.querySelector<HTMLSelectElement>('#f-transfer-method')!.value;
    const origin = originBank();
    const destination = destinationBank();
    const defaultFee = bankTransfer ? defaultBankTransferFee(origin, destination, method) : null;
    const fillFee = (amount: number, message: string) => {
      fee.value = amount.toLocaleString('id-ID');
      suggested = true;
      feeStatus.textContent = message;
    };
    if (defaultFee === 0) {
      fillFee(0, 'Sesama bank. Bisa diubah.');
      return;
    }
    if (!from || !method || (kind === 'external_transfer' ? !destination : !to)) return;
    feeLookup = true;
    const query = new URLSearchParams({ kind, account_id: from, transfer_method: method,
      ...(kind === 'external_transfer' ? { destination_bank: destination } : { to_account_id: to }) });
    try {
      const result = await api.get(`/api/transactions/fee-suggestion?${query}`) as { fee_idr: number | null };
      if (current !== revision || feeEdited || !fee.isConnected) return;
      if (result.fee_idr !== null) {
        fillFee(result.fee_idr, 'Diisi dari riwayat. Bisa diubah.');
      } else if (defaultFee !== null) {
        fillFee(defaultFee, 'Tarif default antarbank. Bisa diubah.');
      } else {
        feeStatus.textContent = 'Belum ada biaya untuk kombinasi ini di riwayat.';
      }
    } catch { /* Transaction entry still works if the lookup fails. */ }
    finally { if (current === revision) feeLookup = false; }
  };
  for (const id of ['#f-kind', '#f-acc', '#f-to', '#f-origin-bank', '#f-origin-custom-bank', '#f-destination-bank', '#f-destination-custom-bank', '#f-transfer-method']) {
    body.querySelector(id)!.addEventListener('change', () => void syncFee());
  }
  void syncFee();
  fields.hidden = type.value !== 'purchase';
  fillAssets();
  void api.get('/api/portfolio/purchase-options').then(data => { options = data as typeof options; fillAssets(); }).catch(() => {});
  save.onclick = async () => {
    if (save.disabled) return;
    if (feeLookup && !feeEdited) {
      feeStatus.textContent = 'Sedang mencari biaya di riwayat. Coba simpan lagi sebentar.';
      return;
    }
    save.disabled = type.disabled = true;
    save.classList.add('btn-loading');
    const v = (id: string) => (body.querySelector(id) as HTMLInputElement | HTMLSelectElement).value;
    try {
      const date = v('#f-date');
      const kind = v('#f-kind');
      const saved = await postFinance(kind === 'purchase' ? '/api/portfolio/purchases' : '/api/transactions', {
        ...(kind === 'purchase' ? { type: assetType.value, symbol: asset.value || custom.value.trim(), name: options.find(a => a.type === assetType.value && a.symbol === asset.value)?.name || custom.value.trim(), qty: readDecimal(fields.querySelector('#p-qty')!) } : {}),
        kind,
        amount_idr: readNumber(body.querySelector('#f-amount')!, 1),
        ...(supportsAdminFee(kind) ? { fee_idr: readNumber(body.querySelector('#f-fee')!),
          destination_bank: kind === 'external_transfer' ? destinationBank() : '', transfer_method: v('#f-transfer-method') } : {}),
        account_id: Number(v('#f-acc')),
        ...(kind === 'transfer' || cashTransferKind(kind) ? { to_account_id: Number(v('#f-to')) } : {}),
        category: v('#f-cat') || 'Lainnya',
        note: v('#f-note'),
        ...(date ? { occurred_at: readOccurredAt(body) } : {}),
      }, transactionLabels[kind] ?? 'Transaksi') as Tx;
      close();
      onSaved(saved);
    } catch (e) {
      alert((e as Error).message);
      save.disabled = type.disabled = false;
      save.classList.remove('btn-loading');
    }
  };
}

function openEdit(el: HTMLElement, tx: Tx, accounts: AccountRef[]): void {
  const init: TxFormInit = {
    amount_idr: tx.amount_idr,
    fee_idr: tx.fee_idr,
    destination_bank: tx.destination_bank,
    transfer_method: tx.transfer_method,
    account_id: tx.account_id,
    to_account_id: tx.to_account_id,
    category: tx.category,
    note: tx.note,
    occurred_at: tx.occurred_at,
    lockKind: true,
  };
  const kind = tx.investment_symbol ? (tx.kind === 'expense' ? 'purchase' : 'investment_withdrawal') : tx.kind === 'expense' && tx.category === externalTransferCategory ? 'external_transfer' : cashTransferKind(tx.kind, tx.category) ?? tx.kind;
  const { close, el: body } = openModal(`Ubah Transaksi`, txForm(accounts, kind, init));
  wireCatOptions(body);
  wireTxAccounts(body, accounts);
  wireTxNotes(body);
  const destinationBank = wireBankPicker(body, 'destination');
  const dateField = body.querySelector<HTMLInputElement>('#f-date')!;
  if (kind === 'purchase') body.querySelector<HTMLInputElement>('#f-amount')!.readOnly = true;
  const originalDate = dateField.value;
  (body.querySelector('#f-save') as HTMLButtonElement).onclick = async (e) => {
    const btn = e.target as HTMLButtonElement;
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add('btn-loading');
    const v = (id: string) => (body.querySelector(id) as HTMLInputElement | HTMLSelectElement).value;
    try {
      const saved = await api.patch(`/api/transactions/${tx.id}`, {
        amount_idr: readNumber(body.querySelector('#f-amount')!, 1),
        ...(supportsAdminFee(kind) ? { fee_idr: readNumber(body.querySelector('#f-fee')!),
          destination_bank: kind === 'external_transfer' ? destinationBank() : '', transfer_method: v('#f-transfer-method') } : {}),
        account_id: Number(v('#f-acc')),
        ...(tx.kind === 'transfer' ? { to_account_id: Number(v('#f-to')) } : {}),
        category: v('#f-cat') || tx.category,
        note: v('#f-note'),
        ...(dateField.value !== originalDate ? { occurred_at: readOccurredAt(body) } : {}),
      }) as Tx;
      close();
      refreshAfterSave(el, saved);
    } catch (err) {
      alert((err as Error).message);
      btn.disabled = false;
      btn.classList.remove('btn-loading');
    }
  };
}
