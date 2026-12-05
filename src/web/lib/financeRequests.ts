import { api, ApiError } from './api.js';

interface PendingSave {
  key: string;
  path: string;
  payload: string;
  label: string;
}

const storageKey = 'fintrack-pending-finance';
let pending: PendingSave[] | undefined;

export function pendingFinanceSaves(): PendingSave[] {
  if (pending) return pending;
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(data)) return pending = data;
  } catch { /* The request can still be retried while the page is open. */ }
  return pending = [];
}

function remember(entries: PendingSave[]): void {
  pending = entries;
  try { sessionStorage.setItem(storageKey, JSON.stringify(entries)); } catch { /* Keep in-memory copy. */ }
}

export async function retryFinanceSave(entry: PendingSave): Promise<unknown> {
  try {
    const result = await api.post(entry.path, JSON.parse(entry.payload), { 'Idempotency-Key': entry.key });
    remember(pendingFinanceSaves().filter((request) => request.key !== entry.key));
    return result;
  } catch (error) {
    if (error instanceof ApiError && error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)) {
      remember(pendingFinanceSaves().filter((request) => request.key !== entry.key));
      throw error;
    }
    if (error instanceof ApiError && error.status === 401) throw error;
    throw new Error('Status simpan belum terkonfirmasi. Coba lagi dari formulir ini atau menu Kelola.');
  }
}

export function postFinance(path: string, body: unknown, label: string): Promise<unknown> {
  const payload = JSON.stringify(body);
  const entries = pendingFinanceSaves();
  const existing = entries.find((entry) => entry.path === path && entry.payload === payload);
  if (existing) return retryFinanceSave(existing);
  if (entries.some((entry) => entry.path === path)) {
    throw new Error('Ada simpan yang belum terkonfirmasi. Selesaikan dulu dari menu Kelola.');
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const key = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const entry = { key, path, payload, label };
  remember([...entries, entry]);
  return retryFinanceSave(entry);
}
