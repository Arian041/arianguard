import test from 'node:test';
import assert from 'node:assert/strict';
import { FilterEngine } from '../src/filter/engine.js';
import { SAFE_SEARCH_MAP } from '../src/filter/safesearch.js';

function makeEngine() {
  const e = new FilterEngine();
  e.setLists({
    blocked: new Set(['doubleclick.net', 'ads.example.com', '*.wild.example.org']),
    allowed: new Set(['ads.example.com']), // sera surchargé par les règles custom ci-dessous
  });
  return e;
}

test('bloque un domaine exact de liste', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['doubleclick.net']), allowed: new Set() });
  assert.equal(e.evaluate('doubleclick.net', 1, '1.2.3.4').action, 'block');
});

test('bloque les sous-domaines d\'une entrée de liste', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['doubleclick.net']), allowed: new Set() });
  assert.equal(e.evaluate('ad.doubleclick.net', 1, '1.2.3.4').action, 'block');
});

test('autorise un domaine non listé', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['doubleclick.net']), allowed: new Set() });
  assert.equal(e.evaluate('example.com', 1, '1.2.3.4').action, 'allow');
});

test('l\'allowlist personnalisée prime sur la liste de blocage', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['ads.example.com']), allowed: new Set() });
  e.setCustomRules({ blocked: [], allowed: [{ pattern: 'ads.example.com' }] });
  assert.equal(e.evaluate('ads.example.com', 1, '1.2.3.4').action, 'allow');
});

test('règle personnalisée wildcard et regex', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(), allowed: new Set() });
  e.setCustomRules({ blocked: [{ pattern: '*.social.example' }, { pattern: '/^track[0-9]+\\.evil\\.com$/' }], allowed: [] });
  assert.equal(e.evaluate('anything.social.example', 1, '1.1.1.1').action, 'block');
  assert.equal(e.evaluate('track42.evil.com', 1, '1.1.1.1').action, 'block');
  assert.equal(e.evaluate('tracker.evil.com', 1, '1.1.1.1').action, 'allow');
});

test('règles client : allow prioritaire puis block', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['doubleclick.net']), allowed: new Set() });
  e.setCustomRules({ blocked: [], allowed: [] });
  e.setClients([{ ip: '192.168.1.10', name: 'TV', blocked: ['tiktok.com'], allowed: ['doubleclick.net'] }]);
  assert.equal(e.evaluate('doubleclick.net', 1, '192.168.1.10').action, 'allow');
  assert.equal(e.evaluate('tiktok.com', 1, '192.168.1.10').action, 'block');
  // un autre client n'est pas concerné par la règle client
  assert.equal(e.evaluate('tiktok.com', 1, '192.168.1.11').action, 'allow');
});

test('wildcard de liste (*.wild.example.org)', () => {
  const e = makeEngine();
  e.setLists({ blocked: new Set(['*.wild.example.org']), allowed: new Set() });
  assert.equal(e.evaluate('a.wild.example.org', 1, '1.1.1.1').action, 'block');
  assert.equal(e.evaluate('wild.example.org', 1, '1.1.1.1').action, 'allow');
});

test('safeSearch cible les bons domaines', () => {
  const e = makeEngine();
  assert.equal(e.safeSearchTarget('www.google.com', SAFE_SEARCH_MAP), 'forcesafesearch.google.com');
  assert.equal(e.safeSearchTarget('google.fr', SAFE_SEARCH_MAP), 'forcesafesearch.google.com');
  assert.equal(e.safeSearchTarget('example.com', SAFE_SEARCH_MAP), null);
});
