import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../src/server/app.js';
import { closeDatabase } from '../src/server/db/database.js';

describe('HTTP IP and HTTPS deployments', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app'];
  let fixtureDir: string;

  beforeAll(async () => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fintrack-http-'));
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('DATABASE_PATH', ':memory:');
    vi.stubEnv('PORTFOLIO_SNAPSHOT_PATH', path.join(fixtureDir, 'absent.json'));
    vi.stubEnv('SESSION_SECRET', 'http-deployment-test-secret-32-characters');
    vi.stubEnv('APP_PASSWORD', 'test-password');
    vi.stubEnv('SEED_WALLETS', '[]');
    vi.stubEnv('LOG_LEVEL', 'silent');
    ({ app } = await buildApp());
  });

  afterAll(async () => {
    await app?.close();
    closeDatabase();
    vi.unstubAllEnvs();
    fs.rmdirSync(fixtureDir);
  });

  it('serves HTTP without upgrading assets or sending HTTPS-only isolation headers', async () => {
    const response = await app.inject({ url: '/health', headers: { host: '203.0.113.10:3100' } });
    expect(response.statusCode).toBe(200);
    const csp = String(response.headers['content-security-policy']);
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain('upgrade-insecure-requests');
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(response.headers['cross-origin-opener-policy']).toBeUndefined();
    expect(response.headers['origin-agent-cluster']).toBeUndefined();
    expect(response.headers['strict-transport-security']).toBeUndefined();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect((await app.inject('/api/accounts')).statusCode).toBe(401);
  });

  it('preserves HTTPS protections behind the reverse proxy', async () => {
    const response = await app.inject({ url: '/health', headers: { 'x-forwarded-proto': 'https' } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-security-policy']).toContain('upgrade-insecure-requests');
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(response.headers['origin-agent-cluster']).toBe('?1');
    expect(response.headers['strict-transport-security']).toContain('max-age=31536000');
  });

  it.each(['http', 'https'])('keeps the %s production session usable through login, password rotation and logout', async protocol => {
    const headers: Record<string, string> = { host: '203.0.113.10:3100' };
    if (protocol === 'https') headers['x-forwarded-proto'] = protocol;
    const cookieFrom = (response: Awaited<ReturnType<typeof app.inject>>): string => {
      expect(response.statusCode).toBe(200);
      const cookie = String(response.headers['set-cookie']);
      expect(/; Secure(?:;|$)/i.test(cookie)).toBe(protocol === 'https');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
      expect(cookie).toContain('Path=/');
      return cookie.split(';')[0];
    };
    const post = (url: string, payload: object, cookie = '') => app.inject({
      method: 'POST', url, headers: { ...headers, cookie }, payload,
    });
    const cookie = cookieFrom(await post('/api/auth/login', { password: 'test-password' }));
    expect((await app.inject({ url: '/api/auth/me', headers: { ...headers, cookie } })).json().authenticated).toBe(true);
    expect((await app.inject({ url: '/api/accounts', headers: { ...headers, cookie } })).statusCode).toBe(200);
    const rotated = cookieFrom(await post('/api/auth/change-password', { oldPassword: 'test-password', newPassword: 'next-password' }, cookie));
    expect((await app.inject({ url: '/api/accounts', headers: { ...headers, cookie } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/accounts', headers: { ...headers, cookie: rotated } })).statusCode).toBe(200);
    const restored = cookieFrom(await post('/api/auth/change-password', { oldPassword: 'next-password', newPassword: 'test-password' }, rotated));
    cookieFrom(await post('/api/auth/logout-all', {}, restored));
    expect((await app.inject({ url: '/api/accounts', headers: { ...headers, cookie: restored } })).statusCode).toBe(401);
    const again = cookieFrom(await post('/api/auth/login', { password: 'test-password' }));
    cookieFrom(await post('/api/auth/logout', {}, again));
    expect((await app.inject({ url: '/api/auth/me', headers: { ...headers, cookie: again } })).json().authenticated).toBe(false);
  });

  it.runIf(fs.existsSync('dist/public/index.html'))('serves all built entry assets over HTTP', async () => {
    const headers = { host: '203.0.113.10:3100' };
    const page = await app.inject({ url: '/', headers });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    const urls = [...page.body.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]);
    expect(urls).toContain('/theme-init.js');
    expect(urls.some(url => url.endsWith('.css'))).toBe(true);
    expect(urls.some(url => url.startsWith('/assets/') && url.endsWith('.js'))).toBe(true);
    for (const url of urls) {
      expect(url.startsWith('/')).toBe(true);
      const asset = await app.inject({ url, headers });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers['content-type']).not.toContain('text/html');
      expect(asset.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    }
  });

  it.runIf(fs.existsSync('dist/public/index.html'))('serves the iPhone Home Screen icon and PNG manifest icons', async () => {
    const home = await app.inject('/');
    expect(home.body).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"');
    const manifest = await app.inject('/manifest.webmanifest');
    expect(manifest.json().icons).toEqual(expect.arrayContaining([
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ]));
    for (const [url, size] of [['/apple-touch-icon.png', 180], ['/icon-192.png', 192], ['/icon-512.png', 512]] as const) {
      const response = await app.inject(url);
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toBe('image/png');
      expect(response.rawPayload.readUInt32BE(16)).toBe(size);
      expect(response.rawPayload.readUInt32BE(20)).toBe(size);
    }
  });

  it.runIf(fs.existsSync('dist/public/theme-init.js'))('keeps static traffic out of the API limit while still limiting API traffic', async () => {
    const remoteAddress = '203.0.113.29';
    for (let i = 0; i < 305; i++) {
      expect((await app.inject({ url: '/theme-init.js', remoteAddress })).statusCode).toBe(200);
    }
    for (let i = 0; i < 300; i++) {
      expect((await app.inject({ url: '/api/auth/me', remoteAddress })).statusCode).toBe(200);
    }
    expect((await app.inject({ url: '/api/auth/me', remoteAddress })).statusCode).toBe(429);
  });

  it.runIf(fs.existsSync('dist/public/index.html'))('serves app HTML for page navigation and 404 for absent assets', async () => {
    const headers = { accept: 'text/html' };
    const page = await app.inject({ url: '/halaman', headers });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    for (const url of ['/assets/old.js', '/assets/old.css', '/missing.js']) {
      const response = await app.inject({ url, headers });
      expect(response.statusCode).toBe(404);
      expect(response.headers['content-type']).not.toContain('text/html');
    }
  });

  it('uses external startup scripts allowed by the production CSP', () => {
    const html = fs.readFileSync('src/web/index.html', 'utf8');
    expect(html).toContain('<script src="/theme-init.js"></script>');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      expect(script[1]).toMatch(/\bsrc=/);
      expect(script[2].trim()).toBe('');
    }
    expect(fs.existsSync('src/web/public/theme-init.js')).toBe(true);
  });
});
