// Cœur d'Arianguard, réutilisable (CLI, .exe SEA ou application Electron).
// startArianguard() démarre le serveur DNS + le dashboard web et retourne
// des handles avec une fonction stop() pour un arrêt gracieux.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import defaultConfig from './config/defaults.js';
import { createLogger, ensureDir } from './util/logger.js';
import { DnsServer } from './dns/server.js';
import { UpstreamResolver } from './dns/upstream.js';
import { DnsCache } from './dns/cache.js';
import { FilterEngine } from './filter/engine.js';
import { ListManager } from './filter/lists.js';
import { SAFE_SEARCH_MAP } from './filter/safesearch.js';
import { Stats } from './stats.js';
import { Store } from './store.js';
import { AuthService } from './auth.js';
import { createWebServer } from './web/server.js';
import { DhcpServer } from './dhcp/server.js';

export const VERSION = '1.0.0';

// En mode .exe (SEA), la racine = dossier de l'exécutable (ou ARIANGUARD_HOME).
export function detectRoot() {
  if (process.env.ARIANGUARD_HOME) return path.resolve(process.env.ARIANGUARD_HOME);
  try {
    const require = createRequire(import.meta.url);
    if (require('node:sea').isSea()) return path.dirname(process.execPath);
  } catch { /* pas en mode SEA ou import.meta.url indisponible */ }
  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  } catch {
    return path.dirname(process.execPath);
  }
}

export function loadConfig(root = detectRoot()) {
  const def = defaultConfig;
  let user = {};
  const userFile = process.env.ARIANGUARD_CONFIG || path.join(root, 'config/config.json');
  if (fs.existsSync(userFile)) user = JSON.parse(fs.readFileSync(userFile, 'utf8'));
  const config = structuredClone(def);
  // Fusion : les sections (objets) sont fusionnées, les scalaires remplacés
  for (const [key, value] of Object.entries(user)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && config[key] && typeof config[key] === 'object' && !Array.isArray(config[key])) {
      config[key] = { ...config[key], ...value };
    } else {
      config[key] = value;
    }
  }
  // Surcharges par variables d'environnement
  if (process.env.ARIANGUARD_DNS_PORT) config.dns.port = Number(process.env.ARIANGUARD_DNS_PORT);
  if (process.env.ARIANGUARD_WEB_PORT) config.web.port = Number(process.env.ARIANGUARD_WEB_PORT);
  if (process.env.ARIANGUARD_DATA_DIR) config.dataDir = process.env.ARIANGUARD_DATA_DIR;
  config.dataDir = path.resolve(root, config.dataDir);
  return config;
}

/** Démarre Arianguard. Retourne { config, logger, dnsServer, web, cache, stop }. */
export async function startArianguard({ root = detectRoot(), config: configOverride = null, logger: loggerOverride = null } = {}) {
  const config = configOverride || loadConfig(root);
  ensureDir(config.dataDir);
  ensureDir(path.join(config.dataDir, 'lists'));

  const logger = loggerOverride || createLogger({
    level: process.env.LOG_LEVEL || 'info',
    file: path.join(config.dataDir, 'arianguard.log'),
  });

  logger.info('Démarrage Arianguard', { version: VERSION });

  // --- Persistance + moteur ---
  const store = new Store(path.join(config.dataDir, 'data.json'), {
    customBlocked: [],
    customAllowed: [],
    customRewrites: [],
    clients: [],
    privacy: { logQueries: config.privacy.logQueries, anonymizeLastOctet: config.privacy.anonymizeLastOctet },
  });

  const engine = new FilterEngine();
  const listManager = new ListManager({
    sources: config.lists.sources,
    listsDir: path.join(config.dataDir, 'lists'),
    logger,
  });

  const stats = new Stats({
    maxQueries: config.privacy.queryLogMax,
    retentionDays: config.privacy.statsRetentionDays,
    logQueries: store.get().privacy?.logQueries ?? config.privacy.logQueries,
    anonymize: config.privacy.anonymizeLastOctet,
    maxDomains: config.privacy.statsMaxDomains,
  });

  const cache = new DnsCache({
    maxEntries: config.dns.cacheMaxEntries,
    minTtlSec: config.dns.cacheMinTtlSec,
    maxTtlSec: config.dns.cacheMaxTtlSec,
  });

  let dnsServerRef = null; // renseigné après création du serveur DNS
  function refreshFilters() {
    const lists = listManager.collect();
    engine.setLists(lists);
    const d = store.get();
    engine.setCustomRules({ blocked: d.customBlocked || [], allowed: d.customAllowed || [] });
    engine.setClients(d.clients || []);
    engine.setRewrites(d.customRewrites || []);
    engine.setBlockedServices(config.dns.blockedServices || []);
    dnsServerRef?.clearBlockCache?.();
    logger.info('Filtres rechargés', engine.counts());
  }

  listManager.loadLocal();
  refreshFilters();

  // --- DNS ---
  const upstream = new UpstreamResolver(config.dns.upstreams, config.dns.upstreamTimeoutMs, logger);
  const dnsServer = new DnsServer({
    port: config.dns.port,
    bind: config.dns.bind,
    engine,
    upstream,
    stats,
    settings: () => config.dns,
    logger,
    cache,
    rateLimitPerSec: config.dns.rateLimitPerSec,
  });
  dnsServerRef = dnsServer;

  // --- Web ---
  const auth = new AuthService({
    authFile: path.join(config.dataDir, 'auth.json'),
    credentialsFile: path.join(config.dataDir, 'credentials.txt'),
    sessionTtlHours: config.auth.sessionTtlHours,
    maxLoginAttempts: config.auth.maxLoginAttempts,
    lockoutMinutes: config.auth.lockoutMinutes,
    logger,
  });

  const ctx = {
    config, logger, auth, stats, engine, listManager, store, upstream, cache,
    version: VERSION,
    get dnsServer() { return dnsServerRef; },
    publicDir: path.join(root, 'src/web/public'),
    Response: null, // injecté ci-dessous
    isSecure: false,
    safeSearchEnabled: () => config.dns.safeSearch,
    setSafeSearch: (v) => { config.dns.safeSearch = v; },
    refreshFilters,
    applySettings(patch) {
      if (patch.dns) {
        if (patch.dns.blockResponse) config.dns.blockResponse = patch.dns.blockResponse;
        if (patch.dns.filteringEnabled !== undefined) config.dns.filteringEnabled = !!patch.dns.filteringEnabled;
        if (patch.dns.safeSearch !== undefined) config.dns.safeSearch = !!patch.dns.safeSearch;
        if (Array.isArray(patch.dns.upstreams) && patch.dns.upstreams.length) {
          config.dns.upstreams = patch.dns.upstreams;
          upstream.upstreams = config.dns.upstreams;
          for (const u of config.dns.upstreams) if (!upstream.health.has(u)) upstream.health.set(u, { ok: true, lastError: null, lastLatencyMs: null });
        }
        if (patch.dns.cacheMaxEntries != null) {
          config.dns.cacheMaxEntries = Math.max(100, Number(patch.dns.cacheMaxEntries) || 10000);
          cache.maxEntries = config.dns.cacheMaxEntries;
        }
        if (patch.dns.rateLimitPerSec != null) {
          config.dns.rateLimitPerSec = Math.max(0, Number(patch.dns.rateLimitPerSec) || 0);
          dnsServer.rateLimitPerSec = config.dns.rateLimitPerSec;
        }
        if (patch.dns.blockIp) config.dns.blockIp = String(patch.dns.blockIp);
        if (patch.dns.resolveClientNames !== undefined) config.dns.resolveClientNames = !!patch.dns.resolveClientNames;
        if (Array.isArray(patch.dns.blockedServices)) {
          config.dns.blockedServices = patch.dns.blockedServices;
          engine.setBlockedServices(config.dns.blockedServices);
        }
      }
      if (patch.privacy) {
        const p = { ...store.get().privacy, ...patch.privacy };
        store.set({ privacy: p });
        stats.configure({
          logQueries: p.logQueries,
          anonymize: p.anonymizeLastOctet,
          maxQueries: config.privacy.queryLogMax,
          maxDomains: config.privacy.statsMaxDomains,
        });
      }
      logger.info('Paramètres appliqués', patch);
    },
  };
  // Response est défini dans http.js ; on l'expose pour l'API.
  const { Response } = await import('./web/http.js');
  ctx.Response = Response;

  // SafeSearch intégré au flux de décision du serveur DNS :
  const baseEvaluate = engine.evaluate.bind(engine);
  engine.evaluate = (domain, qtype, clientIp) => {
    const decision = baseEvaluate(domain, qtype, clientIp);
    if (decision.action === 'allow' && config.dns.safeSearch && qtype === 1) {
      const target = engine.safeSearchTarget(domain, SAFE_SEARCH_MAP);
      if (target) return { action: 'safesearch', target, reason: 'SafeSearch' };
    }
    return decision;
  };

  // --- Démarrage ---
  await dnsServer.start();
  const web = createWebServer(ctx);
  await web.start();

  // --- DHCP (optionnel) : le serveur distribue les IP et annonce son propre DNS ---
  let dhcpServer = null;
  if (config.dns.dhcp?.enabled) {
    dhcpServer = new DhcpServer({
      ...config.dns.dhcp,
      leasesFile: path.join(config.dataDir, 'dhcp-leases.json'),
      logger,
    });
    await dhcpServer.start();
  }
  ctx.dhcpServer = dhcpServer;

  // Mise à jour des listes : maintenant (si absentes) puis périodiquement
  if (listManager.status().every((s) => !s.updatedAt)) {
    logger.info('Première mise à jour des listes…');
    await listManager.updateAll();
    refreshFilters();
  }
  const updateTimer = setInterval(async () => {
    await listManager.updateAll();
    refreshFilters();
  }, config.lists.updateIntervalHours * 3600 * 1000);
  updateTimer.unref();

  let stopped = false;
  async function stop() {
    if (stopped) return;
    stopped = true;
    logger.info('Arrêt demandé');
    clearInterval(updateTimer);
    store.saveNow();
    await dnsServer.stop();
    await dhcpServer?.stop();
    await web.stop();
    logger.info('Arianguard arrêté proprement');
  }

  return { config, logger, dnsServer, web, cache, stats, engine, listManager, store, dhcpServer, stop };
}
