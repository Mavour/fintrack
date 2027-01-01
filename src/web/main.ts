import { animate } from 'motion/mini';
import { api, ApiError, isApiReadPaused, isTemporaryApiError, rememberApiSnapshot } from './lib/api.js';
import { fmtDate, todayLong, timeAgo } from './lib/format.js';
import { escHtml } from './lib/escape.js';
import { priceStatus, type CachedPrice } from './lib/prices.js';
import { connectSse } from './lib/sse.js';
import { isDesktop, isPrivat, togglePrivat, getTheme, toggleTheme, applyTheme, getAuthed, setAuthed } from './lib/state.js';
import { icons } from './components/icons.js';
import type { TxAccountRef } from './components/modal.js';
import { renderHome, applyLiveHome, unmountHomeVisuals } from './pages/home.js';
import { renderPortfolio, applyLivePortfolio, type PortfolioFrame } from './pages/portfolio.js';
import { invalidateTxCache, openNewTransaction, renderTransactions } from './pages/transactions.js';
import { renderAccounts } from './pages/accounts.js';
import { renderFinance } from './pages/finance.js';
import { renderLogin } from './pages/login.js';
import { installCoinIconHandlers } from './lib/coinIcons.js';
import { patchContent } from './lib/patchContent.js';
import { isScrollActive, trackScrollActivity } from './lib/scrollActivity.js';
import { fetchAppEntry, reloadAppUpdate } from './lib/appUpdate.js';

const sidebar = document.getElementById('sidebar')!;
const bottomnav = document.getElementById('bottomnav')!;
const topbar = document.getElementById('topbar')!;
const pagehead = document.getElementById('pagehead')!;
const app = document.getElementById('app')!;
const LP_CENTER = '#/portofolio/lp-center';
document.querySelector('.skip-link')?.addEventListener('click', (event) => {
  event.preventDefault();
  app.focus();
  app.scrollIntoView({ block: 'start' });
});
const delayNote = document.createElement('div');
delayNote.className = 'data-delay-note muted';
delayNote.setAttribute('role', 'status');
delayNote.hidden = true;
delayNote.textContent = 'Pembaruan sebagian data tertunda. Data terakhir tetap ditampilkan dan akan diperbarui otomatis.';
app.before(delayNote);
document.addEventListener('api:stale', () => { delayNote.hidden = location.hash.startsWith('#/masuk'); });
document.addEventListener('api:recovered', () => { delayNote.hidden = true; });

const NAV = [
  { hash: '#/', label: 'Beranda', icon: icons.wallet },
  { hash: '#/portofolio', label: 'Portofolio', icon: icons.chart },
  { hash: '#/transaksi', label: 'Transaksi', icon: icons.receipt },
  { hash: '#/akun', label: 'Akun & Bank', icon: icons.bank },
  { hash: '#/kelola', label: 'Kelola', icon: icons.invest },
];

const TITLES: Record<string, string> = {
  '#/': 'Beranda',
  '#/portofolio': 'Portofolio',
  '#/transaksi': 'Transaksi',
  '#/akun': 'Akun & Bank',
  '#/kelola': 'Kelola',
  '#/kelola/kpr': 'KPR',
  '#/kelola/kpr/simulasi': 'Simulasi KPR',
  '#/masuk': 'Masuk',
};
const motionAllowed = () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let pageAnimation: ReturnType<typeof animate> | undefined;
let allocationAnimation: ReturnType<(typeof import('animejs/waapi'))['waapi']['animate']> | undefined;

function showRouteError(error: Error): void {
  app.innerHTML = `<section class="card card-error" data-slot="alert"><h2 class="section-heading" role="alert">Halaman gagal dimuat</h2>
    <p class="muted">${escHtml(error.message)}</p><button class="btn-ghost">Coba lagi</button></section>`;
  app.querySelector('button')!.onclick = () => void route();
}

let priceBadgeHtml = `<span class="badge"><span class="dot"></span>Memuat harga…</span>`;

interface TierInfo {
  intervalSec: number; activeIntervalSec: number; lastSuccessAt: string | null;
  lastError: string | null; throttled: boolean; note: string | null; idle: boolean;
}

function tierAgeOk(t: TierInfo | undefined): boolean {
  if (!t?.lastSuccessAt) return false;
  const ts = new Date(t.lastSuccessAt.endsWith('Z') ? t.lastSuccessAt : t.lastSuccessAt + 'Z').getTime();
  return Date.now() - ts < 2 * t.activeIntervalSec * 1000;
}

function tierRow(label: string, t: TierInfo | undefined): string {
  if (!t) return `<div class="muted">${label}: —</div>`;
  const when = t.lastSuccessAt ? timeAgo(t.lastSuccessAt) : 'belum pernah';
  return `<div class="muted">${label}: ${when} • tiap ${t.activeIntervalSec} dtk${t.throttled ? ' • melambat' : ''}${t.idle ? ' • hemat' : ''}</div>`;
}

/** Badge "Sinkron Live" bila SEMUA tingkat fresh dalam 2× interval aktifnya. */
async function refreshPriceBadge(): Promise<void> {
  try {
    const [prices, wstatus] = await Promise.all([
      api.get('/api/prices') as Promise<CachedPrice[]>,
      api.get('/api/wallets/status').catch(() => null) as Promise<{
        health?: { mode?: string }; tiers?: Record<string, TierInfo>; pending_wallets?: number;
      } | null>,
    ]);
    const st = priceStatus(prices);
    const tiers = wstatus?.tiers;
    const walletMode = wstatus?.health?.mode;
    const waiting = wstatus?.pending_wallets ? '<span class="badge"><span class="dot"></span>Wallet belum sinkron</span>' : '';
    let inner: string;
    if (tiers) {
      const all = ['price', 'lp', 'solana', 'evm'].every((k) => tierAgeOk(tiers[k]));
      const latest = ['price', 'lp', 'solana', 'evm']
        .map((k) => tiers[k]?.lastSuccessAt ?? null)
        .filter((x): x is string => !!x)
        .sort()
        .pop() ?? null;
      inner = waiting || (all
        ? `<span class="badge live"><span class="dot pulse"></span>Sinkron Live</span>`
        : latest
          ? `<span class="badge"><span class="dot"></span>Tertunda • ${timeAgo(latest)}</span>`
          : `<span class="badge"><span class="dot"></span>Harga manual<span class="b-detail"> • ${st.detail}</span></span>`);
      const pop = `<div class="badge-pop-body"><strong>Status sinkron</strong>${tierRow('Harga', tiers.price)}${tierRow('LP Meteora', tiers.lp)}${tierRow('Solana', tiers.solana)}${tierRow('EVM', tiers.evm)}</div>`;
      priceBadgeHtml = `<details class="badge-pop"><summary>${inner}</summary>${pop}</details>`;
    } else if (waiting) {
      priceBadgeHtml = waiting;
    } else if (walletMode === 'live') {
      priceBadgeHtml = `<span class="badge live"><span class="dot pulse"></span>Sinkron Live<span class="b-detail"> • wallet</span></span>`;
    } else if (walletMode === 'stale') {
      priceBadgeHtml = `<span class="badge"><span class="dot"></span>Tertunda<span class="b-detail"> • ${st.detail}</span></span>`;
    } else {
      priceBadgeHtml =
        st.mode === 'live'
          ? `<span class="badge live"><span class="dot pulse"></span>Sinkron Live<span class="b-detail"> • ${st.detail}</span></span>`
          : `<span class="badge"><span class="dot"></span>Harga manual<span class="b-detail"> • ${st.detail}</span></span>`;
    }
  } catch {
    priceBadgeHtml = `<span class="badge"><span class="dot"></span>Harga manual</span>`;
  }
  // Jangan bangkitkan chrome di halaman masuk fullscreen.
  paintPriceBadge();
}

function paintPriceBadge(): void {
  if (!isScrollActive()) topbar.querySelectorAll('[data-sync-badge]').forEach(node => patchContent(node, priceBadgeHtml));
}

/** Render sidebar XOR bottom nav — never both. Bottom nav node is emptied on desktop. */
function renderChrome(authenticated: boolean): void {
  const syncOpen = topbar.querySelector('details.badge-pop')?.hasAttribute('open');
  const h = location.hash.split('?')[0] || '#/';
  if (h === LP_CENTER) {
    for (const chrome of [sidebar, bottomnav, topbar]) {
      chrome.replaceChildren();
      chrome.style.display = 'none';
    }
    return;
  }
  const desktop = isDesktop();
  const active = (hash: string) => h === hash || (hash === '#/kelola' && h.startsWith('#/kelola/'));
  // Tombol Keluar hanya bila benar-benar punya sesi (bukan sekadar bukan di #/masuk).
  const canLogout = authenticated && h !== '#/masuk';
  if (desktop) {
    bottomnav.innerHTML = '';
    bottomnav.style.display = 'none';
    sidebar.style.display = 'flex';
    sidebar.innerHTML = `
      <div class="side-logo"><span class="logo-box"><img src="/icon.svg?v=2" alt="" width="42" height="42" /></span>
        <span><div class="brand-name">FinTrack</div><div class="brand-sub">Dompet Saya</div></span></div>
      <nav aria-label="Halaman">${NAV.map((l) => `<a href="${l.hash}" ${active(l.hash) ? 'aria-current="page" class="active"' : ''}>${l.icon}<span>${l.label}</span></a>`).join('')}</nav>
      ${canLogout ? '<div class="side-foot"><button class="btn-ghost btn-logout" id="btn-logout">Keluar</button></div>' : ''}`;
  } else {
    sidebar.innerHTML = '';
    sidebar.style.display = 'none';
    bottomnav.style.display = 'flex';
    bottomnav.innerHTML = NAV.map(
      (l) => `<a href="${l.hash}" ${active(l.hash) ? 'aria-current="page" class="active"' : ''}>${l.icon}<span>${l.label}</span></a>`,
    ).join('');
  }
  const title = TITLES[h] ?? 'Beranda';
  const dark = getTheme() === 'dark';
  topbar.innerHTML = desktop
    ? `
    <div><div class="tb-title">${title}</div><div class="tb-date">${todayLong()}</div></div>
    <div class="row">
      <div data-sync-badge>${priceBadgeHtml}</div>
      <button class="theme-switch" id="btn-theme" role="switch" aria-checked="${dark}" aria-label="Mode gelap/terang" title="Mode gelap/terang">
        <span class="ts-sun">${icons.sun}</span><span class="ts-knob"></span><span class="ts-moon">${icons.moon}</span>
      </button>
    </div>`
    : `
    <div class="brand"><span class="logo-box"><img src="/icon.svg?v=2" alt="" width="42" height="42" /></span>
      <span><div class="brand-name">FinTrack</div><div class="brand-sub">${title}</div></span></div>
    <div class="mobile-controls">
      <button class="theme-switch" id="btn-theme" role="switch" aria-checked="${dark}" aria-label="Mode gelap/terang" title="Mode gelap/terang">
        <span class="ts-sun">${icons.sun}</span><span class="ts-knob"></span><span class="ts-moon">${icons.moon}</span>
      </button>
      ${canLogout ? '<button class="btn-ghost btn-logout" id="btn-logout">Keluar</button>' : ''}
    </div>
    <div class="mobile-sync"><span>Status sinkron</span><div data-sync-badge>${priceBadgeHtml}</div></div>`;
  if (syncOpen) topbar.querySelector('details.badge-pop')?.setAttribute('open', '');
  document.getElementById('btn-theme')?.addEventListener('click', (e) => {
    const next = toggleTheme();
    (e.currentTarget as HTMLButtonElement).setAttribute('aria-checked', String(next === 'dark'));
  });
  const logoutBtn = document.getElementById('btn-logout');
  if (logoutBtn) logoutBtn.onclick = () => void logout();
}

/** Putus sesi lalu pindah ke halaman masuk. */
async function logout(): Promise<void> {
  try {
    await api.post('/api/auth/logout', {});
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) {
      alert('Belum berhasil keluar. Coba lagi.');
      return;
    }
  }
  setAuthed(false);
  if (location.hash.split('?')[0] === '#/masuk') void route();
  else location.hash = '#/masuk';
}

/** Page header: tanggal mobile + privat/catat. */
function renderPagehead(): void {
  const h = location.hash.split('?')[0] || '#/';
  if (h === '#/masuk') {
    pagehead.innerHTML = '';
    return;
  }
  if (h.startsWith('#/kelola/kpr') || h === '#/portofolio' || h === LP_CENTER) {
    pagehead.replaceChildren();
    pagehead.style.display = 'none';
    return;
  }
  if (h === '#/kelola') {
    pagehead.innerHTML = `<div class="kpr-toolbar"><h1>Kelola keuangan</h1><a class="kpr-entry" href="#/kelola/kpr">${icons.bank} KPR</a></div>`;
    return;
  }
  pagehead.innerHTML = `
    <div class="page-actions">
      <div>${h === '#/' ? `<div class="date">${isDesktop() ? todayLong() : fmtDate(new Date().toISOString())}</div>` : `<h1>${TITLES[h]}</h1>`}</div>
      <div class="header-actions">
        <button class="btn-ghost" id="btn-privat" aria-label="Mode Privat" aria-pressed="${isPrivat()}">${isPrivat() ? icons.eyeOff : icons.eye}<span>Privat</span></button>
        <button class="btn-primary" id="btn-record" aria-label="Catat transaksi">${icons.plus}<span>Catat</span></button>
      </div>
    </div>`;
  document.getElementById('btn-privat')!.onclick = () => {
    pageAnimation?.cancel();
    allocationAnimation?.cancel();
    togglePrivat();
    if (h === '#/') unmountHomeVisuals(app);
    app.replaceChildren();
    renderPagehead();
    document.getElementById('btn-privat')?.focus({ preventScroll: true });
    void route(false, false);
  };
  document.getElementById('btn-record')!.onclick = () => openQuickTx('expense');
}

async function openQuickTx(kind: string): Promise<void> {
  try {
    const accounts = (await api.get('/api/accounts')) as TxAccountRef[];
    openNewTransaction(accounts, kind, () => {
      invalidateTxCache();
      void route();
    });
  } catch (e) {
    if ((e as Error).message === 'Belum masuk') location.hash = '#/masuk';
  }
}

async function route(background = false, refreshChrome = true): Promise<void> {

  const currentRoute = location.hash.split('?')[0] || '#/';
  if (background && (!getAuthed() || app.dataset.loadedRoute !== currentRoute || currentRoute === '#/transaksi' || currentRoute.startsWith('#/kelola'))) return;
  if (!background && currentRoute !== '#/') unmountHomeVisuals(app);
  if (app.querySelector('[data-kpr]') && !currentRoute.startsWith('#/kelola/kpr')) app.replaceChildren();
  // Status sesi dicek sekali (cache); login/logout/401 me-reset cache.
  if (getAuthed() === null) {
    try {
      const me = (await api.get('/api/auth/me')) as { authenticated: boolean };
      setAuthed(me.authenticated);
    } catch (e) {
      if (isTemporaryApiError(e)) {
        if (!app.querySelector('.card:not(.empty)')) app.innerHTML = '<div class="card empty">Menunggu koneksi. Data akan dimuat otomatis.</div>';
        return;
      }
      setAuthed(false);
    }
  }
  const h = location.hash.split('?')[0] || '#/';
  if (h === '#/masuk') delayNote.hidden = true;
  // Halaman masuk: fullscreen tanpa chrome (sidebar/topbar/head/nav disembunyikan).
  document.body.classList.toggle('login-full', h === '#/masuk');
  document.body.classList.toggle('lp-center-route', h === LP_CENTER);
  if (h === '#/masuk') {
    sidebar.innerHTML = '';
    sidebar.style.display = 'none';
    bottomnav.innerHTML = '';
    bottomnav.style.display = 'none';
    topbar.innerHTML = '';
    topbar.style.display = 'none';
    pagehead.innerHTML = '';
    pagehead.style.display = 'none';
    try {
      await renderLogin(app);
    } catch (e) {
      showRouteError(e as Error);
    }
    delete app.dataset.loadedRoute;
    return;
  }
  topbar.style.display = h === LP_CENTER ? 'none' : '';
  pagehead.style.display = h === LP_CENTER ? 'none' : '';
  const changedPage = app.dataset.loadedRoute !== h;
  if (!background && changedPage) {
    pageAnimation?.cancel();
    allocationAnimation?.cancel();
    app.innerHTML = '<div class="card route-feedback" role="status"><div>Memuat halaman…</div><div class="skeleton"></div><div class="skeleton"></div></div>';
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  if (!background && refreshChrome) {
    renderChrome(getAuthed() === true);
    renderPagehead();
  }
  try {
    if (h === '#/portofolio') await renderPortfolio(app, background);
    else if (h === LP_CENTER) {
      const { renderLpCenter } = await import('./pages/lpCenter.js');
      if (location.hash.split('?')[0] === h) renderLpCenter(app, background);
    }
    else if (h === '#/transaksi') await renderTransactions(app);
    else if (h === '#/akun') await renderAccounts(app, background);
    else if (h === '#/kelola/kpr' || h === '#/kelola/kpr/simulasi') await (await import('./pages/kpr.js')).renderKpr(app, h);
    else if (h === '#/kelola') await renderFinance(app);
    else await renderHome(app, background);
    if ((location.hash.split('?')[0] || '#/') !== h) return;
    app.dataset.loadedRoute = h;
    if (!background && changedPage && !isPrivat() && motionAllowed()) {
      pageAnimation = animate(app, { opacity: [0.55, 1] }, { duration: 0.18, ease: 'easeOut' });
      const bar = app.querySelector<HTMLElement>('[data-allocation-bar]');
      if (bar?.childElementCount) void import('animejs/waapi').then(({ waapi }) => {
        if (!bar.isConnected || isPrivat() || !motionAllowed()) return;
        allocationAnimation = waapi.animate(bar, {
          clipPath: ['inset(0 100% 0 0)', 'inset(0 0% 0 0)'], duration: 300, ease: 'out(3)',
        });
      }).catch(() => {});
    }
  } catch (e) {
    if (background) return; // Keep the last usable screen when a background read fails.
    if (isTemporaryApiError(e)) {
      if (app.dataset.loadedRoute !== h) app.innerHTML = '<div class="card empty">Menunggu pembaruan data. Akan dimuat otomatis setelah koneksi tersedia.</div>';
      return;
    }
    if ((location.hash.split('?')[0] || '#/') === h) showRouteError(e as Error);
  }
}

window.matchMedia('(min-width: 900px)').addEventListener?.('change', () => {
  route();
});
window.addEventListener('hashchange', () => void route());
document.addEventListener('keydown', (e) => {
  if ((e.key === 'n' || e.key === 'N') && !e.ctrlKey && !e.metaKey) {
    const t = e.target as HTMLElement;
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA') return;
    if (!isDesktop()) return;
    const h = location.hash.split('?')[0] || '#/';
    if (h === '#/masuk' || h === LP_CENTER) return;
    e.preventDefault();
    openQuickTx('expense');
  }
});

installCoinIconHandlers();
void refreshPriceBadge();
setInterval(refreshPriceBadge, 60_000);
applyTheme(getTheme());
void route();

// Background SSE updates reconcile changed nodes without replacing the page or restoring scroll.
// Coalesce bursts; retain updates while a modal is open and avoid overlapping renders.
let ssePending = false;
let sseRefreshing = false;
let sseTimer: ReturnType<typeof setTimeout> | null = null;
let pendingPortfolio: PortfolioFrame | null = null;
function flushPortfolio(): void {
  if (!pendingPortfolio || isScrollActive() || document.hidden || !getAuthed()) return;
  const frame = pendingPortfolio;
  pendingPortfolio = null;
  rememberApiSnapshot('/api/portfolio', frame);
  const hash = location.hash.split('?')[0] || '#/';
  if (hash === '#/portofolio') applyLivePortfolio(app, frame);
  else if (hash === '#/') applyLiveHome(app, frame);
}
trackScrollActivity(() => { paintPriceBadge(); flushPortfolio(); scheduleLiveRefresh(); });
function scheduleLiveRefresh(): void {
  if (!ssePending || sseTimer || sseRefreshing || isScrollActive() || isApiReadPaused() || document.hidden || document.querySelector('.modal-back')) return;
  sseTimer = setTimeout(async () => {
    sseTimer = null;
    if (isScrollActive() || document.hidden || document.querySelector('.modal-back')) return;
    ssePending = false;
    sseRefreshing = true;
    try {
      const h = location.hash.split('?')[0] || '#/';
      await Promise.all([refreshPriceBadge(), route(app.dataset.loadedRoute === h)]);
    } finally {
      if (isScrollActive()) ssePending = true;
      sseRefreshing = false;
      flushPortfolio();
      scheduleLiveRefresh();
    }
  }, 250);
}
connectSse({
  onSync: () => { ssePending = true; scheduleLiveRefresh(); },
  onPortfolio: (data) => {
    if (document.hidden || !getAuthed()) return;
    const frame = data as PortfolioFrame;
    if (!Array.isArray(frame?.assets) || !Array.isArray(frame?.wallet_tokens)) return;
    pendingPortfolio = frame;
    flushPortfolio();
  },
});
document.addEventListener('modal:closed', scheduleLiveRefresh);
document.addEventListener('visibilitychange', scheduleLiveRefresh);
document.addEventListener('api:retry', () => { ssePending = true; scheduleLiveRefresh(); });

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'lp-alert-open' && typeof event.data.hash === 'string' &&
        event.data.hash.startsWith(LP_CENTER + '?')) location.hash = event.data.hash;
  });
}

// Deteksi versi baru: bandingkan bundle ter-load vs index.html terbaru
// (SPA tidak reload sendiri — tanpa ini tab lama selamanya pakai kode lama).
async function checkAppUpdate(): Promise<void> {
  if (document.getElementById('btn-update')) return;
  try {
    const entry = await fetchAppEntry();
    // Another check may have shown the banner while this request was pending.
    if (!entry || document.getElementById('btn-update')) return;
    const cur = (document.querySelector('script[type="module"]') as HTMLScriptElement | null)?.src ?? '';
    if (cur.includes(entry)) return;
    const bar = document.createElement('div');
    bar.className = 'update-bar';
    bar.dataset.slot = 'toast';
    bar.innerHTML = `<span role="status">Versi baru tersedia — muat ulang untuk tampilan terbaru.</span><button class="btn-primary" id="btn-update">Muat ulang</button>`;
    document.body.appendChild(bar);
    const button = bar.querySelector('button')!;
    button.onclick = () => void reloadAppUpdate(button, bar.querySelector('span')!);
  } catch {
    // Offline / gagal — coba lagi nanti.
  }
}
void checkAppUpdate();
setInterval(checkAppUpdate, 5 * 60_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void checkAppUpdate();
});
