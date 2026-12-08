// Relais vers les résolveurs amont (UDP), avec timeout et bascule sur le
// upstream suivant en cas d'échec.
import dgram from 'node:dgram';
import { parseQuery, randomizeNameCase, RCODE, buildResponse, DnsError } from './codec.js';

export class UpstreamResolver {
  constructor(upstreams, timeoutMs = 3000, logger = console) {
    this.upstreams = upstreams;
    this.timeoutMs = timeoutMs;
    this.logger = logger;
    this.health = new Map(upstreams.map((u) => [u, { ok: true, lastError: null, lastLatencyMs: null }]));
  }

  /** Transfère la requête vers l'amont avec randomisation 0x20 du QNAME
   *  (anti cache poisoning) et valide strictement la réponse reçue. */
  async resolve(rawQuery, parsed = null) {
    let query;
    try {
      query = parsed || parseQuery(rawQuery);
    } catch (err) {
      if (err instanceof DnsError) return buildResponseSafe(rawQuery, err.rcode);
      throw err;
    }
    // Copie avec casse aléatoire du nom de domaine envoyé à l'amont
    const outgoing = Buffer.from(rawQuery);
    randomizeNameCase(outgoing, 12, query.questionEnd);

    const errors = [];
    // Trie les upstreams par latence (les plus rapides d'abord), comme AdGuard Home
    const ordered = [...this.upstreams].sort((a, b) => {
      const la = this.health.get(a)?.lastLatencyMs ?? Infinity;
      const lb = this.health.get(b)?.lastLatencyMs ?? Infinity;
      return la - lb;
    });
    for (const upstream of ordered) {
      try {
        const started = performance.now();
        const resp = await this._queryUpstream(upstream, query, outgoing);
        this._markHealth(upstream, true, null, performance.now() - started);
        return resp;
      } catch (err) {
        errors.push(`${upstream}: ${err.message}`);
        this._markHealth(upstream, false, err.message, null);
      }
    }
    this.logger.warn('Tous les upstreams ont échoué', { errors });
    return buildResponse(query, { rcode: RCODE.SERVFAIL });
  }

  _queryUpstream(upstream, query, outgoing) {
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket('udp4');
      const timer = setTimeout(() => {
        sock.close();
        reject(new Error('timeout'));
      }, this.timeoutMs);
      sock.once('error', (err) => {
        clearTimeout(timer);
        sock.close();
        reject(err);
      });
      sock.once('message', (msg, rinfo) => {
        clearTimeout(timer);
        sock.close();
        if (rinfo.port !== 53) return reject(new Error('réponse inattendue'));
        // Validation 0x20 : ID identique + question identique octet par octet
        // (y compris la casse), sinon la réponse est rejetée (usurpation possible).
        if (msg.length < 2 || msg.readUInt16BE(0) !== query.id) {
          return reject(new Error('ID de réponse invalide'));
        }
        const qLen = query.questionEnd;
        if (msg.length < qLen || !msg.subarray(12, qLen).equals(outgoing.subarray(12, qLen))) {
          return reject(new Error('réponse 0x20 non conforme (cache poisoning suspect)'));
        }
        resolve(msg);
      });
      sock.send(outgoing, 53, upstream, (err) => {
        if (err) {
          clearTimeout(timer);
          sock.close();
          reject(err);
        }
      });
    });
  }

  _markHealth(upstream, ok, lastError, latencyMs) {
    this.health.set(upstream, { ok, lastError, lastLatencyMs: latencyMs });
  }

  status() {
    return Object.fromEntries(this.health);
  }
}

function buildResponseSafe(raw, rcode) {
  try {
    return buildResponse(parseQuery(raw), { rcode });
  } catch {
    // Paquet irrécupérable : réponse FORMERR minimale
    const out = Buffer.alloc(12);
    if (raw.length >= 2) out.writeUInt16BE(raw.readUInt16BE(0), 0);
    out.writeUInt16BE((1 << 15) | (rcode & 0xf), 2);
    return out;
  }
}
