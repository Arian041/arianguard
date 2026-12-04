// Statistiques de requêtes : compteurs agrégés + journal récent (ring buffer).
// Respecte le mode de confidentialité : si logQueries=false, seuls les
// compteurs sont conservés, jamais les domaines.
import { createHash } from 'node:crypto';

export class Stats {
  constructor({ maxQueries = 2000, retentionDays = 30, logQueries = true, anonymize = false, maxDomains = 50000 } = {}) {
    this.maxQueries = maxQueries;
    this.retentionDays = retentionDays;
    this.logQueries = logQueries;
    this.anonymize = anonymize;
    this.maxDomains = maxDomains; // borne mémoire du top domaines
    this.reset();
  }

  reset() {
    this.total = 0;
    this.blocked = 0;
    this.allowed = 0;
    this.byClient = new Map();   // client -> { total, blocked }
    this.byDomain = new Map();   // domain -> { total, blocked }
    this.hourly = new Array(24).fill(0);
    this.recent = [];            // ring buffer
    this.startedAt = new Date().toISOString();
  }

  configure({ maxQueries, retentionDays, logQueries, anonymize, maxDomains }) {
    if (maxQueries != null) this.maxQueries = maxQueries;
    if (retentionDays != null) this.retentionDays = retentionDays;
    if (logQueries != null) this.logQueries = logQueries;
    if (anonymize != null) this.anonymize = anonymize;
    if (maxDomains != null) this.maxDomains = maxDomains;
  }

  record({ client, domain, qtype, action }) {
    this.total++;
    if (action === 'block') this.blocked++; else this.allowed++;
    const hour = new Date().getHours();
    this.hourly[hour]++;

    const anonClient = this.anonymize ? anonymizeIp(client) : client;
    const c = this.byClient.get(anonClient) || { total: 0, blocked: 0 };
    c.total++; if (action === 'block') c.blocked++;
    this.byClient.set(anonClient, c);

    if (this.logQueries) {
      // Borne mémoire : au-delà de maxDomains, on compte encore le total
      // mais on n'ajoute plus de nouveaux domaines au top.
      if (this.byDomain.has(domain) || this.byDomain.size < this.maxDomains) {
        const d = this.byDomain.get(domain) || { total: 0, blocked: 0 };
        d.total++; if (action === 'block') d.blocked++;
        this.byDomain.set(domain, d);
      }

      this.recent.push({ ts: new Date().toISOString(), client: anonClient, domain, qtype, action });
      if (this.recent.length > this.maxQueries) this.recent.splice(0, this.recent.length - this.maxQueries);
    }
  }

  overview() {
    const blockedPct = this.total ? Math.round((this.blocked / this.total) * 1000) / 10 : 0;
    return {
      total: this.total,
      blocked: this.blocked,
      allowed: this.allowed,
      blockedPercent: blockedPct,
      uniqueClients: this.byClient.size,
      uniqueDomains: this.byDomain.size,
      hourly: this.hourly,
      startedAt: this.startedAt,
      logQueries: this.logQueries,
    };
  }

  recentQueries(limit = 100, filter = null) {
    let items = this.recent;
    if (filter) {
      const f = filter.toLowerCase();
      items = items.filter((q) => q.domain.includes(f) || q.client.includes(f) || q.action.includes(f));
    }
    return items.slice(-limit).reverse();
  }

  topDomains(limit = 10) {
    return [...this.byDomain.entries()]
      .map(([domain, v]) => ({ domain, ...v }))
      .sort((a, b) => b.total - a.total)
      .slice(0, limit);
  }

  topClients(limit = 10) {
    return [...this.byClient.entries()]
      .map(([client, v]) => ({ client, ...v }))
      .sort((a, b) => b.total - a.total)
      .slice(0, limit);
  }
}

export function anonymizeIp(ip) {
  if (ip.includes(':')) {
    // IPv6 : on garde les 4 premiers groupes ( /64 )
    const groups = ip.split(':');
    return groups.slice(0, 4).join(':') + '::';
  }
  const parts = ip.split('.');
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  return createHash('sha256').update(ip).digest('hex').slice(0, 12);
}
