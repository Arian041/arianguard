// Benchmark : mesure le débit (requêtes/s) d'Arianguard selon le type de
// requête — domaine bloqué (décision locale), domaine en cache, domaine
// nécessitant l'amont. Démarre une instance de test automatiquement.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SMOKE_DIR = path.join(ROOT, 'data-bench');
fs.rmSync(SMOKE_DIR, { recursive: true, force: true });

const seed = fs.readFileSync(path.join(ROOT, 'lists/seed-blocklist.txt'));
const staticServer = http.createServer((req, res) => { res.writeHead(200); res.end(seed); });
await new Promise((r) => staticServer.listen(8898, '127.0.0.1', r));

const cfg = {
  dns: { port: 15354, bind: '127.0.0.1', upstreams: ['1.1.1.1'], blockResponse: 'nxdomain', filteringEnabled: true, safeSearch: false, rateLimitPerSec: 0 },
  web: { port: 3081, bind: '127.0.0.1', tls: { enabled: false } },
  lists: { updateIntervalHours: 24, sources: [{ name: 'seed', url: 'http://127.0.0.1:8898/seed.txt', enabled: true }] },
  dataDir: 'data-bench',
};
fs.writeFileSync(path.join(ROOT, 'config/bench.json'), JSON.stringify(cfg));

const child = spawn(process.execPath, [path.join(ROOT, 'src/main.js')], {
  env: { ...process.env, ARIANGUARD_CONFIG: path.join(ROOT, 'config/bench.json') },
  stdio: ['ignore', 'ignore', 'ignore'],
});

function makeQuery(name, id) {
  const buf = Buffer.alloc(512);
  buf.writeUInt16BE(id, 0);
  buf.writeUInt16BE(0x0100, 2);
  buf.writeUInt16BE(1, 4);
  let pos = 12;
  for (const label of name.split('.')) { buf[pos++] = label.length; buf.write(label, pos, 'latin1'); pos += label.length; }
  buf[pos++] = 0;
  buf.writeUInt16BE(1, pos);
  buf.writeUInt16BE(1, pos + 2);
  return buf.subarray(0, pos + 4);
}

async function bench(sock, label, nameOrFn, n, wave = 200) {
  // Vagues pipelinées de `wave` requêtes (évite de saturer les buffers UDP)
  let received = 0;
  let expected = 0;
  const start = performance.now();
  for (let base = 0; base < n; base += wave) {
    const count = Math.min(wave, n - base);
    expected += count;
    const done = new Promise((resolve) => {
      const onMsg = () => { received++; if (received >= expected) { sock.off('message', onMsg); resolve(); } };
      sock.on('message', onMsg);
      setTimeout(() => { sock.off('message', onMsg); resolve(); }, 8000);
    });
    for (let i = 0; i < count; i++) {
      const name = typeof nameOrFn === 'function' ? nameOrFn(base + i) : nameOrFn;
      sock.send(makeQuery(name, 1000 + base + i), 15354, '127.0.0.1');
    }
    await done;
  }
  const dur = (performance.now() - start) / 1000;
  console.log(`${label.padEnd(48)} ${Math.round(n / dur).toLocaleString('fr-FR')} req/s  (${received}/${n} répondues en ${dur.toFixed(2)}s)`);
  return n / dur;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await sleep(4000);
  const sock = dgram.createSocket('udp4');
  // Chauffe le cache pour le domaine "autorisé en cache"
  await new Promise((resolve) => {
    sock.once('message', resolve);
    sock.send(makeQuery('cache-bench-1.example.org', 1), 15354, '127.0.0.1');
  });
  await sleep(300);
  console.log('=== BENCHMARK Arianguard (UDP pipeliné, 1 client) ===\n');
  await bench(sock, 'Domaine bloqué (décision locale, NXDOMAIN)', 'doubleclick.net', 5000);
  await bench(sock, 'Domaine autorisé EN CACHE (TTL respecté)', 'cache-bench-1.example.org', 20000);
  await bench(sock, 'Domaines uniques (chaque fois l\'amont 1.1.1.1)', (i) => `uncached-${i}.example.org`, 200);
  sock.close();
} finally {
  child.kill('SIGTERM');
  staticServer.close();
  fs.rmSync(SMOKE_DIR, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, 'config/bench.json'), { force: true });
  setTimeout(() => process.exit(0), 500);
}
