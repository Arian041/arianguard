// Test du .exe packagé : démarre dist/arianguard.exe avec un dossier home
// temporaire, vérifie DNS + dashboard (assets embarqués) + API.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = path.join(ROOT, 'dist/arianguard.exe');
const HOME = path.join(ROOT, 'data-exe-test');
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(path.join(HOME, 'config'), { recursive: true });

if (!fs.existsSync(EXE)) { console.error('❌ dist/arianguard.exe absent — lancer scripts/build-exe.mjs'); process.exit(1); }

// Sert la liste seed en local pour un test rapide et déterministe
const seed = fs.readFileSync(path.join(ROOT, 'lists/seed-blocklist.txt'));
const staticServer = http.createServer((req, res) => { res.writeHead(200); res.end(seed); });
await new Promise((r) => staticServer.listen(8897, '127.0.0.1', r));

fs.writeFileSync(path.join(HOME, 'config/config.json'), JSON.stringify({
  dns: { port: 15355, bind: '127.0.0.1', upstreams: ['1.1.1.1'], rateLimitPerSec: 0 },
  web: { port: 3082, bind: '127.0.0.1' },
  lists: { sources: [{ name: 'seed', url: 'http://127.0.0.1:8897/seed.txt', enabled: true }] },
}));

const child = spawn(EXE, [], { env: { ...process.env, ARIANGUARD_HOME: HOME } });
child.stdout.on('data', (d) => process.stdout.write('[exe] ' + d));
child.stderr.on('data', (d) => process.stdout.write('[exe!] ' + d));

function dnsQuery(name) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.alloc(512);
    buf.writeUInt16BE(0x99, 0);
    buf.writeUInt16BE(0x0100, 2);
    buf.writeUInt16BE(1, 4);
    let pos = 12;
    for (const l of name.split('.')) { buf[pos++] = l.length; buf.write(l, pos, 'latin1'); pos += l.length; }
    buf[pos++] = 0; buf.writeUInt16BE(1, pos); buf.writeUInt16BE(1, pos + 2);
    const sock = dgram.createSocket('udp4');
    const t = setTimeout(() => reject(new Error('timeout ' + name)), 5000);
    sock.once('message', (m) => { clearTimeout(t); sock.close(); resolve(m.readUInt16BE(2) & 0xf); });
    sock.send(buf.subarray(0, pos + 4), 15355, '127.0.0.1');
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
try {
  await sleep(4000);
  const rcodeBlocked = await dnsQuery('doubleclick.net');
  results.push(['DNS via .exe : doubleclick.net bloqué (NXDOMAIN=3)', rcodeBlocked === 3 ? 'OK' : `ÉCHEC rcode=${rcodeBlocked}`]);

  const home = await fetch('http://127.0.0.1:3082/');
  const homeHtml = await home.text();
  results.push(['Dashboard embarqué : GET / → HTML', home.status === 200 && homeHtml.includes('Arianguard') ? 'OK' : `ÉCHEC ${home.status}`]);

  const js = await fetch('http://127.0.0.1:3082/app.js');
  const jsText = await js.text();
  results.push(['Dashboard embarqué : GET /app.js (~18 Ko)', js.status === 200 && jsText.length > 10000 ? 'OK' : `ÉCHEC ${js.status}`]);

  const css = await fetch('http://127.0.0.1:3082/style.css', { headers: { 'accept-encoding': 'gzip' } });
  results.push(['GET /style.css compressé (gzip)', css.headers.get('content-encoding') === 'gzip' ? 'OK' : `ÉCHEC (${css.headers.get('content-encoding')})`]);

  const etagRes = await fetch('http://127.0.0.1:3082/app.js');
  const etag = etagRes.headers.get('etag');
  const notMod = await fetch('http://127.0.0.1:3082/app.js', { headers: { 'if-none-match': etag } });
  results.push(['ETag / 304 If-None-Match', notMod.status === 304 ? 'OK' : `ÉCHEC ${notMod.status}`]);

  const unauth = await fetch('http://127.0.0.1:3082/api/overview');
  results.push(['API protégée sans session → 401', unauth.status === 401 ? 'OK' : `ÉCHEC ${unauth.status}`]);

  const creds = fs.readFileSync(path.join(HOME, 'data/credentials.txt'), 'utf8');
  const pwd = creds.match(/Mot de passe : (.+)/)[1].trim();
  const login = await fetch('http://127.0.0.1:3082/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }),
  });
  results.push(['Login API via .exe', login.status === 200 ? 'OK' : `ÉCHEC ${login.status}`]);

  console.log('\n=== TEST DU .EXE ===');
  let failed = 0;
  for (const [label, s] of results) { console.log(`${s === 'OK' ? '✔' : '✘'} ${label} : ${s}`); if (s !== 'OK') failed++; }
  console.log(failed === 0 ? '\n🎉 .EXE FONCTIONNEL' : `\n${failed} échec(s)`);
  process.exitCode = failed ? 1 : 0;
} catch (e) {
  console.error('Test interrompu :', e.message);
  process.exitCode = 1;
} finally {
  child.kill();
  staticServer.close();
  setTimeout(() => process.exit(process.exitCode || 0), 500);
}
