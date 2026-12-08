import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { UpstreamResolver } from '../src/dns/upstream.js';
import { parseQuery, buildResponse, encodeName, QTYPE, aRecord } from '../src/dns/codec.js';

const silent = { info() {}, warn() {}, error() {}, debug() {} };

function makeQuery(name, id = 0x4242) {
  const buf = Buffer.alloc(512);
  buf.writeUInt16BE(id, 0);
  buf.writeUInt16BE(0x0100, 2);
  buf.writeUInt16BE(1, 4);
  let pos = encodeName(name, buf, 12);
  buf.writeUInt16BE(QTYPE.A, pos);
  buf.writeUInt16BE(1, pos + 2);
  return buf.subarray(0, pos + 4);
}

test('DoH : upstream https:// fait un POST binaire et retourne la réponse validée', async () => {
  // Faux serveur DoH local : répond avec un A record 1.2.3.4
  const server = http.createServer((req, res) => {
    assert.equal(req.headers['content-type'], 'application/dns-message');
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const query = parseQuery(Buffer.concat(chunks));
      const resp = buildResponse(query, { answers: [{ name: query.question.name, type: QTYPE.A, ttl: 300, data: aRecord('1.2.3.4') }] });
      res.writeHead(200, { 'content-type': 'application/dns-message' });
      res.end(resp);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const up = new UpstreamResolver([`http://127.0.0.1:${port}/dns-query`], 3000, silent);
  // Note : le test local est en http (pas https) — fetch accepte; en prod c'est du TLS.
  const resp = await up.resolve(makeQuery('test.example.com'));
  assert.equal(resp.readUInt16BE(0), 0x4242);
  assert.equal(resp.readUInt16BE(6), 1, 'ANCOUNT=1');
  assert.equal(resp[resp.length - 1], 4, 'dernier octet de 1.2.3.4');
  assert.ok(up.status()[`http://127.0.0.1:${port}/dns-query`].ok, 'santé OK');
  server.close();
});

test('DoH : 0x20 — une réponse avec une casse différente est rejetée', async () => {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks);
      const query = parseQuery(raw);
      const resp = buildResponse(query, { answers: [{ name: query.question.name, type: QTYPE.A, ttl: 60, data: aRecord('1.1.1.1') }] });
      // Corrompt la casse d'une lettre du QNAME dans la réponse
      resp[13] = resp[13] ^ 0x20;
      res.writeHead(200, { 'content-type': 'application/dns-message' });
      res.end(resp);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const up = new UpstreamResolver([`http://127.0.0.1:${port}/dns-query`], 3000, silent);
  // Tous les upstreams échouent → SERVFAIL
  const resp = await up.resolve(makeQuery('test.example.com'));
  assert.equal(resp.readUInt16BE(2) & 0xf, 2, 'SERVFAIL attendu (0x20 non conforme rejeté)');
  assert.equal(up.status()[`http://127.0.0.1:${port}/dns-query`].ok, false);
  server.close();
});

test('classification des upstreams', async () => {
  const { UpstreamResolver: U } = await import('../src/dns/upstream.js');
  const up = new U(['1.1.1.1', 'https://dns.google/dns-query', 'tls://9.9.9.9', '8.8.8.8:853'], 1000, silent);
  assert.ok(up.upstreams.includes('https://dns.google/dns-query'));
});
