// Chargement et parsing des listes de filtrage.
// Formats supportés (détection automatique par ligne) :
//   - hosts        : "0.0.0.0 domaine.com" / ":: domaine.com"
//   - AdGuard      : "||domaine.com^" (bloqué), "@@||domaine.com^" (autorisé)
//   - domaines nus : "domaine.com"
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export function normalizeDomain(input) {
  let d = String(input || '').trim().toLowerCase();
  d = d.replace(/^[.*]+/, '').replace(/[.*]+$/, '');
  d = d.replace(/^\.+|\.$/g, '');
  if (!d || d.includes(' ') || !/^[a-z0-9.-]+$/.test(d)) return null;
  if (!d.includes('.')) return null;
  return d;
}

/** Parse une ligne de liste. Retourne { domain, allow } ou null. */
export function parseListLine(line) {
  let s = line.trim();
  if (!s || s.startsWith('#') || s.startsWith('!')) return null;

  // Syntaxe AdGuard
  if (s.startsWith('@@||')) {
    const body = s.slice(4).split('^')[0].split('$')[0];
    const domain = normalizeDomain(body);
    return domain ? { domain, allow: true } : null;
  }
  if (s.startsWith('||')) {
    const body = s.slice(2).split('^')[0].split('$')[0];
    const domain = normalizeDomain(body);
    return domain ? { domain, allow: false } : null;
  }

  // Format hosts : "0.0.0.0 domaine" / ":: domaine" / "127.0.0.1 domaine # commentaire"
  s = s.split('#')[0].trim();
  const parts = s.split(/\s+/);
  if (parts.length >= 2) {
    const domain = normalizeDomain(parts[parts.length - 1]);
    if (domain && (parts[0] === '0.0.0.0' || parts[0] === '::' || parts[0] === '127.0.0.1')) {
      return { domain, allow: false };
    }
  }

  // Wildcard : "*.example.com" ou "example.com.*"
  if (s.startsWith('*.') || s.endsWith('.*') || s.endsWith('*')) {
    const domain = normalizeDomain(s);
    return domain ? { domain: '*.' + domain, allow: false } : null;
  }
  const domain = normalizeDomain(s);
  return domain ? { domain, allow: false } : null;
}

/** Parse un fichier/texte complet de liste. */
export function parseList(text) {
  const blocked = new Set();
  const allowed = new Set();
  for (const line of text.split(/\r?\n/)) {
    const parsed = parseListLine(line);
    if (!parsed) continue;
    (parsed.allow ? allowed : blocked).add(parsed.domain);
  }
  return { blocked, allowed };
}

export class ListManager {
  constructor({ sources, listsDir, logger }) {
    this.sources = sources;
    this.listsDir = listsDir;
    this.logger = logger;
    this.meta = new Map(); // nom -> { file, sha, domains, updatedAt, error }
  }

  /** Charge toutes les listes locales (hors-ligne d'abord). */
  loadLocal() {
    fs.mkdirSync(this.listsDir, { recursive: true });
    for (const src of this.sources) {
      if (!src.enabled) continue;
      const file = this._fileFor(src);
      if (fs.existsSync(file)) {
        const text = fs.readFileSync(file, 'utf8');
        const { blocked, allowed } = parseList(text);
        this.meta.set(src.name, {
          file, domains: blocked.size, allowed: allowed.size,
          sha: sha256(text), updatedAt: fs.statSync(file).mtime.toISOString(), error: null,
        });
        this.logger.info('Liste chargée (local)', { name: src.name, blocked: blocked.size, allowed: allowed.size });
      }
    }
  }

  /** Télécharge les listes activées en parallèle, avec ETag (304 = inchangée)
   *  et écriture atomique (tmp + rename). */
  async updateAll() {
    const jobs = this.sources.filter((s) => s.enabled).map(async (src) => {
      try {
        const meta = this.meta.get(src.name);
        const { text, etag, notModified } = await fetchText(src.url, meta?.etag);
        if (notModified) {
          return { name: src.name, ok: true, unchanged: true, domains: meta?.domains || 0 };
        }
        if (text.length > 100 * 1024 * 1024) throw new Error('liste anormalement volumineuse (>100 Mo)');
        const { blocked, allowed } = parseList(text);
        if (blocked.size === 0) throw new Error('liste vide ou illisible');
        const file = this._fileFor(src);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp';
        fs.writeFileSync(tmp, text, 'utf8');
        fs.renameSync(tmp, file);
        this.meta.set(src.name, {
          file, domains: blocked.size, allowed: allowed.size,
          sha: sha256(text), etag: etag || null,
          updatedAt: new Date().toISOString(), error: null,
        });
        this.logger.info('Liste mise à jour', { name: src.name, blocked: blocked.size });
        return { name: src.name, ok: true, domains: blocked.size };
      } catch (err) {
        this.logger.warn('Échec mise à jour liste', { name: src.name, err: err.message });
        return { name: src.name, ok: false, error: err.message };
      }
    });
    return Promise.all(jobs);
  }

  /** Retourne l'ensemble des domaines bloqués/autorisés de toutes les listes. */
  collect() {
    const blocked = new Set();
    const allowed = new Set();
    for (const src of this.sources) {
      if (!src.enabled) continue;
      const file = this._fileFor(src);
      if (!fs.existsSync(file)) continue;
      const { blocked: b, allowed: a } = parseList(fs.readFileSync(file, 'utf8'));
      for (const d of b) blocked.add(d);
      for (const d of a) allowed.add(d);
    }
    return { blocked, allowed };
  }

  status() {
    return this.sources.map((s) => ({ name: s.name, url: s.url, enabled: s.enabled, ...(this.meta.get(s.name) || { domains: 0, updatedAt: null, error: 'jamais téléchargée' }) }));
  }

  _fileFor(src) {
    const slug = createHash('sha1').update(src.url).digest('hex').slice(0, 12);
    return path.join(this.listsDir, `${slug}.txt`);
  }
}

async function fetchText(url, etag = null) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60000);
  try {
    const headers = { 'user-agent': 'arianguard/1.0', 'accept-encoding': 'gzip, deflate' };
    if (etag) headers['if-none-match'] = etag;
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (res.status === 304) return { text: null, etag, notModified: true };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { text: await res.text(), etag: res.headers.get('etag'), notModified: false };
  } finally {
    clearTimeout(t);
  }
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}
