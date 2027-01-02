import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import { lpRecord } from '../../shared/lpCenter.js';

export const scannerAccount = 'fintrack-owner';
const prefix = '/internal/technical-scanner/v1';
export function scannerClient(env = process.env, request = fetch) {
  let token = env.SCANNER_API_TOKEN?.trim();
  if (!token && env.SCANNER_API_ENV_FILE) {
    try { token = parse(readFileSync(env.SCANNER_API_ENV_FILE)).SCANNER_API_TOKEN?.trim(); } catch { /* Report as unconfigured. */ }
  }
  let url: URL;
  try { url = new URL(env.SCANNER_API_URL ?? 'http://127.0.0.1:9012' + prefix); } catch { return null; }
  if (!token || /\s/.test(token) || url.pathname.replace(/\/$/, '') !== prefix || url.search || url.hash ||
      url.username || url.password || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))) return null;
  const base = url.origin + prefix;
  return async (path: string, query = new URLSearchParams(), account?: typeof scannerAccount, body?: unknown) => {
    const chart = /^\/lp-center\/dlmm\/pools\/[^/]+\/chart$/.test(path);
    const response = await request(base + path + '?' + query, {
      method: body === undefined ? 'GET' : 'PUT',
      headers: { Authorization: `Bearer ${token}`, ...(account ? { 'X-FinTrack-User': account } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(chart ? 7000 : 3000),
    });
    if (!response.ok) throw Object.assign(new Error('ScreeningLP unavailable'), { status: response.status });
    const frame = lpRecord(await response.json());
    if (frame.apiVersion !== 'v1' || !Number.isSafeInteger(frame.asOf)) throw new Error('Invalid ScreeningLP frame');
    return frame;
  };
}
