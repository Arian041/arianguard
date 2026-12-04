import test from 'node:test';
import assert from 'node:assert/strict';
import { parseListLine, parseList, normalizeDomain } from '../src/filter/lists.js';

test('parseListLine : format hosts', () => {
  assert.deepEqual(parseListLine('0.0.0.0 ads.example.com'), { domain: 'ads.example.com', allow: false });
  assert.deepEqual(parseListLine('127.0.0.1 tracker.example.com # commentaire'), { domain: 'tracker.example.com', allow: false });
  assert.deepEqual(parseListLine(':: pub.example.com'), { domain: 'pub.example.com', allow: false });
});

test('parseListLine : syntaxe AdGuard', () => {
  assert.deepEqual(parseListLine('||doubleclick.net^'), { domain: 'doubleclick.net', allow: false });
  assert.deepEqual(parseListLine('||ads.example.com^$important'), { domain: 'ads.example.com', allow: false });
  assert.deepEqual(parseListLine('@@||cdn.example.net^'), { domain: 'cdn.example.net', allow: true });
});

test('parseListLine : domaine nu, wildcard, commentaires', () => {
  assert.deepEqual(parseListLine('telemetry.example.org'), { domain: 'telemetry.example.org', allow: false });
  assert.deepEqual(parseListLine('*.wild.example.com'), { domain: '*.wild.example.com', allow: false });
  assert.equal(parseListLine('# commentaire'), null);
  assert.equal(parseListLine('! autre commentaire'), null);
  assert.equal(parseListLine(''), null);
  assert.equal(parseListLine('pas un domaine'), null);
});

test('normalizeDomain nettoie la ponctuation', () => {
  assert.equal(normalizeDomain('..Example.COM..'), 'example.com');
  assert.equal(normalizeDomain('localhost'), null);
  assert.equal(normalizeDomain(''), null);
});

test('parseList agrège block/allow', () => {
  const { blocked, allowed } = parseList([
    '0.0.0.0 ads.test',
    '||tracker.test^',
    '@@||ok.test^',
    'plain.test',
    '# rien',
  ].join('\n'));
  assert.ok(blocked.has('ads.test'));
  assert.ok(blocked.has('tracker.test'));
  assert.ok(blocked.has('plain.test'));
  assert.ok(allowed.has('ok.test'));
  assert.equal(blocked.size, 3);
});
