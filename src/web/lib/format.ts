import { WITA_ZONE, parseTimestamp, toWitaInput } from '../../shared/time.js';
import type { ValuationCoverage } from '../../shared/valuation.js';

export function valuationNotice(coverage?: ValuationCoverage): string {
  if (!coverage || coverage.complete) return '';
  const labels = { manual: 'aset manual', wallet: 'wallet', defi: 'DeFi', lp: 'LP' };
  const reasons = [];
  if (coverage.pending_wallets) reasons.push(`${coverage.pending_wallets} wallet menunggu sinkron pertama`);
  if (coverage.missing_prices.length) reasons.push(`Harga atau nilai belum tersedia untuk ${coverage.missing_prices.map(kind => labels[kind]).join(', ')}`);
  if (coverage.missing_fx) reasons.push('Kurs USD/IDR belum tersedia');
  return reasons.length ? `Valuasi sebagian · ${reasons.join(' · ')}` : 'Valuasi sebagian';
}

export function formatIdr(n: number): string {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0,
  }).format(n);
}

/** Compact form: Rp 132,4jt / Rp 1,2M / Rp 850rb. */
export function formatCompactIdr(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}Rp ${(abs / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })}M`;
  if (abs >= 1_000_000) return `${sign}Rp ${(abs / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })}jt`;
  if (abs >= 1_000) return `${sign}Rp ${(abs / 1_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })}rb`;
  return formatIdr(n);
}

/** Subtotal of priced assets only; zero during incomplete coverage is ambiguous. */
export function formatKnownValuation(n: number, partial: boolean, formatter = formatIdr): string {
  if (!Number.isFinite(n) || (partial && n === 0)) return '—';
  return partial ? `≈ ${formatter(n)}` : formatter(n);
}

export function formatPct(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : ''}${n.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
}

/** USD with $ prefix; tiny prices (<$1) get 4 decimals. */
export function formatUsd(n: number | null): string {
  if (n === null || !Number.isFinite(n)) return '—';
  const digits = Math.abs(n) < 1 ? 4 : 2;
  if (n !== 0 && Math.abs(n) < 0.01) {
    return '$' + n.toLocaleString('id-ID', { maximumSignificantDigits: 8 });
  }
  return (
    '$' +
    n.toLocaleString('id-ID', { minimumFractionDigits: digits, maximumFractionDigits: digits })
  );
}

export function timeAgo(iso: string | null): string {
  if (!iso) return 'belum pernah';
  const t = new Date(iso.endsWith('Z') ? iso : iso + 'Z').getTime();
  const ms = Date.now() - t;
  if (ms < 60_000) return 'baru saja';
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} mnt lalu`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} jam lalu`;
  return `${Math.floor(ms / 86_400_000)} hari lalu`;
}

export function todayLong(): string {
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: WITA_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
}

export function fmtDate(iso: string): string {
  const d = parseTimestamp(iso);
  if (!Number.isFinite(d.getTime())) return 'Tanggal perlu dikoreksi';
  return new Intl.DateTimeFormat('id-ID', { timeZone: WITA_ZONE, day: 'numeric', month: 'short', year: 'numeric' }).format(d);
}

export function fmtTransactionDate(iso: string): string {
  const time = toWitaInput(iso).slice(11, 16);
  return iso.length <= 10 || !time ? fmtDate(iso) : `${fmtDate(iso)} • ${time} WITA`;
}
