import { icons } from '../components/icons.js';
import { api } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { pendingFinanceSaves, postFinance, retryFinanceSave } from '../lib/financeRequests.js';
import { formatIdr, fmtDate, fmtTransactionDate } from '../lib/format.js';
import { readNumber } from '../lib/numericInput.js';
import { isPrivat } from '../lib/state.js';
import { openModal, TX_CATEGORIES } from '../components/modal.js';
import { toWitaInput } from '../../shared/time.js';
import { invalidateTxCache } from './transactions.js';

interface Account {
  id: number; name: string; balance_idr: number; is_active: number;
}
interface Budget {
  category: string; amount_idr: number; spent_idr: number;
}
interface Draft {
  id: number; name: string; kind: 'income' | 'expense'; account_id: number;
  amount_idr: number; category: string; next_date: string;
}
interface Snapshot {
  accounts: Account[];
  tx?: { amount_idr: number; category: string; note: string };
  reason?: string;
}
interface History {
  id: number; action: string; transaction_id: number | null;
  before: Snapshot | null; after: Snapshot | null; created_at: string;
}

const show = (amount: number) => isPrivat() ? '••••••' : formatIdr(amount);
const field = (body: HTMLElement, id: string) => body.querySelector<HTMLInputElement>(`#${id}`)!;
const today = () => toWitaInput(new Date().toISOString()).slice(0, 10);
const labels: Record<string, string> = { create: 'Dicatat', update: 'Diubah', delete: 'Dihapus', reconcile: 'Koreksi saldo' };
let month = '';
let before: number | undefined;
let renderId = 0;

function moneyInput(id: string, label: string, value: number | '' = ''): string {
  return `<label for="${id}">${label}</label><input id="${id}" data-number inputmode="numeric" value="${value}" required />`;
}

function openForm(title: string, inputs: string, submit: (body: HTMLElement) => Promise<unknown>, refresh: () => void) {
  const { close, el: body } = openModal(title, `<form>${inputs}
    <p class="muted" role="status" data-form-error></p>
    <button class="btn-primary" type="submit">Simpan</button>
  </form>`);
  const form = body.querySelector('form')!;
  const button = form.querySelector('button')!;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    try {
      await submit(body);
      invalidateTxCache();
      close();
      refresh();
    } catch (error) {
      form.querySelector('[data-form-error]')!.textContent = (error as Error).message;
      button.disabled = false;
    }
  };
  return body;
}

function historyRow(row: History): string {
  const tx = row.after?.tx ?? row.before?.tx;
  const previous = row.before?.tx;
  const amount = tx ? (previous && row.after?.tx && previous.amount_idr !== tx.amount_idr
    ? `${show(previous.amount_idr)} → ${show(tx.amount_idr)}` : show(tx.amount_idr)) : '';
  const accounts = (row.after?.accounts ?? []).map((account) => {
    const prior = row.before?.accounts.find((item) => item.id === account.id);
    return `<div class="muted">${escHtml(account.name)} · ${prior ? `${show(prior.balance_idr)} → ` : ''}${show(account.balance_idr)}</div>`;
  }).join('');
  return `<li class="acc-item">
    <div class="between wrap"><strong>${labels[row.action] ?? 'Perubahan'}${row.transaction_id ? ` #${row.transaction_id}` : ''}</strong>
      <span class="muted">${fmtTransactionDate(row.created_at)}</span></div>
    ${tx ? `<div>${escHtml(tx.category)}${tx.note ? ` · ${escHtml(tx.note)}` : ''} · ${amount}</div>` : ''}
    ${row.after?.reason ? `<div>${escHtml(row.after.reason)}</div>` : ''}${accounts}</li>`;
}

export async function renderFinance(el: HTMLElement): Promise<void> {
  const id = ++renderId;
  const selectedMonth = month ||= today().slice(0, 7);
  const [accounts, budgets, drafts, history, categoryLists] = await Promise.all([
    api.get('/api/accounts') as Promise<Account[]>,
    api.get(`/api/finance/budgets?month=${selectedMonth}`) as Promise<Budget[]>,
    api.get('/api/finance/recurring') as Promise<Draft[]>,
    api.get(`/api/finance/history${before ? `?before=${before}` : ''}`) as Promise<History[]>,
    api.get('/api/transactions/categories') as Promise<Record<'income' | 'expense', string[]>>,
  ]);
  if (id !== renderId || location.hash.split('?')[0] !== '#/kelola') return;
  const pending = pendingFinanceSaves();
  const active = accounts.filter((account) => account.is_active);
  const accountOptions = active.map((account) => `<option value="${account.id}">${escHtml(account.name)}</option>`).join('');
  el.innerHTML = `<div class="finance-grid"><a class="kpr-entry" href="#/kelola/kpr" aria-label="KPR"><span class="kpr-icon">${icons.bank}</span><span><strong>KPR</strong><small>Jadwal cicilan dan simulasi pelunasan</small></span><span aria-hidden="true">→</span></a>
    ${pending.length ? `<section class="card finance-section">
      <h2 class="section-heading">Simpan tertunda</h2><p class="muted">Coba lagi untuk memastikan status pencatatan sebelumnya.</p>
      <ul class="finance-list">${pending.map((entry, index) => `<li class="between wrap"><span>${escHtml(entry.label)}</span>
        <button class="btn-ghost" data-retry="${index}">Coba lagi</button></li>`).join('')}</ul>
    </section>` : ''}
    <section class="card finance-section">
      <h2 class="section-heading">Rekonsiliasi saldo</h2>
      <p class="muted">Bandingkan saldo FinTrack dengan saldo aktual. Koreksi tercatat di riwayat.</p>
      <button class="btn-primary" id="finance-reconcile"${active.length ? '' : ' disabled'}>Bandingkan saldo</button>
    </section>
    <section class="card finance-section">
      <div class="between wrap"><h2 class="section-heading">Anggaran kategori</h2>
        <input type="month" aria-label="Bulan anggaran" id="finance-month" min="0001-01" max="9999-12" value="${selectedMonth}" /></div>
      <button class="btn-primary" id="finance-budget">Tambah anggaran</button>
      <ul class="finance-list">${budgets.map((budget, index) => `<li class="acc-item">
        <strong>${escHtml(budget.category)}</strong><div>Terpakai ${show(budget.spent_idr)} dari ${show(budget.amount_idr)}</div>
        <div class="${budget.spent_idr > budget.amount_idr ? 'neg' : 'muted'}">${budget.spent_idr > budget.amount_idr
          ? `Melebihi ${show(budget.spent_idr - budget.amount_idr)}` : `Sisa ${show(budget.amount_idr - budget.spent_idr)}`}</div>
        <div class="row wrap"><button class="btn-ghost" data-budget="${index}">Ubah</button>
          <button class="btn-ghost" data-budget-delete="${index}">Hapus</button></div></li>`).join('') || '<li class="muted">Belum ada anggaran bulan ini.</li>'}</ul>
    </section>
    <section class="card finance-section">
      <h2 class="section-heading">Transaksi bulanan berulang</h2>
      <button class="btn-primary" id="finance-recurring"${active.length ? '' : ' disabled'}>Tambah jadwal</button>
      <ul class="finance-list">${drafts.map((draft, index) => `<li class="acc-item">
        <strong>${escHtml(draft.name)}</strong>
        <div>${draft.kind === 'income' ? 'Pemasukan' : 'Pengeluaran'} · ${show(draft.amount_idr)} · ${escHtml(draft.category)}</div>
        <div class="muted">${escHtml(accounts.find((account) => account.id === draft.account_id)?.name ?? 'Akun')} · Jatuh tempo ${fmtDate(draft.next_date)}</div>
        <div class="row wrap">${draft.next_date <= today() ? `<button class="btn-ghost" data-draft="${index}">Periksa dan catat</button>` : ''}
          <button class="btn-ghost" data-draft-delete="${index}">Hapus jadwal</button></div></li>`).join('') || '<li class="muted">Belum ada jadwal bulanan.</li>'}</ul>
    </section>
    <section class="card finance-section">
      <h2 class="section-heading">Riwayat perubahan</h2>
      <ul class="finance-list">${history.map(historyRow).join('') || '<li class="muted">Belum ada perubahan tercatat di halaman ini.</li>'}</ul>
      <div class="row wrap">${before ? '<button class="btn-ghost" id="finance-history-new">Terbaru</button>' : ''}
        ${history.length === 50 ? '<button class="btn-ghost" id="finance-history-more">Lebih lama</button>' : ''}</div>
    </section>
    <p class="muted" id="finance-status" role="status"></p>
  </div>`;
  const status = el.querySelector<HTMLElement>('#finance-status')!;
  const refresh = () => void renderFinance(el).catch((error: Error) => { status.textContent = error.message; });
  const bind = (selector: string, action: (button: HTMLButtonElement) => void) => {
    el.querySelectorAll<HTMLButtonElement>(selector).forEach((button) => { button.onclick = () => action(button); });
  };
  const perform = async (button: HTMLButtonElement, operation: () => Promise<unknown>) => {
    button.disabled = true;
    try {
      await operation();
      invalidateTxCache();
      await renderFinance(el);
    } catch (error) {
      status.textContent = (error as Error).message;
      button.disabled = false;
    }
  };

  bind('[data-retry]', (button) => void perform(button, () => retryFinanceSave(pending[Number(button.dataset.retry)])));
  field(el, 'finance-month').onchange = (event) => {
    const input = event.target as HTMLInputElement;
    if (!input.value || !input.validity.valid) { input.value = selectedMonth; return; }
    month = input.value;
    refresh();
  };
  bind('#finance-history-new', () => { before = undefined; refresh(); });
  bind('#finance-history-more', () => { before = history.at(-1)?.id; refresh(); });

  bind('#finance-reconcile', () => {
    const body = openForm('Bandingkan saldo', `
      <label for="rec-account">Akun</label><select id="rec-account">${accountOptions}</select>
      ${moneyInput('rec-actual', 'Saldo aktual (Rp)')}
      <p id="rec-difference" class="muted" role="status"></p>
      <label for="rec-reason">Alasan koreksi</label><input id="rec-reason" maxlength="250" required />`,
    (form) => {
      const account = active.find((row) => row.id === Number(field(form, 'rec-account').value))!;
      return postFinance('/api/finance/reconcile', {
        account_id: account.id, expected_balance_idr: account.balance_idr,
        actual_balance_idr: readNumber(field(form, 'rec-actual')), reason: field(form, 'rec-reason').value.trim(),
      }, `Koreksi saldo ${account.name}`);
    }, refresh);
    const actual = field(body, 'rec-actual');
    const accountField = field(body, 'rec-account');
    const difference = body.querySelector<HTMLElement>('#rec-difference')!;
    const compare = () => {
      const account = active.find((row) => row.id === Number(accountField.value))!;
      const amount = Number(actual.value.replaceAll('.', ''));
      difference.textContent = `Saldo FinTrack ${show(account.balance_idr)}${actual.value && Number.isSafeInteger(amount)
        ? ` · Selisih ${show(amount - account.balance_idr)}` : ''}`;
    };
    accountField.onchange = actual.oninput = compare;
    compare();
  });

  const categories = (kind: 'income' | 'expense') => [...new Set([...TX_CATEGORIES[kind], ...(categoryLists[kind] ?? [])])]
    .map((category) => `<option value="${escAttr(category)}"></option>`).join('');
  function editBudget(budget?: Budget): void {
    openForm(budget ? 'Ubah anggaran' : 'Tambah anggaran', `
      <label for="budget-category">Kategori pengeluaran</label><input id="budget-category" list="budget-categories"
        maxlength="60" value="${escAttr(budget?.category ?? '')}" ${budget ? 'readonly' : 'required'} />
      <datalist id="budget-categories">${categories('expense')}</datalist>
      ${moneyInput('budget-amount', 'Batas anggaran (Rp)', budget?.amount_idr)}`,
    (body) => api.put('/api/finance/budgets', {
      month: selectedMonth, category: field(body, 'budget-category').value, amount_idr: readNumber(field(body, 'budget-amount'), 1),
    }), refresh);
  }
  bind('#finance-budget', () => editBudget());
  bind('[data-budget]', (button) => editBudget(budgets[Number(button.dataset.budget)]));
  bind('[data-budget-delete]', (button) => {
    const budget = budgets[Number(button.dataset.budgetDelete)];
    if (confirm(`Hapus anggaran ${budget.category}?`)) void perform(button, () =>
      api.put('/api/finance/budgets', { month: selectedMonth, category: budget.category, amount_idr: 0 }));
  });
  bind('#finance-recurring', () => {
    const body = openForm('Tambah jadwal bulanan', `
      <label for="schedule-name">Nama jadwal</label><input id="schedule-name" maxlength="100" required />
      <label for="schedule-kind">Jenis</label><select id="schedule-kind"><option value="expense">Pengeluaran</option><option value="income">Pemasukan</option></select>
      <label for="schedule-account">Akun</label><select id="schedule-account">${accountOptions}</select>
      <label for="schedule-category">Kategori</label><input id="schedule-category" list="schedule-categories" maxlength="60" required />
      <datalist id="schedule-categories">${categories('expense')}</datalist>
      ${moneyInput('schedule-amount', 'Nominal (Rp)')}
      <label for="schedule-date">Tanggal pertama (WITA)</label><input type="date" id="schedule-date" value="${today()}" required />`,
    (form) => postFinance('/api/finance/recurring', {
      name: field(form, 'schedule-name').value.trim(), kind: field(form, 'schedule-kind').value,
      account_id: Number(field(form, 'schedule-account').value), category: field(form, 'schedule-category').value.trim(),
      amount_idr: readNumber(field(form, 'schedule-amount'), 1), start_date: field(form, 'schedule-date').value,
    }, 'Tambah jadwal bulanan'), refresh);
    field(body, 'schedule-kind').onchange = () => {
      const kind = field(body, 'schedule-kind').value === 'income' ? 'income' : 'expense';
      body.querySelector('#schedule-categories')!.innerHTML = categories(kind);
    };
  });
  bind('[data-draft]', (button) => {
    const draft = drafts[Number(button.dataset.draft)];
    openForm(`Catat ${draft.name}`, `${moneyInput('draft-amount', 'Nominal (Rp)', draft.amount_idr)}
      <label for="draft-date">Tanggal transaksi (WITA)</label><input type="date" id="draft-date" value="${draft.next_date}" max="${today()}" required />`,
    (body) => postFinance(`/api/finance/recurring/${draft.id}/post`, {
      expected_date: draft.next_date, occurred_on: field(body, 'draft-date').value,
      amount_idr: readNumber(field(body, 'draft-amount'), 1),
    }, draft.name), refresh);
  });
  bind('[data-draft-delete]', (button) => {
    const draft = drafts[Number(button.dataset.draftDelete)];
    if (confirm(`Hapus jadwal ${draft.name}?`)) void perform(button, () => api.del(`/api/finance/recurring/${draft.id}`));
  });
}
