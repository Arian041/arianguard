import test from 'node:test';
import assert from 'node:assert/strict';
import { FilterEngine } from '../src/filter/engine.js';
import { serviceMatch, SERVICES } from '../src/filter/services.js';
import { compileRewrites } from '../src/filter/rewrites.js';
import { DnsCache } from '../src/dns/cache.js';
import { DnsServer } from '../src/dns/server.js';
import { parseQuery, encodeName, buildResponse, QTYPE, aRecord } from '../src/dns/codec.js';

const silent = { info() {}, warn() {}, error() {}, debug() {} };

function makeQuery(name, qtype = QTYPE.A, id = 0x1234) {
  const buf = Buffer.alloc(512);
  buf.writeUInt16BE(id, 0);
  buf.writeUInt16BE(0x0100, 2);
  buf.writeUInt16BE(1, 4);
  let pos = encodeName(name, buf, 12);
  buf.writeUInt16BE(qtype, pos);
  buf.writeUInt16BE(1, pos + 2);
  return buf.subarray(0, pos + 4);
}

function makeEngine() {
  const e = new FilterEngine();
  e.setLists({ blocked: new Set(['ads.example.com']), allowed: new Set() });
  e.setCustomRules({ blocked: [], allowed: [] });
  return e;
}

test('services bloqués : youtube bloque youtube.com et googlevideo.com', () => {
  assert.equal(serviceMatch('www.youtube.com', ['youtube']), 'youtube');
  assert.equal(serviceMatch('googlevideo.com', ['youtube']), 'youtube');
  assert.equal(serviceMatch('example.com', ['youtube']), null);
  assert.ok(Object.keys(SERVICES).length >= 10, 'au moins 10 services prédéfinis');
});

test('engine : service bloqué globalement', () => {
  const e = makeEngine();
  e.setBlockedServices(['tiktok']);
  assert.equal(e.evaluate('www.tiktok.com', 1, '1.1.1.1').action, 'block');
  assert.equal(e.evaluate('www.tiktok.com', 1, '1.1.1.1').reason.includes('tiktok'), true);
  assert.equal(e.evaluate('example.com', 1, '1.1.1.1').action, 'allow');
});

test('engine : service bloqué par client uniquement', () => {
  const e = makeEngine();
  e.setClients([{ ip: '192.168.1.50', name: 'Tel ado', blocked: [], allowed: [], services: ['youtube'] }]);
  assert.equal(e.evaluate('youtube.com', 1, '192.168.1.50').action, 'block');
  assert.equal(e.evaluate('youtube.com', 1, '192.168.1.51').action, 'allow');
});

test('rewrites : réponse A fixe prioritaire sur les listes', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['nas.local']), allowed: new Set() });
  e.setRewrites([{ id: '1', domain: 'nas.local', type: 'A', value: '192.168.1.20' }]);
  const d = e.evaluate('nas.local', 1, '1.1.1.1');
  assert.equal(d.action, 'rewrite');
  assert.equal(d.answer.value, '192.168.1.20');
});

test('rewrites : wildcard *.local', () => {
  const rw = compileRewrites([{ id: '2', domain: '*.lan', type: 'A', value: '10.0.0.1' }]);
  assert.ok(rw.match('nas.lan'));
  assert.equal(rw.match('nas.lan').value, '10.0.0.1');
  assert.equal(rw.match('example.com'), null);
});

test('serveur : une requête rewrite A retourne la bonne IP', async () => {
  const e = makeEngine();
  e.setRewrites([{ id: '1', domain: 'nas.local', type: 'A', value: '192.168.1.20' }]);
  const server = new DnsServer({
    port: 0, bind: '127.0.0.1', engine: e, stats: { record() {} },
    upstream: { resolve: async () => { throw new Error('ne doit pas être appelé'); } },
    settings: () => ({ filteringEnabled: true, blockResponse: 'nxdomain', cacheTtlOverrideSec: 60 }),
    logger: silent, rateLimitPerSec: 0,
  });
  const resp = await new Promise((res) => server._handle(makeQuery('nas.local'), '1.1.1.1', res));
  assert.equal(resp.readUInt16BE(6), 1, 'ANCOUNT=1');
  // dernier octet de l'IP en fin de réponse
  assert.equal(resp[resp.length - 1], 20);
  assert.equal(resp[resp.length - 4], 192);
});

test('serveur : blocage "zero" avec IP personnalisée', async () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['ads.example.com']), allowed: new Set() });
  const server = new DnsServer({
    port: 0, bind: '127.0.0.1', engine: e, stats: { record() {} },
    upstream: { resolve: async (r) => r },
    settings: () => ({ filteringEnabled: true, blockResponse: 'zero', blockIp: '192.168.1.99', cacheTtlOverrideSec: 60 }),
    logger: silent, rateLimitPerSec: 0,
  });
  const resp = await new Promise((res) => server._handle(makeQuery('ads.example.com'), '1.1.1.1', res));
  assert.equal(resp[resp.length - 1], 99, 'dernier octet = IP de blocage perso');
});

test('cache : getStale retourne une entrée expirée (serve-stale)', () => {
  const cache = new DnsCache({ maxEntries: 10, defaultTtlSec: 0 });
  const q = parseQuery(makeQuery('x.com'));
  const resp = buildResponse(q, { answers: [{ name: 'x.com', type: QTYPE.A, ttl: 0, data: aRecord('1.2.3.4') }] });
  cache.map.set(DnsCache.key(q), { response: resp, expiresAt: Date.now() - 1000 });
  assert.equal(cache.get(DnsCache.key(q)), null, 'expirée → pas de hit normal');
  assert.ok(cache.getStale(DnsCache.key(q)), 'mais dispo en stale');
});

test('serveur : serve-stale quand l\'amont est down', async () => {
  const e = makeEngine();
  const cache = new DnsCache({ maxEntries: 10, defaultTtlSec: 60 });
  const q = parseQuery(makeQuery('stale.test'));
  cache.map.set(DnsCache.key(q), { response: buildResponse(q, { answers: [{ name: 'stale.test', type: QTYPE.A, ttl: 0, data: aRecord('9.9.9.9') }] }), expiresAt: Date.now() - 5000 });
  const server = new DnsServer({
    port: 0, bind: '127.0.0.1', engine: e, stats: { record() {} }, cache,
    upstream: { resolve: async () => { throw new Error('all upstreams down'); } },
    settings: () => ({ filteringEnabled: true, blockResponse: 'nxdomain', cacheTtlOverrideSec: 60 }),
    logger: silent, rateLimitPerSec: 0,
  });
  const resp = await new Promise((res) => server._handle(makeQuery('stale.test', QTYPE.A, 0x777), '1.1.1.1', res));
  assert.equal(resp.readUInt16BE(0), 0x777);
  assert.equal(resp.readUInt16BE(6), 1, 'réponse stale servie malgré l\'amont down');
  assert.equal(resp[resp.length - 1], 9);
});
