// Comparatif de performance : Arianguard vs AdGuard Home, même machine.
// Démarre Arianguard (port 15354, liste seed locale), suppose AdGuard Home
// déjà lancé (port 15357), puis benchmarque les deux avec la même méthode.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SMOKE = path.join(ROOT, 'data-cmp');
fs.rmSync(SMOKE, { recursive: true, force: true });

const seed = fs.readFileSync(path.join(ROOT, 'lists/seed-blocklist.txt'));
const staticServer = http.createServer((req, res) => { res.writeHead(200); res.end(seed); });
await new Promise((r) => staticServer.listen(0, '127.0.0.1', r));
const seedPort = staticServer.address().port;

const cfg = {
  dns: { port: 15354, bind: '127.0.0.1', upstreams: ['1.1.1.1'], rateLimitPerSec: 0 },
  web: { port: 3084, bind: '127.0.0.1' },
  lists: { sources: [{ name: 'seed', url: `http://127.0.0.1:${seedPort}/seed.txt`, enabled: true }] },
  dataDir: 'data-cmp',
};
fs.writeFileSync(path.join(ROOT, 'config/cmp.json'), JSON.stringify(cfg));

const child = spawn(process.execPath, [path.join(ROOT, 'src/main.js')], {
  env: { ...process.env, ARIANGUARD_CONFIG: path.join(ROOT, 'config/cmp.json') },
  stdio: 'ignore',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(4000);

const { execFileSync } = await import('node:child_process');
function benchPort(port, label) {
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/bench-port.mjs'), String(port), label, 'doubleclick.net', 'bench-cache.example.org'], { encoding: 'utf8' });
  console.log(out);
}

try {
  benchPort(15354, '🛡️ ARIANGUARD (Node.js)');
  benchPort(15357, '🏠 ADGUARD HOME (Go, binaire officiel v0.107.71)');
} finally {
  child.kill('SIGTERM');
  staticServer.close();
  fs.rmSync(SMOKE, { recursive: true, force: true });
  fs.rmSync(path.join(ROOT, 'config/cmp.json'), { force: true });
  setTimeout(() => process.exit(0), 300);
}
