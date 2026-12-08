// Moteur de filtrage : décide allow / block / safesearch pour une requête.
// Ordre de décision (style AdGuard) :
//   1. Règles client (allowlist prioritaire, puis blocklist client)
//   2. Règles personnalisées globales (allow > block)
//   3. Listes téléchargées (allow > block)
//   4. SafeSearch
//   5. Allow

import { compileRewrites } from './rewrites.js';
import { serviceMatch } from './services.js';

const WILDCARD_PREFIX = '*.';

export class FilterEngine {
  constructor() {
    this.listBlocked = new Set();
    this.listAllowed = new Set();
    this.customBlocked = []; // { id, pattern, regex? }
    this.customAllowed = [];
    this.clients = new Map(); // ip -> { name, blocked:[], allowed:[], services:[] }
    this.rewrites = compileRewrites([]);
    this.blockedServices = []; // noms de services activés globalement
  }

  setRewrites(list) {
    this.rewrites = compileRewrites(list);
  }

  setBlockedServices(services) {
    this.blockedServices = Array.isArray(services) ? services : [];
  }

  setLists({ blocked, allowed }) {
    this.listBlocked = blocked;
    this.listAllowed = allowed;
  }

  setCustomRules({ blocked = [], allowed = [] }) {
    this.customBlocked = compileRules(blocked.map((r) => r.pattern ?? r));
    this.customAllowed = compileRules(allowed.map((r) => r.pattern ?? r));
  }

  setClients(clients) {
    this.clients = new Map(clients.map((c) => [c.ip, {
      name: c.name || c.ip,
      blocked: compileRules(c.blocked || []),
      allowed: compileRules(c.allowed || []),
      services: Array.isArray(c.services) ? c.services : [],
    }]));
  }

  /** Évalue une requête. Retourne { action, reason?, target? }. */
  evaluate(domain, qtype, clientIp) {
    const d = domain.toLowerCase().replace(/\.$/, '');

    const client = this.clients.get(clientIp);
    if (client) {
      if (client.allowed.some((r) => r(d))) return { action: 'allow', reason: `allowlist client (${client.name})` };
    }

    // DNS rewrites (prioritaires sur le filtrage, comme les entrées hosts)
    const rw = this.rewrites.match(d);
    if (rw) return { action: 'rewrite', answer: rw, reason: 'DNS rewrite' };

    if (client) {
      if (client.blocked.some((r) => r(d))) return { action: 'block', reason: `blocklist client (${client.name})` };
      const svc = serviceMatch(d, client.services);
      if (svc) return { action: 'block', reason: `service bloqué (${svc}) pour ce client` };
    }

    if (this.customAllowed.some((r) => r(d))) return { action: 'allow', reason: 'allowlist personnalisée' };
    if (this.customBlocked.some((r) => r(d))) return { action: 'block', reason: 'blocklist personnalisée' };

    const svc = serviceMatch(d, this.blockedServices);
    if (svc) return { action: 'block', reason: `service bloqué (${svc})` };

    if (matchesSet(this.listAllowed, d)) return { action: 'allow', reason: 'allowlist des listes' };
    if (matchesSet(this.listBlocked, d)) return { action: 'block', reason: 'liste de blocage' };

    return { action: 'allow' };
  }

  /** Active SafeSearch : retourne la cible CNAME ou null. */
  safeSearchTarget(domain, safesearchMap) {
    const d = domain.toLowerCase().replace(/\.$/, '');
    for (const [suffix, target] of Object.entries(safesearchMap)) {
      if (d === suffix || d.endsWith('.' + suffix)) return target;
    }
    return null;
  }

  counts() {
    return {
      listBlocked: this.listBlocked.size,
      listAllowed: this.listAllowed.size,
      customBlocked: this.customBlocked.length,
      customAllowed: this.customAllowed.length,
      clients: this.clients.size,
      rewrites: (this.rewrites?.match ? 'actifs' : 0),
      blockedServices: this.blockedServices,
    };
  }
}

/** Correspondance domaine -> entrée de set, en testant tous les parents. */
function matchesSet(set, domain) {
  if (set.has(domain)) return true;
  // wildcard "*.example.com"
  let idx = domain.indexOf('.');
  while (idx !== -1) {
    const parent = domain.slice(idx + 1);
    if (set.has(WILDCARD_PREFIX + parent)) return true;
    if (set.has(parent)) return true;
    idx = domain.indexOf('.', idx + 1);
  }
  return false;
}

/** Compile une règle personnalisée : domaine exact/sous-domaine, wildcard, ou /regex/. */
function compileRule(pattern) {
  const p = String(pattern || '').trim().toLowerCase();
  if (p.startsWith('/') && p.endsWith('/') && p.length > 2) {
    return { pattern: p, regex: p.slice(1, -1) };
  }
  if (p.endsWith('.*') || p.startsWith('*.')) {
    const base = p.replace(/^\*\./, '').replace(/\.\*$/, '').replace(/^\.+|\.$/g, '');
    return { pattern: p, test: (d) => d === base || d.endsWith('.' + base) };
  }
  return { pattern: p, test: (d) => d === p || d.endsWith('.' + p) };
}

/** Compile une liste de règles en un tableau de fonctions de matching.
 *  Toutes les regex sont fusionnées en UNE seule expression (une passe). */
function compileRules(patterns) {
  const fns = [];
  const regexParts = [];
  for (const pattern of patterns) {
    const rule = compileRule(pattern);
    if (rule.regex !== undefined) regexParts.push(rule.regex);
    else fns.push(rule.test);
  }
  if (regexParts.length === 1) {
    const re = new RegExp(regexParts[0], 'i');
    fns.push((d) => re.test(d));
  } else if (regexParts.length > 1) {
    const combined = new RegExp(regexParts.map((p) => `(?:${p})`).join('|'), 'i');
    fns.push((d) => combined.test(d));
  }
  return fns;
}
