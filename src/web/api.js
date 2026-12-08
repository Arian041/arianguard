// API JSON du dashboard. Toutes les routes /api (hors login) exigent une
// session valide ; les mutations exigent en plus l'en-tête X-CSRF-Token.
import { randomBytes } from 'node:crypto';

export function buildApi(router, ctx) {
  const { auth, stats, engine, listManager, store, config, logger, applySettings, refreshFilters, safeSearchEnabled, setSafeSearch } = ctx;

  const authed = (req) => auth.authenticate(req.headers.cookie);

  // --- Auth ---
  router.post('/api/login', async (req) => {
    if (auth.isLocked(req.ip)) {
      return new ctx.Response().json({ error: 'Trop de tentatives, réessayez plus tard.' }, 429);
    }
    let body;
    try { body = await req.json(); } catch { return new ctx.Response().json({ error: 'JSON invalide' }, 400); }
    if (!auth.verifyPassword(body.password)) {
      auth.registerFailedAttempt(req.ip);
      logger.warn('Échec de connexion', { ip: req.ip });
      return new ctx.Response().json({ error: 'Mot de passe incorrect' }, 401);
    }
    auth.registerSuccess(req.ip);
    const { token, csrf } = auth.createSession();
    const r = new ctx.Response().json({ ok: true, csrf }, 200);
    r.headers['Set-Cookie'] = auth.sessionCookie(token, { secure: ctx.isSecure });
    return r;
  });

  router.post('/api/logout', async (req) => {
    auth.destroySession(req.headers.cookie);
    const r = new ctx.Response().json({ ok: true });
    r.headers['Set-Cookie'] = auth.clearCookie();
    return r;
  });

  router.get('/api/csrf', async (req) => {
    const session = authed(req);
    if (!session) return new ctx.Response().json({ error: 'Non authentifié' }, 401);
    return new ctx.Response().json({ csrf: session.csrf });
  });

  // --- Lecture (session requise) ---
  const readRoutes = [
    ['GET', '/api/overview', async () => new ctx.Response().json(stats.overview())],
    ['GET', '/api/queries', async (req) => new ctx.Response().json({
      queries: stats.recentQueries(Number(req.query.get('limit')) || 100, req.query.get('filter') || null),
    })],
    ['GET', '/api/top/domains', async (req) => new ctx.Response().json({ items: stats.topDomains(Number(req.query.get('limit')) || 10) })],
    ['GET', '/api/top/clients', async (req) => new ctx.Response().json({ items: stats.topClients(Number(req.query.get('limit')) || 10) })],
    ['GET', '/api/lists', async () => new ctx.Response().json({ lists: listManager.status() })],
    ['GET', '/api/rules', async () => {
      const d = store.get();
      return new ctx.Response().json({
        blocked: d.customBlocked, allowed: d.customAllowed, clients: d.clients,
        rewrites: d.customRewrites || [],
        blockedServices: config.dns.blockedServices || [],
      });
    }],
    ['GET', '/api/services', async () => {
      const { SERVICES } = await import('../filter/services.js');
      return new ctx.Response().json({ services: Object.keys(SERVICES) });
    }],
    ['GET', '/api/dhcp', async () => new ctx.Response().json(ctx.dhcpServer ? ctx.dhcpServer.status() : { enabled: false })],
    ['GET', '/api/rdns', async () => new ctx.Response().json({ enabled: !!config.dns.resolveClientNames, cache: Object.fromEntries(ctx.dnsServer?.rdns || new Map()) })], 
    ['GET', '/api/settings', async () => new ctx.Response().json(publicSettings(config, store))],
    ['GET', '/api/status', async () => new ctx.Response().json({
      version: ctx.version,
      uptimeSec: Math.floor(process.uptime()),
      upstreams: ctx.upstream.status(),
      filterCounts: engine.counts(),
      cache: ctx.cache?.stats() || null,
      safeSearch: safeSearchEnabled(),
      filteringEnabled: config.dns.filteringEnabled,
    })],
  ];

  for (const [method, path, handler] of readRoutes) {
    router.add(method, path, async (req) => {
      if (!authed(req)) return new ctx.Response().json({ error: 'Non authentifié' }, 401);
      return handler(req);
    });
  }

  // --- Mutations (session + CSRF requis) ---
  const guard = (req) => {
    if (!authed(req)) return new ctx.Response().json({ error: 'Non authentifié' }, 401);
    if (!auth.validateCsrf(req.headers.cookie, req.headers['x-csrf-token'])) {
      return new ctx.Response().json({ error: 'Jeton CSRF invalide' }, 403);
    }
    return null;
  };

  router.post('/api/lists/update', async (req) => {
    const denied = guard(req); if (denied) return denied;
    const results = await listManager.updateAll();
    refreshFilters();
    return new ctx.Response().json({ results });
  });

  router.post('/api/rules', async (req) => {
    const denied = guard(req); if (denied) return denied;
    const body = await req.json();
    const d = store.get();
    const rule = { id: randomBytes(6).toString('hex'), pattern: String(body.pattern || '').trim(), createdAt: new Date().toISOString() };
    if (!rule.pattern) return new ctx.Response().json({ error: 'Pattern requis' }, 400);
    if (body.type === 'block') d.customBlocked = [...(d.customBlocked || []), rule];
    else if (body.type === 'allow') d.customAllowed = [...(d.customAllowed || []), rule];
    else return new ctx.Response().json({ error: 'Type invalide (block|allow)' }, 400);
    store.set(d);
    refreshFilters();
    return new ctx.Response().json({ ok: true, rule });
  });

  router.delete('/api/rules/:id', async (req, _ctx, params) => {
    const denied = guard(req); if (denied) return denied;
    const d = store.get();
    const before = (d.customBlocked?.length || 0) + (d.customAllowed?.length || 0);
    d.customBlocked = (d.customBlocked || []).filter((r) => r.id !== params.id);
    d.customAllowed = (d.customAllowed || []).filter((r) => r.id !== params.id);
    store.set(d);
    refreshFilters();
    const after = d.customBlocked.length + d.customAllowed.length;
    if (before === after) return new ctx.Response().json({ error: 'Règle introuvable' }, 404);
    return new ctx.Response().json({ ok: true });
  });

  router.post('/api/rewrites', async (req) => {
    const denied = guard(req); if (denied) return denied;
    const body = await req.json();
    if (!body.domain || !body.value || !['A', 'AAAA', 'CNAME', 'TXT'].includes(String(body.type || 'A').toUpperCase())) {
      return new ctx.Response().json({ error: 'Champs requis: domain, type (A|AAAA|CNAME|TXT), value' }, 400);
    }
    const d = store.get();
    const rw = { id: randomBytes(6).toString('hex'), domain: String(body.domain).trim(), type: String(body.type).toUpperCase(), value: String(body.value).trim(), createdAt: new Date().toISOString() };
    d.customRewrites = [...(d.customRewrites || []), rw];
    store.set(d);
    refreshFilters();
    return new ctx.Response().json({ ok: true, rewrite: rw });
  });

  router.delete('/api/rewrites/:id', async (req, _ctx, params) => {
    const denied = guard(req); if (denied) return denied;
    const d = store.get();
    const before = (d.customRewrites || []).length;
    d.customRewrites = (d.customRewrites || []).filter((r) => r.id !== params.id);
    store.set(d);
    refreshFilters();
    if (before === d.customRewrites.length) return new ctx.Response().json({ error: 'Rewrite introuvable' }, 404);
    return new ctx.Response().json({ ok: true });
  });

  router.post('/api/clients', async (req) => {
    const denied = guard(req); if (denied) return denied;
    const body = await req.json();
    if (!body.ip || !/^[0-9a-fA-F.:]+$/.test(body.ip)) return new ctx.Response().json({ error: 'IP invalide' }, 400);
    const d = store.get();
    const clients = (d.clients || []).filter((c) => c.ip !== body.ip);
    clients.push({ ip: body.ip, name: body.name || body.ip, blocked: body.blocked || [], allowed: body.allowed || [] });
    d.clients = clients;
    store.set(d);
    refreshFilters();
    return new ctx.Response().json({ ok: true });
  });

  router.delete('/api/clients/:ip', async (req, _ctx, params) => {
    const denied = guard(req); if (denied) return denied;
    const d = store.get();
    d.clients = (d.clients || []).filter((c) => c.ip !== params.ip);
    store.set(d);
    refreshFilters();
    return new ctx.Response().json({ ok: true });
  });

  router.put('/api/settings', async (req) => {
    const denied = guard(req); if (denied) return denied;
    const body = await req.json();
    applySettings(body);
    return new ctx.Response().json({ ok: true, settings: publicSettings(config, store) });
  });

  router.post('/api/cache/clear', async (req) => {
    const denied = guard(req); if (denied) return denied;
    ctx.cache?.clear();
    return new ctx.Response().json({ ok: true });
  });

  router.post('/api/password', async (req) => {
    const denied = guard(req); if (denied) return denied;
    const body = await req.json();
    if (!body.newPassword || String(body.newPassword).length < 12) {
      return new ctx.Response().json({ error: 'Nouveau mot de passe requis (12 caractères min.)' }, 400);
    }
    auth.changePassword(String(body.newPassword));
    return new ctx.Response().json({ ok: true });
  });
}

function publicSettings(config, store) {
  const d = store.get();
  return {
    dns: {
      port: config.dns.port,
      upstreams: config.dns.upstreams,
      blockResponse: config.dns.blockResponse,
      filteringEnabled: config.dns.filteringEnabled,
      safeSearch: config.dns.safeSearch,
      cacheMaxEntries: config.dns.cacheMaxEntries,
      rateLimitPerSec: config.dns.rateLimitPerSec,
      blockIp: config.dns.blockIp,
      blockedServices: config.dns.blockedServices,
    },
    privacy: {
      logQueries: d.privacy?.logQueries ?? config.privacy.logQueries,
      queryLogMax: config.privacy.queryLogMax,
      statsMaxDomains: config.privacy.statsMaxDomains,
      anonymizeLastOctet: config.privacy.anonymizeLastOctet,
    },
    lists: config.lists.sources.map((s) => ({ name: s.name, url: s.url, enabled: s.enabled })),
  };
}
