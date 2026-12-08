// Relais vers les résolveurs amont (UDP), avec timeout et bascule sur le
// upstream suivant en cas d'échec.
import dgram from 'node:dgram';
import tls from 'node:tls';
import { parseQuery, randomizeNameCase, RCODE, buildResponse, DnsError } from './codec.js';

// Formats d'upstream supportés :
//   - "1.1.1.1"              → UDP classique port 53
//   - "https://.../dns-query" → DNS-over-HTTPS (RFC 8484)
//   - "tls://1.1.1.1" ou "1.1.1.1:853" → DNS-over-TLS (RFC 7858)
function upstreamKind(u) {
  if (/^https?:\/\//i.test(u)) return 'doh'; // http:// accepté aussi (proxy local / tests)
  if (/^tls:\/\//i.test(u)) return 'dot';
  if (/:\d+$/.test(u)) return 'dot';
  return 'udp';
}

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
    switch (upstreamKind(upstream)) {
      case 'doh': return this._queryDoH(upstream, query, outgoing);
      case 'dot': return this._queryDoT(upstream, query, outgoing);
      default: return this._queryUdp(upstream, query, outgoing);
    }
  }

  /** Valide la réponse (ID + question 0x20 identique octet par octet). */
  _validate(msg, query, outgoing) {
    if (msg.length < 2 || msg.readUInt16BE(0) !== query.id) {
      throw new Error('ID de réponse invalide');
    }
    const qLen = query.questionEnd;
    if (msg.length < qLen || !msg.subarray(12, qLen).equals(outgoing.subarray(12, qLen))) {
      throw new Error('réponse 0x20 non conforme (cache poisoning suspect)');
    }
    return msg;
  }

  _queryUdp(upstream, query, outgoing) {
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
        try { resolve(this._validate(msg, query, outgoing)); } catch (e) { reject(e); }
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

  /** DNS-over-HTTPS (RFC 8484) : POST binaire application/dns-message. */
  async _queryDoH(url, query, outgoing) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/dns-message',
          'accept': 'application/dns-message',
          'user-agent': 'arianguard/1.0',
        },
        body: outgoing,
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`DoH HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return this._validate(buf, query, outgoing);
    } finally {
      clearTimeout(timer);
    }
  }

  /** DNS-over-TLS (RFC 7858) : requête préfixée de sa longueur sur 2 octets. */
  _queryDoT(upstream, query, outgoing) {
    const m = upstream.match(/^(?:tls:\/\/)?([^:]+)(?::(\d+))?$/);
    const host = m[1];
    const port = Number(m[2] || 853);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout')); }, this.timeoutMs);
      const sock = tls.connect({ host, port, servername: host, rejectUnauthorized: true }, () => {
        const framed = Buffer.alloc(2 + outgoing.length);
        framed.writeUInt16BE(outgoing.length, 0);
        outgoing.copy(framed, 2);
        sock.write(framed);
      });
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length < 2) return;
        const len = buf.readUInt16BE(0);
        if (buf.length < 2 + len) return;
        clearTimeout(timer);
        sock.end();
        try { resolve(this._validate(buf.subarray(2, 2 + len), query, outgoing)); } catch (e) { reject(e); }
      });
      sock.once('error', (err) => { clearTimeout(timer); reject(err); });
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
