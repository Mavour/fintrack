import { animate } from 'motion/mini';
import { icons } from './icons.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { api } from '../lib/api.js';
import { cashTransferKind, cashTransferKinds, cashTransfers, externalTransferCategory, supportsAdminFee, commonDestinationBanks, normalizeDestinationBank } from '../../shared/cashTransfer.js';
import { wireNumericInputs } from '../lib/numericInput.js';
import { toWitaInput, fromWitaInput } from '../../shared/time.js';

export { escAttr };

export function openModal(title: string, bodyHtml: string, options?: { sheet?: boolean; refresh?: () => void }): { close: () => void; el: HTMLElement } {
  const root = document.getElementById('modal-root')!;
  const back = document.createElement('dialog');
  back.className = 'modal-back';
  if (options?.sheet) back.classList.add('lp-sheet');
  back.dataset.slot = 'dialog-overlay';
  back.setAttribute('aria-label', title);
  back.innerHTML = `<div class="modal" data-slot="dialog-content">
    ${options?.sheet ? '<div class="lp-sheet-handle" aria-hidden="true"></div>' : ''}
    <div class="between modal-header" data-slot="dialog-header"><h2 data-slot="dialog-title">${escHtml(title)}</h2><div class="lp-sheet-actions">${options?.refresh ? `<button type="button" class="btn-ghost icon-btn" data-sheet-refresh aria-label="Segarkan detail">${icons.refresh}</button>` : ''}<button type="button" class="btn-ghost icon-btn" data-x aria-label="Tutup">${icons.close}</button></div></div>
    <div class="modal-scroll"><div data-body>${bodyHtml}</div></div></div>`;
  const previouslyFocused = document.activeElement as HTMLElement | null;
  root.appendChild(back);
  const panel = back.querySelector<HTMLElement>('.modal')!;
  const scroll = back.querySelector<HTMLElement>('.modal-scroll')!;
  const body = back.querySelector<HTMLElement>('[data-body]')!;
  wireNumericInputs(body);

  const viewport = window.visualViewport;
  const mobile = window.matchMedia('(max-width: 899px)');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const offset = mobile.matches ? 'translateY(16px)' : 'translateY(6px)';
  let frame = 0;
  const fitToViewport = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (!mobile.matches || !viewport) return;
      if (viewport.scale === 1) {
        back.style.setProperty('--modal-top', `${viewport.offsetTop}px`);
        back.style.setProperty('--modal-height', `${viewport.height}px`);
      } else {
        back.style.removeProperty('--modal-top');
        back.style.removeProperty('--modal-height');
      }
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !scroll.contains(focused)) return;
      const field = focused.getBoundingClientRect();
      const area = scroll.getBoundingClientRect();
      if (field.bottom > area.bottom - 8) scroll.scrollTop += field.bottom - area.bottom + 8;
      else if (field.top < area.top + 8) scroll.scrollTop -= area.top + 8 - field.top;
    });
  };
  viewport?.addEventListener('resize', fitToViewport);
  viewport?.addEventListener('scroll', fitToViewport);
  back.addEventListener('focusin', fitToViewport);
  back.showModal();
  fitToViewport();
  let motion = reduceMotion.matches ? undefined : animate(panel, {
    transform: [offset, 'none'], opacity: [0.65, 1],
  }, { duration: 0.18, ease: 'easeOut' });
  let closing = false;
  const close = () => {
    if (!back.isConnected) return;
    motion?.cancel();
    cancelAnimationFrame(frame);
    viewport?.removeEventListener('resize', fitToViewport);
    viewport?.removeEventListener('scroll', fitToViewport);
    back.close();
    back.remove();
    previouslyFocused?.focus?.({ preventScroll: true });
    document.dispatchEvent(new Event('modal:closed'));
  };
  const dismiss = () => {
    if (closing) return;
    if (reduceMotion.matches) return close();
    closing = true;
    motion?.complete();
    motion = animate(panel, { transform: ['none', offset], opacity: [1, 0] }, { duration: 0.13, ease: 'easeIn' });
    void motion.then(close);
  };
  back.addEventListener('cancel', (e) => {
    e.preventDefault();
    dismiss();
  });
  back.addEventListener('click', (e) => {
    if (e.target === back || (e.target as HTMLElement).closest('[data-x]')) dismiss();
  });
  back.querySelector('[data-sheet-refresh]')?.addEventListener('click', () => options?.refresh?.());
  if (options?.sheet) {
    const handle = back.querySelector<HTMLElement>('.lp-sheet-handle')!;
    let start = 0;
    handle.onpointerdown = event => { start = event.clientY; handle.setPointerCapture(event.pointerId); };
    handle.onpointerup = event => { if (event.clientY - start > 45) dismiss(); };
    back.querySelector<HTMLElement>('[data-x]')?.focus({ preventScroll: true });
  }
  if (!mobile.matches) {
    const first = body.querySelector<HTMLElement>('input:not([type="hidden"], [hidden], [disabled]), select:not([disabled]), button.btn-primary');
    first?.focus({ preventScroll: true });
  }
  return { close, el: body };
}

export const TX_CATEGORIES: Record<string, string[]> = {
  expense: ['Makan', 'Transport', 'Belanja', 'Hiburan', 'Kesehatan', 'Pendidikan', 'Tagihan', 'Rumah Tangga', 'Lainnya'],
  income: ['Gaji', 'Bonus', 'Hadiah', 'Bunga & Dividen', 'Lainnya'],
  transfer: ['Pindah Dana'],
  ...Object.fromEntries(cashTransferKinds.map(key => [key, [cashTransfers[key].category]])),
  external_transfer: [externalTransferCategory],
  purchase: ['Investasi'],
  investment_withdrawal: ['Pencairan Investasi'],
};

export interface TxAccountRef {
  id: number;
  name: string;
  type: string;
  is_active: number;
}

/** Cash transfers only offer active accounts that match their direction. */
export function wireTxAccounts(body: HTMLElement, accounts: TxAccountRef[]): void {
  const kind = body.querySelector('#f-kind') as HTMLSelectElement;
  const from = body.querySelector('#f-acc') as HTMLSelectElement;
  const to = body.querySelector('#f-to') as HTMLSelectElement | null;
  if (from.tagName !== 'SELECT' || !to) return;
  const toWrap = body.querySelector('#f-to-wrap') as HTMLElement;
  const hint = body.querySelector('#f-withdrawal-hint') as HTMLElement;
  const save = body.querySelector('#f-save') as HTMLButtonElement;
  const fill = (select: HTMLSelectElement, rows: TxAccountRef[], empty: string) => {
    const previous = select.value;
    select.innerHTML = rows.length
      ? rows.map((a) => `<option value="${a.id}">${escHtml(a.name)}</option>`).join('')
      : `<option value="">${empty}</option>`;
    if (rows.some((a) => String(a.id) === previous)) select.value = previous;
  };
  const sync = () => {
    const cashKind = cashTransferKind(kind.value);
    const cashTransfer = cashKind ? cashTransfers[cashKind] : undefined;
    const investment = kind.value === 'investment_withdrawal';
    const editing = kind.tagName === 'INPUT';
    const labels = { bank: 'bank', cash: 'tunai', e_wallet: 'e-wallet' };
    const external = kind.value === 'external_transfer';
    const internal = kind.value === 'transfer';
    const sourceType = investment || external || kind.value === 'purchase' ? 'bank' : cashTransfer?.from;
    const eligible = (field: HTMLSelectElement, type?: keyof typeof labels) =>
      accounts.filter(a => (a.is_active && (!type || a.type === type)) || (editing && String(a.id) === field.value));
    const sources = eligible(from, sourceType);
    fill(from, sources, sourceType ? `Belum ada akun ${labels[sourceType]} aktif` : 'Belum ada akun aktif');
    const destinations = eligible(to, cashTransfer?.to).filter(a => !internal || String(a.id) !== from.value);
    fill(to, destinations, cashTransfer ? `Belum ada akun ${labels[cashTransfer.to]} aktif` : 'Belum ada akun tujuan lain yang aktif');
    toWrap.style.display = kind.value === 'transfer' || cashTransfer ? 'block' : 'none';
    body.querySelector('label[for="f-acc"]')!.textContent = cashTransfer ? `Dari akun ${labels[cashTransfer.from]}`
      : external ? 'Rekening asal' : investment ? 'Rekening tujuan' : kind.value === 'income' ? 'Masuk ke akun' : 'Dari akun';
    body.querySelector('label[for="f-to"]')!.textContent = cashTransfer ? `Masuk ke akun ${labels[cashTransfer.to]}` : 'Ke akun';
    const missing = (Boolean(cashTransfer) || internal) && (!sources.length || !destinations.length);
    hint.hidden = !cashTransfer && !external && !missing;
    hint.textContent = external ? (sources.length ? '' : 'Tambahkan rekening bank aktif di menu Akun & Bank.') : missing
      ? 'Tambahkan akun asal dan tujuan yang aktif di menu Akun & Bank.'
      : 'Saldo akun asal berkurang dan saldo akun tujuan bertambah. Biaya admin, jika ada, dicatat terpisah sebagai pengeluaran.';
    save.disabled = missing || (external && !sources.length) || (kind.value === 'purchase' && !sources.length);
  };
  kind.addEventListener('change', sync);
  from.addEventListener('change', () => { if (kind.value === 'transfer') sync(); });
  sync();
}

/** Keep presets and saved categories together without duplicate names. */
export function catOptions(kind: string, saved: string[] = [], selected = ''): string {
  const names = new Map<string, string>();
  for (const name of [...(TX_CATEGORIES[kind] ?? TX_CATEGORIES.expense), ...saved, ...(selected ? [selected] : [])]) {
    names.set(name.toLocaleLowerCase(), name);
  }
  return [...names.values()].map((name) => `<option${name === selected ? ' selected' : ''}>${escHtml(name)}</option>`).join('');
}

/** Load shared categories and allow adding one without leaving the transaction. */
export function wireCatOptions(body: HTMLElement): void {
  const kindSel = body.querySelector('#f-kind') as HTMLSelectElement | HTMLInputElement | null;
  const catSel = body.querySelector('#f-cat') as HTMLSelectElement | null;
  if (!kindSel || !catSel) return;
  const controls = body.querySelector('#f-cat-controls') as HTMLElement;
  const editor = body.querySelector('#f-cat-editor') as HTMLElement;
  const nameInput = body.querySelector('#f-cat-name') as HTMLInputElement;
  const addBtn = body.querySelector('#f-cat-add') as HTMLButtonElement;
  const saveBtn = body.querySelector('#f-cat-save') as HTMLButtonElement;
  const cancelBtn = body.querySelector('#f-cat-cancel') as HTMLButtonElement;
  const txSave = body.querySelector('#f-save') as HTMLButtonElement;
  const status = body.querySelector('#f-cat-status') as HTMLElement;
  let saved: Record<string, string[]> = {};
  const refill = (selected = catSel.value) => {
    catSel.innerHTML = catOptions(kindSel.value, saved[kindSel.value], selected);
  };
  const showEditor = (open: boolean) => {
    editor.hidden = !open;
    addBtn.hidden = open;
    txSave.disabled = open;
    status.textContent = '';
    if (open) { nameInput.value = ''; nameInput.focus(); }
  };
  kindSel.addEventListener('change', () => {
    showEditor(false);
    catSel.disabled = ['purchase', 'external_transfer'].includes(kindSel.value) || Boolean(cashTransferKind(kindSel.value));
    controls.hidden = kindSel.value === 'transfer' || catSel.disabled;
    refill('');
  });
  addBtn.onclick = () => showEditor(true);
  cancelBtn.onclick = () => { showEditor(false); addBtn.focus(); };
  saveBtn.onclick = async () => {
    if (saveBtn.disabled) return;
    const name = nameInput.value.trim();
    if (!name || name.length > 60) {
      status.textContent = 'Isi nama kategori antara 1–60 karakter.';
      nameInput.focus();
      return;
    }
    const kind = kindSel.value;
    saveBtn.disabled = cancelBtn.disabled = kindSel.disabled = true;
    try {
      const category = await api.post('/api/transactions/categories', { kind, name }) as { kind: string; name: string };
      (saved[category.kind] ??= []).push(category.name);
      refill(category.name);
      showEditor(false);
      catSel.focus();
    } catch (e) {
      status.textContent = (e as Error).message;
    } finally {
      saveBtn.disabled = cancelBtn.disabled = kindSel.disabled = false;
    }
  };
  nameInput.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveBtn.click(); }
  };
  void api.get('/api/transactions/categories').then((data) => {
    for (const [kind, names] of Object.entries(data as Record<string, string[]>)) {
      saved[kind] = [...names, ...(saved[kind] ?? [])];
    }
    refill();
  }).catch(() => {
    status.textContent = 'Kategori tersimpan belum dapat dimuat. Buka ulang formulir untuk mencoba lagi.';
  });
}

export function wireTxNotes(body: HTMLElement): void {
  const kind = body.querySelector<HTMLInputElement | HTMLSelectElement>('#f-kind')!;
  const field = body.querySelector<HTMLElement>('#f-note-field')!;
  const input = field.querySelector<HTMLInputElement>('#f-note')!;
  const suggestions = field.querySelector<HTMLElement>('#f-note-suggestions')!;
  const scroll = field.closest<HTMLElement>('.modal-scroll');
  const recent = new Map<string, Promise<string[]>>();
  let dismissed = false;

  async function refresh(): Promise<void> {
    const type = kind.value;
    suggestions.hidden = true;
    if (dismissed || (type !== 'expense' && type !== 'income' && type !== 'external_transfer')) return;
    let load = recent.get(type);
    if (!load) {
      load = api.get(`/api/transactions/notes?kind=${type}`) as Promise<string[]>;
      recent.set(type, load);
    }
    let notes: string[];
    try {
      notes = await load;
    } catch {
      recent.delete(type);
      return;
    }
    if (dismissed || kind.value !== type || !field.isConnected || !field.contains(document.activeElement)) return;
    const query = input.value.trim().toLocaleLowerCase();
    const matches = notes.filter((note) => {
      const text = note.toLocaleLowerCase();
      return text !== query && text.includes(query);
    }).slice(0, 6);
    suggestions.replaceChildren(...matches.map((note) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn-ghost';
      button.textContent = note;
      button.onclick = () => {
        dismissed = true;
        input.value = note;
        suggestions.hidden = true;
        input.focus({ preventScroll: true });
      };
      return button;
    }));
    suggestions.hidden = matches.length === 0;
    if (matches.length && scroll && document.activeElement === input) {
      const area = scroll.getBoundingClientRect();
      const first = suggestions.firstElementChild!.getBoundingClientRect();
      const offset = first.bottom - area.bottom + 6;
      if (offset > 0 && input.getBoundingClientRect().top - offset >= area.top) scroll.scrollTop += offset;
    }
  }
  input.addEventListener('focus', () => void refresh());
  input.addEventListener('input', () => {
    dismissed = false;
    void refresh();
  });
  const syncLabel = () => {
    const external = kind.value === 'external_transfer';
    field.querySelector('label')!.textContent = external ? 'Nama penerima' : 'Catatan';
    input.placeholder = external ? 'Nama orang yang menerima transfer' : 'cth. Kopi';
    input.required = external;
    suggestions.setAttribute('aria-label', external ? 'Saran penerima' : 'Saran catatan');
    suggestions.hidden = true;
  };
  syncLabel();
  kind.addEventListener('change', syncLabel);
  suggestions.addEventListener('pointerdown', (event) => event.preventDefault());
  field.addEventListener('focusout', (event) => {
    if (event.relatedTarget instanceof Node && field.contains(event.relatedTarget)) return;
    suggestions.hidden = true;
    dismissed = false;
  });
}

const KIND_LABEL: Record<string, string> = {
  expense: 'Pengeluaran',
  income: 'Pemasukan (Top Up)',
  transfer: 'Transfer',
  ...Object.fromEntries(cashTransferKinds.map(key => [key, cashTransfers[key].category])),
  external_transfer: externalTransferCategory,
  purchase: 'Investasi',
  investment_withdrawal: 'Pencairan Investasi',
};

export function occurredAtField(value?: string | null): string {
  return `<label for="f-date">Tanggal &amp; waktu (WITA)</label><input id="f-date" type="datetime-local" value="${value ? toWitaInput(value) : ''}" aria-describedby="f-date-hint" />
    <div class="muted" id="f-date-hint" style="margin-top:-6px">Kosongkan untuk memakai tanggal dan waktu saat disimpan.</div>`;
}

/** Baca input tanggal-waktu dari body form. Kosong = waktu sekarang. */
export function readOccurredAt(body: HTMLElement): string {
  const el = body.querySelector('#f-date') as HTMLInputElement | null;
  const v = el?.value ?? '';
  return v ? fromWitaInput(v) : new Date().toISOString();
}

export interface TxFormInit {
  amount_idr?: number | null;
  fee_idr?: number;
  destination_bank?: string | null;
  transfer_method?: string | null;
  account_id?: number | null;
  to_account_id?: number | null;
  category?: string | null;
  note?: string | null;
  occurred_at?: string | null;
  /** Mode ubah: jenis tidak bisa diganti (sama dengan sisi server). */
  lockKind?: boolean;
  /** Mode ubah: akun asal (dan tujuan saat transfer) tidak bisa diganti. */
  lockAccounts?: boolean;
}

function destinationBankPicker(value: string, visible: boolean): string {
  const selected = normalizeDestinationBank(value);
  const banks = [...new Set([...commonDestinationBanks, ...(selected ? [selected] : [])])];
  return `<div id="f-destination-bank-wrap"${visible ? '' : ' hidden'}>
    <label for="f-destination-bank">Bank tujuan (opsional)</label>
    <select id="f-destination-bank"><option value="">Pilih bank</option>
      ${banks.map(bank => `<option value="${escAttr(bank)}"${bank === selected ? ' selected' : ''}>${escHtml(bank)}</option>`).join('')}
      <option value="__other__">+ Tambah bank lain</option>
    </select>
    <div id="f-destination-custom-bank-wrap" hidden>
      <label for="f-destination-custom-bank">Nama bank lain</label>
      <input id="f-destination-custom-bank" maxlength="80" placeholder="Ketik nama bank" />
    </div>
  </div>`;
}

export function txForm(accounts: TxAccountRef[], kind = 'expense', init?: TxFormInit): string {
  const accOpts = (selected?: number | null) => accounts.map((a) => `<option value="${a.id}" ${a.id === selected ? 'selected' : ''}>${escHtml(a.name)}</option>`).join('');
  const accName = (id: number | null | undefined): string => (id == null ? '' : accounts.find((a) => a.id === id)?.name ?? '');

  const cats = catOptions(kind, [], init?.category ?? '');
  const cashKind = cashTransferKind(kind);
  const fixedCategory = Boolean(cashKind) || kind === 'external_transfer' || kind === 'purchase' || kind === 'investment_withdrawal';

  const fields: string[] = [];
  if (init?.lockKind) {
    fields.push(
      `<label for="f-kind">Jenis</label><div class="muted" style="margin-top:-6px">${KIND_LABEL[kind] ?? kind} — tidak bisa diubah</div><input type="hidden" id="f-kind" value="${kind}" />`,
    );
  } else {
    fields.push(
      `<label for="f-kind">Jenis</label>
      <select id="f-kind">
        <option value="expense" ${kind === 'expense' ? 'selected' : ''}>Pengeluaran</option>
        <option value="income" ${kind === 'income' ? 'selected' : ''}>Pemasukan (Top Up)</option>
        <option value="transfer" ${kind === 'transfer' ? 'selected' : ''}>Transfer</option>
        <option value="purchase" ${kind === 'purchase' ? 'selected' : ''}>Investasi</option>
        <option value="external_transfer" ${kind === 'external_transfer' ? 'selected' : ''}>${externalTransferCategory}</option>
        ${cashTransferKinds.map(key => `<option value="${key}" ${kind === key ? 'selected' : ''}>${cashTransfers[key].category}</option>`).join('')}
      </select>`,
    );
  }

  if (!init?.lockKind) fields.push(`<div id="purchase-fields" hidden>
    <label for="p-type">Jenis investasi</label><select id="p-type"><option value="reksadana">Reksadana</option><option value="crypto">Crypto</option></select>
    <label for="p-symbol">Nama aset</label><select id="p-symbol"></select>
    <input id="p-custom" aria-label="Simbol aset lain" placeholder="Simbol aset lain" maxlength="20" hidden />
    <label for="p-qty">Jumlah unit yang dibeli</label><input id="p-qty" data-number="decimal" inputmode="decimal" />
  </div>`);
  fields.push(
    `<label for="f-amount">Nominal (Rp)</label><input id="f-amount" data-number inputmode="numeric" value="${init?.amount_idr ?? ''}" required />`,
  );

  if (init?.lockAccounts) {
    fields.push(
      `<label for="f-acc">Dari akun</label><div class="muted" style="margin-top:-6px">${escHtml(accName(init.account_id)) || '—'} — tidak bisa diubah</div><input type="hidden" id="f-acc" value="${escAttr(init.account_id ?? '')}" />`,
    );
    if (kind === 'transfer' || cashKind) {
      fields.push(
        `<div class="muted" style="margin-top:2px">Ke akun: ${escHtml(accName(init.to_account_id)) || '—'} — tidak bisa diubah</div><input type="hidden" id="f-to" value="${escAttr(init.to_account_id ?? '')}" />`,
      );
    }
    fields.push(`<div id="f-to-wrap" style="display:none"></div>`);
  } else {
    fields.push(
      `<label for="f-acc">Dari akun</label><select id="f-acc">${accOpts(init?.account_id)}</select>`,
      `<div id="f-to-wrap" style="display:none"><label for="f-to">Ke akun</label><select id="f-to">${accOpts(init?.to_account_id)}</select></div>`,
    );
  }

  const methods = ['BI-FAST', 'Transfer Online', 'Sesama Bank', 'SKN', 'RTGS', 'ATM'];
  const previousMethod = init?.transfer_method ?? '';
  const method = methods.find(item => item.toLowerCase() === previousMethod.toLowerCase()) ?? previousMethod;
  if (method && !methods.includes(method)) methods.push(method);

  fields.push(`<div id="f-fee-wrap"${supportsAdminFee(kind) ? '' : ' hidden'}>
    ${destinationBankPicker(init?.destination_bank ?? '', kind === 'external_transfer')}
    <label for="f-transfer-method">Metode transfer (opsional)</label>
    <select id="f-transfer-method"><option value="">Pilih metode</option>
      ${methods.map(value => `<option value="${escAttr(value)}"${method === value ? ' selected' : ''}>${escHtml(value)}</option>`).join('')}
    </select>
    <label for="f-fee">Biaya admin (Rp, opsional)</label>
    <input id="f-fee" data-number inputmode="numeric" value="${init?.fee_idr || ''}" placeholder="0" aria-describedby="f-fee-hint" />
    <small id="f-fee-hint" class="muted">Saran mengikuti riwayat atau tarif default antarbank. Sesuaikan jika tarif berbeda.</small>
    <small id="f-fee-status" class="muted" role="status"></small>
  </div>`);

  fields.push(
    `<div id="f-withdrawal-hint" class="muted" hidden style="margin-top:8px"></div>`,
    `<label for="f-cat">Kategori</label><select id="f-cat"${fixedCategory ? ' disabled' : ''}>${cats}</select>`,
    `<div id="f-cat-controls"${kind === 'transfer' || fixedCategory ? ' hidden' : ''}>
      <button type="button" class="btn-ghost" id="f-cat-add" style="margin-top:8px">+ Kategori baru</button>
      <div id="f-cat-editor" hidden>
        <label for="f-cat-name">Nama kategori baru</label>
        <input id="f-cat-name" maxlength="60" placeholder="Misalnya: Servis Motor atau Freelance" />
        <div class="row" style="margin-top:8px;flex-wrap:wrap">
          <button type="button" class="btn-ghost" id="f-cat-save">Tambah kategori</button>
          <button type="button" class="btn-ghost" id="f-cat-cancel">Batal</button>
        </div>
      </div>
    </div><div class="muted" id="f-cat-status" role="status"></div>`,
    occurredAtField(init?.occurred_at),
    `<div id="f-note-field">
      <label for="f-note">Catatan</label><input id="f-note" value="${escAttr(init?.note ?? '')}" placeholder="cth. Kopi" maxlength="500" />
      <div id="f-note-suggestions" class="tx-note-suggestions" role="group" aria-label="Saran catatan" hidden></div>
    </div>`,
    `<button class="btn-primary" id="f-save">Simpan</button>`,
  );

  return fields.join('\n');
}
