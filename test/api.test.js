import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWebServer } from '../src/web/server.js';
import { Response } from '../src/web/http.js';
import { AuthService } from '../src/auth.js';
import { Stats } from '../src/stats.js';
import { FilterEngine } from '../src/filter/engine.js';
import { ListManager } from '../src/filter/lists.js';
import { Store } from '../src/store.js';

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };

async function startTestServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arianguard-test-'));
  const config = {
    web: { port: 0, bind: '127.0.0.1', tls: { enabled: false } },
    dns: { port: 0, upstreams: ['1.1.1.1'], blockResponse: 'nxdomain', filteringEnabled: true, safeSearch: false },
    privacy: { logQueries: true, queryLogMax: 100, anonymizeLastOctet: false },
    lists: { sources: [] },
  };
  const store = new Store(path.join(dir, 'data.json'), { customBlocked: [], customAllowed: [], clients: [], privacy: { logQueries: true } });
  const engine = new FilterEngine();
  const listManager = new ListManager({ sources: [], listsDir: path.join(dir, 'lists'), logger: silentLogger });
  const stats = new Stats({ maxQueries: 100 });
  const auth = new AuthService({
    authFile: path.join(dir, 'auth.json'),
    credentialsFile: path.join(dir, 'credentials.txt'),
    sessionTtlHours: 1, maxLoginAttempts: 3, lockoutMinutes: 15,
    logger: silentLogger,
  });
  // Mot de passe de test connu
  auth.changePassword('motdepasse-test-123');

  const ctx = {
    config, logger: silentLogger, auth, stats, engine, listManager, store,
    version: 'test', publicDir: path.join(process.cwd(), 'src/web/public'),
    Response, isSecure: false,
    safeSearchEnabled: () => false,
    refreshFilters() {},
    applySettings(patch) {
      if (patch.dns?.blockResponse) config.dns.blockResponse = patch.dns.blockResponse;
      if (patch.privacy) store.set({ privacy: { ...store.get().privacy, ...patch.privacy } });
    },
    upstream: { status: () => ({}) },
  };
  const web = createWebServer(ctx);
  await new Promise((resolve, reject) => {
    web.server.once('error', reject);
    web.server.listen(0, '127.0.0.1', resolve);
  });
  const port = web.server.address().port;
  return { web, port, dir, auth };
}

function setCookieHeader(res) {
  const sets = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  return sets.length ? sets[0] : null;
}

function cookieFrom(res) {
  const full = setCookieHeader(res);
  return full ? full.split(';')[0] : null;
}

test('API : endpoints protégés sans session → 401', async () => {
  const { web, port } = await startTestServer();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/overview`);
    assert.equal(res.status, 401);
    const res2 = await fetch(`http://127.0.0.1:${port}/api/settings`, { method: 'PUT', body: '{}' });
    assert.equal(res2.status, 401);
  } finally { await web.stop(); }
});

test('API : mauvais mot de passe → 401, bon mot de passe → session + CSRF', async () => {
  const { web, port } = await startTestServer();
  try {
    const bad = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'faux' }),
    });
    assert.equal(bad.status, 401);

    const ok = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'motdepasse-test-123' }),
    });
    assert.equal(ok.status, 200);
    const data = await ok.json();
    assert.ok(data.csrf);
    const fullCookie = setCookieHeader(ok);
    const cookie = cookieFrom(ok);
    assert.ok(fullCookie?.includes('HttpOnly'));
    assert.ok(fullCookie?.includes('SameSite=Strict'));

    // Cookie + CSRF permettent d'accéder aux données
    const ov = await fetch(`http://127.0.0.1:${port}/api/overview`, { headers: { cookie } });
    assert.equal(ov.status, 200);
    const body = await ov.json();
    assert.equal(body.total, 0);
  } finally { await web.stop(); }
});

test('API : mutation sans jeton CSRF → 403, avec CSRF → 200', async () => {
  const { web, port } = await startTestServer();
  try {
    const login = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'motdepasse-test-123' }),
    });
    const { csrf } = await login.json();
    const cookie = cookieFrom(login);

    const noCsrf = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      method: 'PUT', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ dns: { blockResponse: 'zero' } }),
    });
    assert.equal(noCsrf.status, 403);

    const withCsrf = await fetch(`http://127.0.0.1:${port}/api/settings`, {
      method: 'PUT',
      headers: { cookie, 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ dns: { blockResponse: 'zero' } }),
    });
    assert.equal(withCsrf.status, 200);
    const body = await withCsrf.json();
    assert.equal(body.settings.dns.blockResponse, 'zero');
  } finally { await web.stop(); }
});

test('API : rate-limiting après 3 échecs de connexion', async () => {
  const { web, port } = await startTestServer();
  try {
    for (let i = 0; i < 3; i++) {
      const res = await fetch(`http://127.0.0.1:${port}/api/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'faux' }),
      });
      assert.equal(res.status, 401);
    }
    const locked = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'motdepasse-test-123' }),
    });
    assert.equal(locked.status, 429);
  } finally { await web.stop(); }
});

test('API : en-têtes de sécurité présents + dashboard servi', async () => {
  const { web, port } = await startTestServer();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const html = await res.text();
    assert.ok(html.includes('Arianguard'));
    // Path traversal bloqué
    const trav = await fetch(`http://127.0.0.1:${port}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(trav.status));
  } finally { await web.stop(); }
});
