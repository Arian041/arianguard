import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeName, decodeName, parseQuery, buildResponse, RCODE, QTYPE, aRecord, aaaaRecord } from '../src/dns/codec.js';

function makeQuery(name, qtype = QTYPE.A, id = 0x1234) {
  const buf = Buffer.alloc(512);
  buf.writeUInt16BE(id, 0);
  buf.writeUInt16BE(0x0100, 2); // RD=1
  buf.writeUInt16BE(1, 4);
  let pos = encodeName(name, buf, 12);
  buf.writeUInt16BE(qtype, pos);
  buf.writeUInt16BE(1, pos + 2);
  return buf.subarray(0, pos + 4);
}

test('encode/decode de nom : aller-retour', () => {
  const buf = Buffer.alloc(64);
  const end = encodeName('www.Example.COM', buf, 0);
  const { name, offset } = decodeName(buf, 0);
  assert.equal(name, 'www.example.com');
  assert.equal(offset, end);
});

test('decodeName gère les pointeurs de compression', () => {
  const buf = Buffer.alloc(64);
  encodeName('ads.example.com', buf, 0); // nom à l'offset 0
  buf[20] = 0xc0; buf[21] = 0x00; // pointeur vers offset 0
  const { name } = decodeName(buf, 20);
  assert.equal(name, 'ads.example.com');
});

test('parseQuery extrait la question', () => {
  const q = parseQuery(makeQuery('doubleclick.net', QTYPE.A, 0xabcd));
  assert.equal(q.id, 0xabcd);
  assert.equal(q.question.name, 'doubleclick.net');
  assert.equal(q.question.qtype, QTYPE.A);
  assert.equal(q.rd, 1);
});

test('buildResponse NXDOMAIN conserve la question et le RD', () => {
  const q = parseQuery(makeQuery('ads.test', QTYPE.A, 0x42));
  const resp = buildResponse(q, { rcode: RCODE.NXDOMAIN });
  assert.equal(resp.readUInt16BE(0), 0x42);
  const flags = resp.readUInt16BE(2);
  assert.equal((flags >> 15) & 1, 1, 'QR=1');
  assert.equal((flags >> 8) & 1, 1, 'RD recopié');
  assert.equal(flags & 0xf, RCODE.NXDOMAIN);
  assert.equal(resp.readUInt16BE(6), 0, 'ANCOUNT=0');
  const parsed = decodeName(resp, 12);
  assert.equal(parsed.name, 'ads.test');
});

test('buildResponse avec réponse A 0.0.0.0', () => {
  const q = parseQuery(makeQuery('ads.test', QTYPE.A));
  const resp = buildResponse(q, { answers: [{ name: 'ads.test', type: QTYPE.A, ttl: 60, data: aRecord('0.0.0.0') }] });
  assert.equal(resp.readUInt16BE(6), 1, 'ANCOUNT=1');
  assert.equal((resp.readUInt16BE(2) & 0xf), RCODE.NOERROR);
});

test('aRecord / aaaaRecord produisent la bonne taille', () => {
  assert.equal(aRecord('0.0.0.0').length, 4);
  assert.equal(aaaaRecord('::').length, 16);
  assert.throws(() => aRecord('999.1.1.1'));
});
