import { alertLabels, alertUnits, amountRules, lpAlertPath, type AlertSettings, type AlertType } from '../../shared/lpAlerts.js';
import { openModal } from '../components/modal.js';
import { api } from '../lib/api.js';
import { escAttr, escHtml } from '../lib/escape.js';

const path = '/api/lp-alerts';
const wita = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Makassar', dateStyle: 'medium', timeStyle: 'medium' });
type AlertEvent = { id: number; type: AlertType; title: string; body: string; href: string; occurred: number;
  queued: number; read_at: number | null; delivery: string };
type AlertPage = { sources?: { name: string; outcome: string }[]; publicKey: string | null; heartbeat: number | null; unread: number;
  devices: { id: string; name: string }[]; events: AlertEvent[]; watches: { address: string }[] };
const deviceKey = 'fintrack-lp-push-device';
const labels = Object.entries(alertLabels).filter(([key]) => key !== 'test');

function b64(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4)), c => c.charCodeAt(0));
}

export function openAlertSettings(initial = 'global', onSaved?: () => void) {
  const modal = openModal('Pengaturan alert', `<div class="scan-stack"><label>Cakupan<select data-scope>
    ${[['global', 'Global'], ['wallet', 'Wallet'], ['position', 'Posisi LP'], ['pool', 'Pool'], ['order', 'Limit order']]
      .map(([key, name]) => `<option value="${key}">${name}</option>`).join('')}</select></label>
    <label data-address-label>Alamat <input data-address maxlength="44" autocomplete="off" /></label>
    <button data-load>Ambil pengaturan</button><div data-rules></div><p role="status" data-status></p></div>`, { sheet: true });
  const scope = modal.el.querySelector<HTMLSelectElement>('[data-scope]')!;
  const address = modal.el.querySelector<HTMLInputElement>('[data-address]')!;
  const area = modal.el.querySelector<HTMLElement>('[data-rules]')!;
  const status = modal.el.querySelector<HTMLElement>('[data-status]')!;
  const addressLabel = modal.el.querySelector<HTMLElement>('[data-address-label]')!;
  [scope.value, address.value = ''] = initial.split(':');
  const numerical = [
    ['rangePct', 'Jarak batas LP (%)', 25], ['orderPct', 'Jarak limit order (%)', 25],
    ['healthGrace', 'Grace sumber (detik)', 86400], ['healthFailures', 'Kegagalan minimum', 30],
    ['supportPct', 'Jarak support (%)', 25], ['hysteresis', 'Histeresis (poin persen)', 10], ['cooldown', 'Jeda alert serupa (detik)', 86400],
  ] as const;
  async function load() {
    addressLabel.hidden = scope.value === 'global';
    const key = scope.value === 'global' ? 'global' : scope.value + ':' + address.value.trim();
    status.textContent = 'Memuat…';
    area.replaceChildren();
    try {
      const { effective, overrides } = await api.get(path + '/rules?' + new URLSearchParams({ scope: key })) as
        { effective: AlertSettings; overrides: Partial<AlertSettings> };
      const select = (name: string, value: unknown, inherited: unknown, choices: [string, string][]) =>
        `<select name="${name}">${key === 'global' ? '' : `<option value="">Ikuti cakupan induk (${escHtml(inherited)})</option>`}
          ${choices.map(([option, text]) => `<option value="${option}" ${String(value) === option ? 'selected' : ''}>${text}</option>`).join('')}</select>`;
      const yesNo: [string, string][] = [['true', 'Aktif'], ['false', 'Nonaktif']];
      const value = key === 'global' ? effective : overrides;
      const field = (name: typeof numerical[number][0], label: string, max: number) =>
        `<label>${label}<input name="${name}" type="number" min="${name === 'healthFailures' ? 1 : 0}" max="${max}"
          step="${['cooldown', 'healthGrace', 'healthFailures'].includes(name) ? 1 : 'any'}"
          value="${value[name] ?? ''}" placeholder="${effective[name] ?? (name === 'healthGrace' ? 300 : name === 'healthFailures' ? 3 : 'N/A')}"></label>`;
      const group = (index: number[]) => index.map(i => field(numerical[i][0], numerical[i][1], numerical[i][2])).join('');
      const unitChoices: [string, string][] = alertUnits.map(unit => [unit, unit === 'pct' ? '%' : unit.toUpperCase()]);
      const amountLabels = ['Target profit', 'Batas rugi', 'Drawdown dari puncak', 'Target fee tersedia'];
      area.innerHTML = `<form class="scan-stack lp-rules-form"><h3>Umum &amp; Privasi</h3><div class="scan-form-grid">
        <label>Alert ${select('enabled', value.enabled, effective.enabled ? 'aktif' : 'nonaktif', yesNo)}</label>
        <label>Sembunyikan nominal di layar terkunci ${select('private', value.private, effective.private ? 'aktif' : 'nonaktif', yesNo)}</label>
        </div>
        <h3>Target PnL</h3><small class="muted">Target profit 3% memakai ROI. Fee persen memakai fee tersedia dibagi setoran. Drawdown ROI diukur dalam poin persen.</small>
        <div class="scan-stack">${amountRules.map((name, i) => `<div class="scan-rule"><label>${amountLabels[i]}<input name="${name}" type="number" inputmode="decimal" min="0.000000000001" max="1000000000000" step="any" value="${value[name] ?? ''}" placeholder="${effective[name] ?? 'N/A'}"></label><label>Satuan ${select('unit:' + name, value.units?.[name] ?? value.unit, effective.units?.[name] ?? effective.unit, unitChoices)}</label></div>`).join('')}</div>
        <h3>LP / Limit Order</h3><div class="scan-form-grid">${group([0, 1, 5, 6])}</div>
        <h3>Supertrend</h3><div class="scan-form-grid">${group([4])}</div>
        <h3>Health / Notifikasi</h3><small class="muted">Satu notifikasi saat insiden terkonfirmasi dan satu saat sumber pulih.</small>
        <div class="scan-form-grid">${group([2, 3])}</div>
        <button type="button" data-push-status>Status push dan Test Push</button>
        <details><summary>Jenis alert</summary><div class="scan-form-grid">${labels.map(([type, label]) =>
          `<label>${label}${select('type:' + type, value.types?.[type as AlertType] ?? (key === 'global' ? true : undefined),
            effective.types[type as AlertType] === false ? 'nonaktif' : 'aktif', yesNo)}</label>`).join('')}</div></details>
        <div class="lp-rules-footer"><button class="btn-primary">Simpan pengaturan</button><small role="status" data-save-status></small></div></form>`;
      status.textContent = '';
      area.querySelector<HTMLButtonElement>('[data-push-status]')!.onclick = () => { modal.close(); openAlerts(); };
      const saved = area.querySelector('[data-save-status]')!;
      area.querySelector('form')!.onsubmit = async event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget as HTMLFormElement);
        const settings: Record<string, unknown> = {};
        const types: Record<string, boolean> = {};
        const units: Record<string, FormDataEntryValue> = {};
        for (const [name, field] of data) {
          if (field === '') {
            if (key === 'global' && ['takeProfit', 'stopLoss', 'trailing', 'fee'].includes(name)) settings[name] = null;
            continue;
          }
          if (name.startsWith('type:')) types[name.slice(5)] = field === 'true';
          else if (name.startsWith('unit:')) units[name.slice(5)] = field;
          else settings[name] = name === 'enabled' || name === 'private' ? field === 'true' : Number(field);
        }
        try {
          await api.put(path + '/rules', { scope: key, settings: { ...settings, types, units } });
          saved.textContent = 'Pengaturan disimpan.';
          onSaved?.();
        } catch (error) { saved.textContent = (error as Error).message; }
      };
    } catch (error) { status.textContent = (error as Error).message; }
  }
  scope.onchange = () => {
    addressLabel.hidden = scope.value === 'global';
    area.replaceChildren();
    if (scope.value === 'global') void load();
    else address.focus();
  };
  modal.el.querySelector<HTMLButtonElement>('[data-load]')!.onclick = () => void load();
  void load();
}

export function openAlerts(onNavigate: () => void = () => undefined) {
  const modal = openModal('Notifikasi', `<div class="scan-stack">
    <div class="lp-center-controls"><button data-push>Aktifkan push</button><button data-test disabled>Test Push</button>
      <button data-settings>Pengaturan</button><button data-refresh-events>Segarkan</button></div>
    <p class="muted">iPhone atau iPad · Buka FinTrack di Safari, pilih Bagikan → Tambah ke Layar Utama, lalu buka FinTrack dari ikon dan aktifkan push.</p>
    <label><input type="checkbox" data-lock-test> Jeda tes 15 detik untuk mengunci layar</label>
    <p role="status" data-alert-status></p><div data-devices></div><div data-source-health></div>
    <div class="lp-center-controls"><label><input type="checkbox" data-unread> Belum dibaca</label>
      <select data-type aria-label="Jenis alert"><option value="">Semua jenis</option>${labels.map(([key, name]) => `<option value="${key}">${name}</option>`).join('')}</select>
      <button data-read-all>Tandai sudah dibaca</button></div>
    <div class="scan-stack" data-events></div><button hidden data-more-alerts>Notifikasi sebelumnya</button></div>`, { sheet: true });
  const get = <T extends HTMLElement>(name: string) => modal.el.querySelector<T>(`[data-${name}]`)!;
  const status = get('alert-status');
  let page: AlertPage | undefined;
  let before: number | undefined;
  let serial = 0;
  const current = () => localStorage.getItem(deviceKey);
  const busy = (button: HTMLButtonElement, task: () => Promise<void>) => {
    button.disabled = true;
    void task().catch(error => { status.textContent = (error as Error).message; }).finally(() => {
      button.disabled = button.hasAttribute('data-test') && !page?.devices.some(device => device.id === current());
    });
  };
  const states: Record<string, string> = { pending: 'Dalam antrean', accepted: 'Diterima layanan push',
    expired: 'Perangkat kedaluwarsa', failed: 'Gagal', revoked: 'Dibatalkan' };
  async function load(more = false) {
    const ticket = ++serial;
    const params = new URLSearchParams({ unread: get<HTMLInputElement>('unread').checked ? '1' : '0' });
    const type = get<HTMLSelectElement>('type').value;
    if (type) params.set('type', type);
    if (more && before) params.set('before', String(before));
    try {
      const next = await api.get(path + '?' + params) as AlertPage;
      if (!modal.el.isConnected || ticket !== serial) return;
      page = next;
      before = page.events.at(-1)?.id;
      get('more-alerts').hidden = page.events.length < 25;
      get<HTMLButtonElement>('test').disabled = !page.devices.some(device => device.id === current());
      get<HTMLButtonElement>('push').disabled = !page.publicKey;
      status.textContent = [page.heartbeat && Date.now() - page.heartbeat < 15_000 ? 'Worker aktif' : 'Worker belum aktif atau terlambat',
        page.publicKey ? '' : 'Web Push belum dikonfigurasi', `${page.unread} belum dibaca`].filter(Boolean).join(' · ');
      const outcomes: Record<string, string> = { stale: 'Tertunda', unsupported: 'Tidak didukung', timeout: 'Timeout',
        auth_error: 'Autentikasi gagal', rate_limited: 'Dibatasi penyedia', unavailable: 'Tidak tersedia' };
      get('source-health').innerHTML = (page.sources ?? []).filter(row => outcomes[row.outcome]).map(row =>
        `<small class="muted">${escHtml(row.name)} · ${outcomes[row.outcome]} </small>`).join('<br>');
      get('devices').innerHTML = page.devices.map(device =>
        `<div class="between scan-device"><span>${escHtml(device.name)}${device.id === current() ? ' · Perangkat ini' : ''}</span>
          <button data-remove="${escAttr(device.id)}">Nonaktifkan</button></div>`).join('');
      const events = page.events.map(event => {
        const info = Object.entries(JSON.parse(event.delivery || '{}')).map(([key, count]) => `${states[key] ?? key} (${count})`).join(' · ');
        const href = event.href.startsWith(lpAlertPath + '?') ? event.href : lpAlertPath;
        return `<article class="lp-center-item"><div class="between wrap"><strong>${escHtml(event.title)}</strong>
          <a href="${escAttr(href)}" data-event="${event.id}">${event.read_at ? 'Buka' : 'Buka · Baru'}</a></div>
          <span>${escHtml(event.body)}</span><small>${wita.format(event.occurred)} WITA${event.queued - event.occurred > 30000 ? ' · Tertunda' : ''}
          ${info ? ' · ' + escHtml(info) : ''}</small></article>`;
      }).join('');
      if (more) get('events').insertAdjacentHTML('beforeend', events);
      else get('events').innerHTML = events || '<p class="muted">Belum ada notifikasi.</p>';
    } catch (error) { if (ticket === serial) status.textContent = (error as Error).message; }
  }
  get('unread').onchange = get('type').onchange = () => void load();
  modal.el.addEventListener('click', event => {
    const target = (event.target as Element).closest<HTMLElement>('button,a');
    if (!target) return;
    if (target.dataset.event) {
      void api.patch(path + '/read', { id: Number(target.dataset.event) }).catch(() => undefined);
      modal.close();
      setTimeout(onNavigate, 0);
      return;
    }
    if (!(target instanceof HTMLButtonElement)) return;
    if (target.hasAttribute('data-settings')) { modal.close(); openAlertSettings(); return; }
    if (target.hasAttribute('data-refresh-events')) { void load(); return; }
    if (target.hasAttribute('data-more-alerts')) { void load(true); return; }
    if (target.hasAttribute('data-read-all')) busy(target, async () => { await api.patch(path + '/read', { id: null }); await load(); });
    if (target.hasAttribute('data-push')) busy(target, async () => {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) throw new Error('Push tidak tersedia. Periksa HTTPS dan instalasi layar utama.');
      if (await Notification.requestPermission() !== 'granted') throw new Error('Izin notifikasi belum diaktifkan.');
      const registration = await Promise.race([navigator.serviceWorker.ready,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Service worker belum siap.')), 6000))]);
      const push = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: b64(page!.publicKey!),
      });
      const { id } = await api.post(path + '/devices', { ...push.toJSON(), name: /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone / iPad' : 'Browser' }) as { id: string };
      localStorage.setItem(deviceKey, id);
      await load();
    });
    if (target.hasAttribute('data-test')) busy(target, async () => {
      await api.post(path + '/test', { id: current(), delay: get<HTMLInputElement>('lock-test').checked ? 15 : 0 });
      await load();
    });
    if (target.dataset.remove) busy(target, async () => {
      await api.del(path + '/devices/' + target.dataset.remove);
      if (target.dataset.remove === current()) {
        localStorage.removeItem(deviceKey);
        const registration = await navigator.serviceWorker.getRegistration();
        await (await registration?.pushManager.getSubscription())?.unsubscribe();
      }
      await load();
    });
  });
  void load();
}
