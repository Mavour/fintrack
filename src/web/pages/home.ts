import { api } from '../lib/api.js';
import { isScrollActive } from '../lib/scrollActivity.js';
import { formatIdr, formatCompactIdr, formatPct, fmtDate, valuationNotice, formatKnownValuation } from '../lib/format.js';
import { witaMonth } from '../../shared/time.js';
import { escAttr, escHtml } from '../lib/escape.js';
import { loadWealthTrend } from '../lib/trend.js';
import { donut, PALETTE, ALLOC_COLORS } from '../components/donut.js';
import { isDesktop, isPrivat } from '../lib/state.js';
import { coinAvatar } from '../lib/coinIcons.js';
import { openAddAccountModal } from './accounts.js';
import type { PortfolioFrame } from './portfolio.js';
import type { ValuationCoverage } from '../../shared/valuation.js';

const homeEffects = new WeakMap<HTMLElement, { stopDonut?: () => void; stopTrend?: () => void }>();

export function unmountHomeVisuals(el: HTMLElement): void {
  const effects = homeEffects.get(el);
  effects?.stopDonut?.();
  effects?.stopTrend?.();
  homeEffects.delete(el);
}

function observeExpenseDonut(el: HTMLElement): (() => void) | undefined {
  const chart = el.querySelector<SVGSVGElement>('.expense-chart svg');
  if (!chart || isPrivat() || typeof IntersectionObserver !== 'function') return;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (reduced.matches) return;

  let active = true;
  const animations: ReturnType<(typeof import('animejs/waapi'))['waapi']['animate']>[] = [];
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.intersectionRatio >= 0.4)) return;
    observer.disconnect();
    void import('animejs/waapi').then(({ waapi }) => {
      if (!active || !chart.isConnected || isPrivat() || reduced.matches) return;
      chart.querySelectorAll<SVGCircleElement>('circle[stroke-dasharray]').forEach(segment => {
        const circumference = 2 * Math.PI * segment.r.baseVal.value;
        const dash = getComputedStyle(segment).strokeDasharray;
        animations.push(waapi.animate(segment, {
          strokeDasharray: [`0px, ${circumference}px`, dash],
          duration: 560,
          ease: 'out(3)',
        }));
      });
    }).catch(() => {});
  }, { threshold: 0.4 });
  observer.observe(chart);

  return () => {
    active = false;
    observer.disconnect();
    animations.forEach(animation => animation.cancel());
  };
}

const show = (n: number | null) => (isPrivat() ? '••••••' : n === null ? '—' : formatIdr(n));
const showKnown = (n: number, partial: boolean) => isPrivat() ? '••••••' : formatKnownValuation(n, partial);
const showCompact = (n: number, partial = false) => isPrivat() ? '•••' : formatKnownValuation(n, partial, formatCompactIdr);

function setText(node: Element | null, value: string): void {
  if (!node || node.textContent === value) return;
  if (node.childNodes.length === 1 && node.firstChild?.nodeType === 3) node.firstChild.nodeValue = value;
  else node.textContent = value;
}

export function applyLiveHome(el: HTMLElement, frame: PortfolioFrame): void {
  const card = el.querySelector<HTMLElement>('[data-live-cash]');
  if (!card) return;
  const cash = Number(card.dataset.liveCash);
  const wealth = cash + frame.total_value_idr;
  const partial = frame.valuation_coverage?.complete === false;
  setText(card.querySelector('.big-num'), showKnown(wealth, partial));
  setText(card.querySelector('#networth-label'), partial ? 'Kekayaan bersih (sebagian)' : 'Kekayaan bersih');
  const notice = card.querySelector<HTMLElement>('[data-valuation-coverage]');
  if (notice && frame.valuation_coverage) {
    const message = valuationNotice(frame.valuation_coverage);
    notice.hidden = !message;
    setText(notice, message);
  }
  const pill = card.querySelector('.pill');
  if (pill) { setText(pill, `P/L${partial ? ' terhitung' : ''} ${showKnown(frame.floating_pl_idr, partial)}`); pill.className = partial ? 'pill muted' : `pill ${frame.floating_pl_idr >= 0 ? 'up' : 'down'}`; }
  setText(el.querySelector('[data-allocation-caption]'), partial ? 'Nilai tersedia · porsi menunggu valuasi lengkap' : 'Porsi dari total kekayaan bersih');
  el.querySelector('[data-allocation-bar]')?.toggleAttribute('hidden', partial);
  el.querySelectorAll<HTMLElement>('[data-live-allocation]').forEach((tile) => {
    const label = tile.dataset.liveAllocation!;
    const value = label === 'Kas' ? cash : frame.by_type[label === 'Crypto' ? 'crypto' : label === 'Saham' ? 'saham' : 'reksadana'] ?? 0;
    const amount = tile.querySelector('.t-val'), percent = tile.querySelector('.t-pct');
    setText(amount, showCompact(value, partial && label !== 'Kas'));
    setText(percent, isPrivat() ? '•••' : partial ? '—' : `${((value / (wealth || 1)) * 100).toFixed(0)}%`);
  });
  const allocation: Record<string, number> = { Kas: cash, Crypto: frame.by_type.crypto ?? 0, Saham: frame.by_type.saham ?? 0, Reksadana: frame.by_type.reksadana ?? 0 };
  el.querySelectorAll<HTMLElement>('.alloc-bar > span[title]').forEach(segment => {
    segment.style.width = `${(((allocation[segment.title] ?? 0) / (wealth || 1)) * 100).toFixed(1)}%`;
  });
  el.querySelectorAll<HTMLElement>('[data-watch-symbol]').forEach((watch) => {
    const symbol = watch.dataset.watchSymbol;
    const a = frame.assets.find((a) => a.symbol === symbol);
    const w = frame.wallet_tokens.find((w) => w.symbol === symbol);
    const value = a?.current_value_idr ?? w?.value_idr;
    const price = watch.querySelector('.w-price');
    if (a || w) setText(price, value != null ? show(value) : 'Belum ada harga');
    const pl = a?.pl_percent ?? w?.pl_percent;
    const plNode = watch.querySelector('.muted > span');
    if (plNode && (a || w)) {
      setText(plNode, pl == null ? 'P/L belum tersedia' : `${isPrivat() ? '•••' : formatPct(pl)} P/L`);
      plNode.className = pl == null ? '' : pl >= 0 ? 'pos' : 'neg';
    }
  });
}

export async function renderHome(el: HTMLElement, background = false): Promise<void> {
  const routeHash = location.hash;
  if (!el.innerHTML.trim()) el.innerHTML = `<div class="card"><div class="skeleton"></div><div class="skeleton"></div></div>`.repeat(3);
  const month = witaMonth();
  const [dash, accounts, txs, pf, trend] = await Promise.all([
    api.get(`/api/dashboard?month=${month}`) as Promise<{
      total_wealth_idr: number; total_pl_idr: number;
      valuation_coverage?: ValuationCoverage;
      allocation: Array<{ label: string; value_idr: number }>;
      expense_by_category: Array<{ category: string; total_idr: number }>;
    }>,
    api.get('/api/accounts') as Promise<Array<{ id: number; name: string; type: string; balance_idr: number }>>,
    (background ? Promise.resolve([]) : api.get('/api/transactions?limit=5')) as Promise<
      Array<{ category: string; note: string; amount_idr: number; occurred_at: string; kind: string }>
    >,
    api.get('/api/portfolio').catch(() => null) as Promise<PortfolioFrame | null>,
    background ? null : loadWealthTrend(),
  ]);

  if (location.hash !== routeHash) return;
  if (background) {
    if (isScrollActive() || document.querySelector('.modal-back')) return;
    const allocation = Object.fromEntries(dash.allocation.map(({ label, value_idr }) => [label.toLowerCase(), value_idr]));
    const cash = allocation.kas ?? 0;
    const card = el.querySelector<HTMLElement>('[data-live-cash]');
    if (card) card.dataset.liveCash = String(cash);
    applyLiveHome(el, {
      assets: pf?.assets ?? [],
      wallet_tokens: pf?.wallet_tokens ?? [],
      total_value_idr: dash.total_wealth_idr - cash,
      floating_pl_idr: dash.total_pl_idr,
      by_type: allocation,
      valuation_coverage: dash.valuation_coverage ?? pf?.valuation_coverage,
    });
    el.querySelectorAll<HTMLElement>('[data-acc]').forEach(node => {
      const account = accounts.find(a => String(a.id) === node.dataset.acc);
      if (account) setText(node.querySelector('.a-bal'), show(account.balance_idr));
    });
    return;
  }

  const alloc = dash.allocation;
  const total = alloc.reduce((s, a) => s + a.value_idr, 0) || 1;
  const sorted = ['Kas', 'Crypto', 'Saham', 'Reksadana'].map((label) => ({
    label, value_idr: alloc.find((a) => a.label === label)?.value_idr ?? 0,
  }));

  const accCards = [...accounts]
    .sort((a, b) => b.balance_idr - a.balance_idr)
    .slice(0, 4)
    .map(
      (a) => `<button class="acc-card" data-acc="${a.id}"><div class="a-name">${escHtml(a.name)}</div><div class="a-type">${escHtml(a.type.replace('_', ' '))}</div><div class="a-bal">${show(a.balance_idr)}</div></button>`,
    )
    .join('');
  const pl = dash.total_pl_idr;
  const coverageNotice = valuationNotice(dash.valuation_coverage);
  const partial = Boolean(coverageNotice);

  const intro = `<div class="dashboard-intro"><div><h1>Ringkasan keuangan</h1></div><a class="overview-link" href="#/portofolio">Lihat portofolio <span aria-hidden="true">↗</span></a></div>`;
  const balanceCard = `
    <section class="card wealth-card home-worth" aria-labelledby="networth-label" data-live-cash="${alloc.find((a) => a.label === 'Kas')?.value_idr ?? 0}">
      <div class="networth-label" id="networth-label">${partial ? 'Kekayaan bersih (sebagian)' : 'Kekayaan bersih'}</div>
      <div class="big-num">${showKnown(dash.total_wealth_idr, partial)}</div>
      <div class="wealth-caption"><span class="pill ${partial ? 'muted' : pl >= 0 ? 'up' : 'down'}">P/L${partial ? ' terhitung' : ''} ${showKnown(pl, partial)}</span><span>Berdasarkan modal tercatat</span></div>
      <div class="muted" data-valuation-coverage role="status"${coverageNotice ? '' : ' hidden'}>${escHtml(coverageNotice)}</div>
    </section>`;
  const allocationCard = `<section class="card allocation-card" aria-labelledby="allocation-title">
    <h2 class="section-heading" id="allocation-title">Alokasi aset</h2>
    <p class="muted" data-allocation-caption>${partial ? 'Nilai tersedia · porsi menunggu valuasi lengkap' : 'Porsi dari total kekayaan bersih'}</p>
    <div class="alloc-bar" data-allocation-bar aria-hidden="true"${partial ? ' hidden' : ''}>${isPrivat() ? '' : sorted.map(({ label, value_idr }, i) =>
      `<span style="width:${((value_idr / total) * 100).toFixed(1)}%;background:${ALLOC_COLORS[i]}" title="${label}"></span>`).join('')}</div>
    <div class="allocation-ledger">${sorted.map(({ label, value_idr }, i) =>
      `<div class="tile" data-live-allocation="${label}">
        <span class="allocation-key" style="--allocation-color:${ALLOC_COLORS[i]}" aria-hidden="true"></span>
        <span class="t-label">${label === 'Kas' ? 'Kas &amp; akun' : label}</span>
        <strong class="t-val">${showCompact(value_idr, partial && label !== 'Kas')}</strong>
        <span class="t-pct">${isPrivat() ? '•••' : partial ? '—' : `${((value_idr / total) * 100).toFixed(0)}%`}</span>
      </div>`).join('')}</div>
  </section>`;

  const sumberDana = `
    <div class="card home-accounts">
      <div class="between"><h2 class="section-heading">Akun &amp; saldo</h2><a class="text-link" href="#/akun">Kelola ↗</a></div>
      <div class="acc-grid">${accCards || '<div class="empty">Belum ada akun</div>'}${isDesktop() ? '' : '<button class="acc-card acc-add" data-add-acc>+ Tambah akun</button>'}</div>
    </div>`;

  const watchAssets = [
    ...(pf?.assets ?? []).map((a) => ({ symbol: a.symbol, type: a.type, value: a.current_value_idr, pl: a.pl_percent, mint: null as string | null, icon: null as string | null })),
    ...(pf?.wallet_tokens ?? []).map((a) => ({ symbol: a.symbol, type: 'wallet', value: a.value_idr, pl: a.pl_percent, mint: a.mint, icon: a.icon })),
  ].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)).slice(0, 4);
  const watchHtml = watchAssets.length === 0
    ? '<div class="empty">Aset Anda akan tampil di sini setelah ditambahkan.</div>'
    : watchAssets.map((a) => `<a class="watch-card" data-watch-symbol="${escAttr(a.symbol)}" href="#/portofolio"><div class="row">${coinAvatar(a.symbol, { mint: a.mint, icon: a.icon })}<div><div class="w-sym">${escHtml(a.symbol)}</div><div class="muted">${a.type === 'wallet' ? 'Dari wallet' : escHtml(a.type)}</div></div></div>
        <div class="w-price">${a.value != null ? show(a.value) : 'Belum ada harga'}</div>
        <div class="muted"><span class="${a.pl == null ? '' : a.pl >= 0 ? 'pos' : 'neg'}">${a.pl == null ? 'P/L belum tersedia' : `${isPrivat() ? '•••' : formatPct(a.pl)} P/L`}</span></div></a>`).join('');

  const trendCard = '<section class="card home-trend-card" data-home-trend aria-label="Tren kekayaan bersih"><h2 class="section-heading">Tren kekayaan bersih</h2><p class="muted" role="status">Memuat riwayat harian…</p></section>';
  const expenses = dash.expense_by_category.length ? `<section class="card home-expenses"><h2 class="section-heading">Pengeluaran bulan ini</h2>
    <div class="expense-chart">${donut(dash.expense_by_category.map((c, i) => ({ label: c.category, value: c.total_idr, color: PALETTE[i % PALETTE.length] })))}</div></section>` : '';

  unmountHomeVisuals(el);
  el.innerHTML = `${intro}<div class="home-grid">
    ${balanceCard}${allocationCard}${trendCard}${sumberDana}
    <section class="card home-assets"><div class="between"><h2 class="section-heading">Aset terbesar</h2><a class="text-link" href="#/portofolio">Lihat semua ↗</a></div><div class="watch-list">${watchHtml}</div></section>
    <section class="card home-recent"><div class="between"><h2 class="section-heading">Transaksi terkini</h2><a class="text-link" href="#/transaksi">Lihat semua ↗</a></div>${recentTx(txs)}</section>
    ${expenses}
  </div>`;
  const effects = { stopDonut: observeExpenseDonut(el), stopTrend: undefined as (() => void) | undefined };
  homeEffects.set(el, effects);

  el.querySelectorAll('[data-add-acc]').forEach(
    (b) => ((b as HTMLElement).onclick = () => openAddAccountModal(() => renderHome(el))),
  );
  el.querySelectorAll('[data-acc]').forEach(
    (b) => ((b as HTMLElement).onclick = () => (location.hash = '#/akun')),
  );
  const host = el.querySelector<HTMLElement>('[data-home-trend]');
  if (!host) return;
  try {
    const { mountWealthChart } = await import('../components/wealthChart.js');
    if (location.hash === routeHash && el.contains(host)) {
      effects.stopTrend = mountWealthChart(host, trend);
    }
  } catch {
    const status = host.querySelector('[role="status"]');
    if (status) status.textContent = 'Grafik gagal dimuat';
  }
}

function recentTx(
  txs: Array<{ category: string; note: string; amount_idr: number; occurred_at: string; kind: string; investment_symbol?: string | null }>,
): string {
  if (txs.length === 0) return '<div class="empty">Belum ada transaksi</div>';
  return `<table class="data" style="min-width:0"><tbody>${txs
    .map(
      (t) => `<tr><td style="padding-top:13px;padding-bottom:13px"><strong>${escHtml(t.category)}</strong><div class="muted">${escHtml([t.investment_symbol, t.note, fmtDate(t.occurred_at)].filter(Boolean).join(' • '))}</div></td>
    <td style="text-align:right" class="${t.kind === 'expense' && !t.investment_symbol ? 'neg' : t.kind === 'income' ? 'pos' : ''}"><strong>${t.kind === 'expense' && !t.investment_symbol ? '−' : t.kind === 'income' ? '+' : ''}${formatIdr(t.amount_idr)}</strong></td></tr>`,
    )
    .join('')}</tbody></table>`;
}
