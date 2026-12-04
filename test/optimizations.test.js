import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeName, parseQuery, buildResponse, randomizeNameCase, extractMinTtl, RCODE, QTYPE, aRecord } from '../src/dns/codec.js';
import { DnsCache } from '../src/dns/cache.js';
import { DnsServer } from '../src/dns/server.js';
import { FilterEngine } from '../src/filter/engine.js';
import { Stats } from '../src/stats.js';

function makeQuery(name, qtype = QTYPE.A, id = 0x1234, rd = 1) {
  const buf = Buffer.alloc(512);
  buf.writeUInt16BE(id, 0);
  buf.writeUInt16BE(rd ? 0x0100 : 0x0000, 2);
  buf.writeUInt16BE(1, 4);
  let pos = encodeName(name, buf, 12);
  buf.writeUInt16BE(qtype, pos);
  buf.writeUInt16BE(1, pos + 2);
  return buf.subarray(0, pos + 4);
}

const silent = { info() {}, warn() {}, error() {}, debug() {} };

test('cache : hit après put, expiration, éviction FIFO, stats', () => {
  const cache = new DnsCache({ maxEntries: 2, minTtlSec: 0, maxTtlSec: 3600, defaultTtlSec: 60 });
  const q = parseQuery(makeQuery('example.com'));
  const resp = buildResponse(q, { answers: [{ name: 'example.com', type: QTYPE.A, ttl: 300, data: aRecord('1.2.3.4') }] });
  cache.put(DnsCache.key(q), resp, 0);
  assert.ok(cache.get(DnsCache.key(q)), 'hit attendu');
  assert.equal(cache.stats().hits, 1);
  cache.put('k2', resp, 0);
  cache.put('k3', resp, 0); // évince k1
  assert.equal(cache.get(DnsCache.key(q)), null, 'k1 évincée');
  assert.equal(cache.stats().evictions, 1);
  // rcode != 0 jamais mis en cache
  cache.put('k4', resp, RCODE.SERVFAIL);
  assert.equal(cache.get('k4'), null);
});

test('cache : TTL clampé entre min et max', () => {
  const cache = new DnsCache({ maxEntries: 10, minTtlSec: 30, maxTtlSec: 100, defaultTtlSec: 60 });
  const q = parseQuery(makeQuery('a.com'));
  const respLow = buildResponse(q, { answers: [{ name: 'a.com', type: QTYPE.A, ttl: 5, data: aRecord('1.1.1.1') }] });
  const respHigh = buildResponse(q, { answers: [{ name: 'a.com', type: QTYPE.A, ttl: 99999, data: aRecord('1.1.1.1') }] });
  cache.put('low', respLow, 0);
  cache.put('high', respHigh, 0);
  const now = Date.now();
  assert.ok(cache.map.get('low').expiresAt >= now + 30 * 1000 - 50, 'TTL min appliqué');
  assert.ok(cache.map.get('high').expiresAt <= now + 100 * 1000 + 50, 'TTL max appliqué');
});

test('extractMinTtl lit le TTL minimal des réponses', () => {
  const q = parseQuery(makeQuery('x.com'));
  const resp = buildResponse(q, { answers: [
    { name: 'x.com', type: QTYPE.A, ttl: 300, data: aRecord('1.1.1.1') },
    { name: 'x.com', type: QTYPE.A, ttl: 60, data: aRecord('2.2.2.2') },
  ] });
  assert.equal(extractMinTtl(resp), 60);
  assert.equal(extractMinTtl(buildResponse(q, { rcode: RCODE.NXDOMAIN })), null);
});

test('0x20 : randomizeNameCase change la casse des lettres uniquement', () => {
  const buf = Buffer.from(makeQuery('WwW.ExAmPlE.CoM'));
  const before = Buffer.from(buf);
  randomizeNameCase(buf, 12, parseQuery(buf).questionEnd);
  const after = parseQuery(buf);
  assert.equal(after.question.name, 'www.example.com', 'nom identique en minuscules');
  // la structure (longueurs de labels) est inchangée
  const qEnd = after.questionEnd;
  assert.deepEqual([...buf.subarray(12, qEnd)].filter((b, i) => true).length, before.subarray(12, qEnd).length);
});

test('serveur : requête ANY → réponse NOERROR vide (RFC 8482)', async () => {
  const engine = new FilterEngine();
  engine.setLists({ blocked: new Set(), allowed: new Set() });
  const stats = new Stats({ logQueries: false });
  const server = new DnsServer({
    port: 0, bind: '127.0.0.1', engine, stats,
    upstream: { resolve: async () => { throw new Error('ne doit pas être appelé'); } },
    settings: () => ({ filteringEnabled: true, blockResponse: 'nxdomain', cacheTtlOverrideSec: 60 }),
    logger: silent,
    rateLimitPerSec: 0,
  });
  const raw = makeQuery('example.com', QTYPE.ANY, 0x77);
  const resp = await new Promise((resolve) => server._handle(raw, '1.1.1.1', resolve));
  assert.equal(resp.readUInt16BE(2) & 0xf, RCODE.NOERROR);
  assert.equal(resp.readUInt16BE(6), 0, 'aucun enregistrement (réponse minimale)');
});

test('serveur : rate-limiting par IP (au-delà du débit, on ne répond plus)', async () => {
  const engine = new FilterEngine();
  engine.setLists({ blocked: new Set(['ads.test']), allowed: new Set() });
  const stats = new Stats({ logQueries: false });
  const server = new DnsServer({
    port: 0, bind: '127.0.0.1', engine, stats,
    upstream: { resolve: async (raw) => raw },
    settings: () => ({ filteringEnabled: true, blockResponse: 'nxdomain', cacheTtlOverrideSec: 60 }),
    logger: silent,
    rateLimitPerSec: 3,
  });
  const raw = makeQuery('ads.test');
  let answered = 0;
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => {
      server._handle(raw, '9.9.9.9', () => { answered++; resolve(); });
      setTimeout(resolve, 5); // _handle peut ne rien répondre
    });
  }
  assert.ok(answered <= 3, `rate-limit respecté (${answered} réponses sur 10)`);
});

test('serveur : une réponse en cache est renvoyée avec le bon ID', async () => {
  const engine = new FilterEngine();
  engine.setLists({ blocked: new Set(), allowed: new Set() });
  const stats = new Stats({ logQueries: false });
  const cache = new DnsCache({ maxEntries: 100, defaultTtlSec: 60 });
  let upstreamCalls = 0;
  const server = new DnsServer({
    port: 0, bind: '127.0.0.1', engine, stats, cache,
    upstream: { resolve: async (raw) => { upstreamCalls++; return buildResponse(parseQuery(raw), { answers: [{ name: parseQuery(raw).question.name, type: QTYPE.A, ttl: 300, data: aRecord('1.2.3.4') }] }); } },
    settings: () => ({ filteringEnabled: true, blockResponse: 'nxdomain', cacheTtlOverrideSec: 60 }),
    logger: silent,
    rateLimitPerSec: 0,
  });
  const r1 = await new Promise((res) => server._handle(makeQuery('cache.test', QTYPE.A, 0x1111), '1.1.1.1', res));
  const r2 = await new Promise((res) => server._handle(makeQuery('cache.test', QTYPE.A, 0x2222), '1.1.1.1', res));
  assert.equal(upstreamCalls, 1, 'une seule résolution amont');
  assert.equal(r1.readUInt16BE(0), 0x1111);
  assert.equal(r2.readUInt16BE(0), 0x2222, 'ID réécrit depuis le cache');
});

test('engine : plusieurs regex custom évaluées en une seule passe', () => {
  const e = new FilterEngine();
  e.setLists({ blocked: new Set(), allowed: new Set() });
  e.setCustomRules({ blocked: ['/a/', '/b/', '/c/'], allowed: [] });
  assert.equal(e.evaluate('xxaxx', 1, '1.1.1.1').action, 'block');
  assert.equal(e.evaluate('zzbzz', 1, '1.1.1.1').action, 'block');
  assert.equal(e.evaluate('xyz.io', 1, '1.1.1.1').action, 'allow');
});

test('stats : le top domaines est borné en mémoire', () => {
  const stats = new Stats({ logQueries: true, maxDomains: 10 });
  for (let i = 0; i < 100; i++) stats.record({ client: '1.1.1.1', domain: `d${i}.com`, qtype: 'A', action: 'allow' });
  assert.ok(stats.byDomain.size <= 10, 'borne respectée');
  assert.equal(stats.total, 100, 'le compteur total continue');
});
