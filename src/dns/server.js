// Serveur DNS : écoute en UDP et TCP, applique le moteur de filtrage,
// journalise les requêtes et relaie le reste vers l'amont.
import dgram from 'node:dgram';
import net from 'node:net';
import { parseQuery, buildResponse, decodeName, RCODE, QTYPE, aRecord, aaaaRecord, cnameRecord, DnsError } from './codec.js';
import { DnsCache } from './cache.js';

const QTYPE_ANY = 255;

export class DnsServer {
  constructor({ port, bind, engine, upstream, stats, settings, logger, cache, rateLimitPerSec = 100 }) {
    this.port = port;
    this.bind = bind;
    this.engine = engine;
    this.upstream = upstream;
    this.stats = stats;
    this.settings = settings; // fonction () => config dns courante
    this.logger = logger;
    this.cache = cache || new DnsCache({});
    this.rateLimitPerSec = rateLimitPerSec; // 0 = désactivé (RRL simplifié anti-amplification)
    this.buckets = new Map(); // ip -> { tokens, lastRefill }
    this.blockCache = new Map(); // réponses de blocage construites, mises en cache
    this.rdns = new Map(); // ip -> { name, ts } : noms de clients via rDNS (optionnel)
    this.udp = null;
    this.tcp = null;
    this.running = false;
  }

  /** Résout le nom rDNS d'un client (PTR in-addr.arpa), en arrière-plan. */
  _resolveRdns(ip) {
    if (!/^(\d+\.){3}\d+$/.test(ip)) return;
    if (ip.startsWith('192.168.') || ip.startsWith('10.') || ip.startsWith('172.')) {
      const ptr = ip.split('.').reverse().join('.') + '.in-addr.arpa';
      const buf = Buffer.alloc(512);
      buf.writeUInt16BE(0, 0);
      buf.writeUInt16BE(0x0100, 2);
      buf.writeUInt16BE(1, 4);
      let pos = 12;
      for (const label of ptr.split('.')) { buf[pos++] = label.length; buf.write(label, pos, 'latin1'); pos += label.length; }
      buf[pos++] = 0;
      buf.writeUInt16BE(12, pos); // PTR
      buf.writeUInt16BE(1, pos + 2);
      this.upstream.resolve(buf.subarray(0, pos + 4)).then((resp) => {
        try {
          // Saute l'en-tête + la question, lit le nom de la 1re réponse
          const qd = resp.readUInt16BE(4), an = resp.readUInt16BE(6);
          let p = 12;
          for (let i = 0; i < qd; i++) p = decodeName(resp, p).offset + 4;
          if (an > 0) {
            const { name } = decodeName(resp, p);
            this.rdns.set(ip, { name, ts: Date.now() });
          }
        } catch { /* ignore */ }
      }).catch(() => {});
    }
  }

  /** Token bucket par client IP : limite le débit de réponses (anti-amplification). */
  _allowRequest(ip) {
    if (!this.rateLimitPerSec || this.rateLimitPerSec <= 0) return true;
    const now = Date.now();
    let b = this.buckets.get(ip);
    if (!b) {
      b = { tokens: this.rateLimitPerSec, lastRefill: now };
      this.buckets.set(ip, b);
      if (this.buckets.size > 10000) this.buckets.clear(); // borne mémoire
    }
    const elapsed = (now - b.lastRefill) / 1000;
    b.tokens = Math.min(this.rateLimitPerSec, b.tokens + elapsed * this.rateLimitPerSec);
    b.lastRefill = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  async start() {
    this.running = true;
    await this._startUdp();
    await this._startTcp();
    this.logger.info('Serveur DNS démarré', { port: this.port, bind: this.bind, udp: true, tcp: true });
  }

  async stop() {
    this.running = false;
    for (const s of [this.udp, this.tcp]) {
      await new Promise((resolve) => {
        if (!s) return resolve();
        try { s.close(() => resolve()); } catch { resolve(); }
      });
    }
  }

  _startUdp() {
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket('udp4');
      let bound = false;
      sock.on('error', (err) => {
        if (!bound) reject(err); // bind échoué (port pris, droits insuffisants…)
        else this.logger.error('Erreur socket UDP', { err: err.message });
      });
      sock.on('message', (msg, rinfo) => {
        this._handle(msg, rinfo.address, (resp) => {
          if (resp && this.running) sock.send(resp, rinfo.port, rinfo.address);
        }).catch((err) => this.logger.error('Erreur traitement requête UDP', { err: err.message }));
      });
      sock.bind(this.port, this.bind, () => { bound = true; resolve(); });
      this.udp = sock;
    });
  }

  _startTcp() {
    return new Promise((resolve, reject) => {
      let bound = false;
      const server = net.createServer((socket) => {
        socket.on('error', () => socket.destroy());
        let buffer = Buffer.alloc(0);
        socket.on('data', (chunk) => {
          buffer = Buffer.concat([buffer, chunk]);
          while (buffer.length >= 2) {
            const len = buffer.readUInt16BE(0);
            if (buffer.length < 2 + len) break;
            const msg = buffer.subarray(2, 2 + len);
            buffer = buffer.subarray(2 + len);
            this._handle(msg, socket.remoteAddress, (resp) => {
              if (!resp || !socket.writable) return;
              const out = Buffer.alloc(2 + resp.length);
              out.writeUInt16BE(resp.length, 0);
              resp.copy(out, 2);
              socket.write(out);
            }).catch((err) => this.logger.error('Erreur traitement requête TCP', { err: err.message }));
          }
        });
      });
      server.on('error', (err) => {
        if (!bound) reject(err);
        else this.logger.error('Erreur serveur TCP', { err: err.message });
      });
      server.listen(this.port, this.bind, () => { bound = true; resolve(); });
      this.tcp = server;
    });
  }

  /** Traite une requête DNS brute. `reply` reçoit la réponse à renvoyer. */
  async _handle(raw, clientIp, reply) {
    let query;
    try {
      query = parseQuery(raw);
    } catch (err) {
      if (err instanceof DnsError) {
        const out = Buffer.alloc(12);
        if (raw.length >= 2) out.writeUInt16BE(raw.readUInt16BE(0), 0);
        out.writeUInt16BE((1 << 15) | (err.rcode & 0xf), 2);
        return reply(out);
      }
      throw err;
    }

    if (!this._allowRequest(clientIp)) return; // rate-limit : on ne répond pas

    const { name, qtype } = query.question;
    const cfg = this.settings();
    const decision = cfg.filteringEnabled
      ? this.engine.evaluate(name, qtype, clientIp)
      : { action: 'allow' };

    let response;
    let cacheable = false;
    if (decision.action === 'block') {
      // Les réponses de blocage ne dépendent que de (qname, qtype, rd) :
      // on les met en cache pour éviter de les reconstruire à chaque requête.
      const bkey = `${query.rd}:${qtype}:${name}`;
      const bcached = this.blockCache.get(bkey);
      if (bcached) {
        response = Buffer.from(bcached);
        response.writeUInt16BE(query.id, 0);
      } else {
        response = this._blockResponse(query, cfg.blockResponse, cfg.blockIp);
        if (this.blockCache.size < 50000) {
          const stored = Buffer.from(response);
          stored.writeUInt16BE(0, 0); // ID neutralisé, réécrit à chaque réponse
          this.blockCache.set(bkey, stored);
        }
      }
    } else if (decision.action === 'rewrite') {
      response = this._rewriteResponse(query, decision.answer, cfg.cacheTtlOverrideSec);
    } else if (decision.action === 'safesearch') {
      response = buildResponse(query, {
        answers: [{ name, type: QTYPE.CNAME, ttl: cfg.cacheTtlOverrideSec, data: cnameRecord(decision.target) }],
      });
    } else if (qtype === QTYPE_ANY) {
      // RFC 8482 : réponse minimale aux requêtes ANY (anti-amplification)
      response = buildResponse(query, { rcode: RCODE.NOERROR, answers: [] });
    } else {
      // Cache DNS (TTL respecté) avant de solliciter l'amont
      const key = DnsCache.key(query);
      const cached = this.cache.get(key);
      if (cached) {
        response = Buffer.from(cached);
        response.writeUInt16BE(query.id, 0); // réécrit l'ID pour la requête courante
      } else {
        try {
          const resp = await this.upstream.resolve(raw, query);
          const rcode = resp.length >= 4 ? resp.readUInt16BE(2) & 0xf : RCODE.SERVFAIL;
          this.cache.put(key, resp, rcode);
          response = resp;
          cacheable = true;
        } catch (err) {
          // Serve-stale : si tous les upstreams sont down, sert la dernière
          // réponse connue (même expirée) plutôt que SERVFAIL.
          const stale = this.cache.getStale(key);
          if (stale) {
            response = Buffer.from(stale);
            response.writeUInt16BE(query.id, 0);
            this.logger.warn('Amont indisponible, réponse servie depuis le cache (stale)', { domain: name });
          } else {
            response = buildResponse(query, { rcode: RCODE.SERVFAIL });
          }
        }
      }
    }

    // Nom rDNS du client si activé (optionnel, en cache 10 min)
    let clientLabel = clientIp;
    if (cfg.resolveClientNames) {
      const cached = this.rdns.get(clientIp);
      if (cached && Date.now() - cached.ts < 600000) clientLabel = cached.name;
      else if (!cached) this._resolveRdns(clientIp);
    }
    this.stats.record({ client: clientLabel, domain: name, qtype: query.question.qtypeName, action: decision.action, reason: decision.reason || null, cached: !cacheable && decision.action === 'allow' && qtype !== QTYPE_ANY });
    reply(response);
  }

  _blockResponse(query, mode, blockIp) {
    const { name, qtype } = query.question;
    if (mode === 'refused') return buildResponse(query, { rcode: RCODE.REFUSED });
    if (mode === 'zero') {
      const ip = blockIp || '0.0.0.0';
      if (qtype === QTYPE.A) {
        return buildResponse(query, { answers: [{ name, type: QTYPE.A, ttl: 60, data: aRecord(ip) }] });
      }
      if (qtype === QTYPE.AAAA) {
        return buildResponse(query, { answers: [{ name, type: QTYPE.AAAA, ttl: 60, data: aaaaRecord(ip.includes(':') ? ip : '::') }] });
      }
      return buildResponse(query, { rcode: RCODE.NXDOMAIN });
    }
    return buildResponse(query, { rcode: RCODE.NXDOMAIN }); // "nxdomain" par défaut
  }

  /** Construit la réponse d'un DNS rewrite (A / AAAA / CNAME / TXT). */
  _rewriteResponse(query, answer, ttl) {
    const { name, qtype } = query.question;
    const mk = (type, data) => ({ name, type, ttl, data });
    switch (answer.type) {
      case 'A':
        return buildResponse(query, { answers: [mk(QTYPE.A, aRecord(answer.value))] });
      case 'AAAA':
        return buildResponse(query, { answers: [mk(QTYPE.AAAA, aaaaRecord(answer.value))] });
      case 'CNAME':
        return buildResponse(query, { answers: [mk(QTYPE.CNAME, cnameRecord(answer.value))] });
      case 'TXT':
        return buildResponse(query, { answers: [mk(QTYPE.TXT, Buffer.from(answer.value, 'utf8'))] });
      default:
        return buildResponse(query, { rcode: RCODE.NXDOMAIN });
    }
  }
}
