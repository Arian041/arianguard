// DNS rewrites (équivalent des "DNS rewrites" d'AdGuard Home) :
// associe un nom de domaine à une réponse fixe A / AAAA / CNAME / TXT.
// Ex. : "monnas.local" → 192.168.1.20, ou "pub.example.com" → CNAME vers un IP interne.
import { normalizeDomain } from './lists.js';

export function compileRewrites(list) {
  // list: [{ id, domain, type, value }]
  const exact = new Map();
  const wildcard = [];
  for (const r of list || []) {
    const raw = String(r.domain || '').trim().toLowerCase();
    const isWildcard = raw.startsWith('*.');
    const d = isWildcard ? raw.slice(2).replace(/\.+$/, '') : normalizeDomain(raw);
    if (!d) continue;
    const entry = { id: r.id, type: (r.type || 'A').toUpperCase(), value: String(r.value || '').trim() };
    if (isWildcard) wildcard.push({ base: d, entry });
    else exact.set(d, entry);
  }
  return {
    match(domain) {
      const d = domain.toLowerCase().replace(/\.$/, '');
      if (exact.has(d)) return exact.get(d);
      for (const w of wildcard) {
        if (d === w.base || d.endsWith('.' + w.base)) return w.entry;
      }
      // sous-domaines d'une entrée exacte
      let idx = d.indexOf('.');
      while (idx !== -1) {
        const parent = d.slice(idx + 1);
        if (exact.has(parent)) return exact.get(parent);
        idx = d.indexOf('.', idx + 1);
      }
      return null;
    },
  };
}
