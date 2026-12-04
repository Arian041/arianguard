// Smoke test de bout en bout : démarre Arianguard avec une config de test,
// sert la liste seed en local, envoie de vraies requêtes DNS en UDP et
// vérifie le blocage + l'autorisation + l'API du dashboard.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SMOKE_DIR = path.join(ROOT, 'data-smoke');
fs.rmSync(SMOKE_DIR, { recursive: true, force: true });

const seed = fs.readFileSync(path.join(ROOT, 'lists/seed-blocklist.txt'));
const staticServer = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(seed);
});
await new Promise((r) => staticServer.listen(8899, '127.0.0.1', r));

const smokeConfig = {
  dns: { port: 15353, bind: '127.0.0.1', upstreams: ['1.1.1.1', '8.8.8.8'], blockResponse: 'nxdomain', filteringEnabled: true, safeSearch: true },
  web: { port: 3080, bind: '127.0.0.1', tls: { enabled: false } },
  lists: { updateIntervalHours: 24, sources: [{ name: 'seed', url: 'http://127.0.0.1:8899/seed.txt', enabled: true }] },
  dataDir: 'data-smoke',
};
fs.mkdirSync(path.join(ROOT, 'config'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'config/smoke.json'), JSON.stringify(smokeConfig, null, 2));

const child = spawn(process.execPath, [path.join(ROOT, 'src/main.js')], {
  env: { ...process.env, ARIANGUARD_CONFIG: path.join(ROOT, 'config/smoke.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => process.stdout.write('[arianguard] ' + d));
child.stderr.on('data', (d) => process.stdout.write('[arianguard!] ' + d));

function dnsQuery(name, qtype = 1) {
  return new Promise((resolve, reject) => {
    const id = Math.floor(Math.random() * 0xffff);
    const buf = Buffer.alloc(512);
    buf.writeUInt16BE(id, 0);
    buf.writeUInt16BE(0x0100, 2);
    buf.writeUInt16BE(1, 4);
    let pos = 12;
    for (const label of name.split('.')) {
      buf[pos++] = label.length;
      buf.write(label, pos, 'latin1');
      pos += label.length;
    }
    buf[pos++] = 0;
    buf.writeUInt16BE(qtype, pos);
    buf.writeUInt16BE(1, pos + 2);
    const sock = dgram.createSocket('udp4');
    const timer = setTimeout(() => { sock.close(); reject(new Error('timeout DNS pour ' + name)); }, 5000);
    sock.once('message', (msg) => {
      clearTimeout(timer);
      sock.close();
      resolve({ id: msg.readUInt16BE(0), flags: msg.readUInt16BE(2), rcode: msg.readUInt16BE(2) & 0xf, ancount: msg.readUInt16BE(6) });
    });
    sock.send(buf.subarray(0, pos + 4), 15353, '127.0.0.1');
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  // Attendre que les listes soient téléchargées et le serveur prêt
  await sleep(4000);

  const results = [];
  const blocked = await dnsQuery('doubleclick.net');
  results.push(['doubleclick.net (liste) → NXDOMAIN attendu', blocked.rcode === 3 ? 'OK' : `ÉCHEC (rcode=${blocked.rcode})`]);

  const sub = await dnsQuery('ad.doubleclick.net');
  results.push(['ad.doubleclick.net (sous-domaine) → NXDOMAIN', sub.rcode === 3 ? 'OK' : `ÉCHEC (rcode=${sub.rcode})`]);

  const adg = await dnsQuery('ads.example.com');
  results.push(['ads.example.com (syntaxe AdGuard ||...^) → NXDOMAIN', adg.rcode === 3 ? 'OK' : `ÉCHEC (rcode=${adg.rcode})`]);

  const ss = await dnsQuery('www.google.com');
  results.push([`www.google.com (SafeSearch) → CNAME attendu (ancount=1)`, ss.ancount === 1 ? 'OK' : `ÉCHEC (ancount=${ss.ancount}, rcode=${ss.rcode})`]);

  const allowed = await dnsQuery('example.com');
  results.push([`example.com (autorisé) → NOERROR/SERVFAIL selon réseau amont`, [0, 2].includes(allowed.rcode) ? 'OK' : `ÉCHEC (rcode=${allowed.rcode})`]);

  // API dashboard : login avec le mot de passe généré
  const creds = fs.readFileSync(path.join(SMOKE_DIR, 'credentials.txt'), 'utf8');
  const pwd = creds.match(/Mot de passe : (.+)/)[1].trim();
  const login = await fetch('http://127.0.0.1:3080/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }),
  });
  const loginData = await login.json();
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  results.push([`API login (mot de passe généré) → 200 + csrf`, login.status === 200 && loginData.csrf ? 'OK' : `ÉCHEC (${login.status})`]);

  const ov = await fetch('http://127.0.0.1:3080/api/overview', { headers: { cookie } });
  const ovData = await ov.json();
  results.push([`API overview → ${ovData.total} requêtes, ${ovData.blocked} bloquées`, ov.status === 200 && ovData.total >= 4 ? 'OK' : `ÉCHEC`]);

  const unauth = await fetch('http://127.0.0.1:3080/api/overview');
  results.push([`API overview sans cookie → 401`, unauth.status === 401 ? 'OK' : `ÉCHEC (${unauth.status})`]);

  console.log('\n=== RÉSULTATS SMOKE TEST ===');
  let failed = 0;
  for (const [label, status] of results) {
    console.log(`${status === 'OK' ? '✔' : '✘'} ${label} : ${status}`);
    if (status !== 'OK') failed++;
  }
  console.log(failed === 0 ? '\n🎉 SMOKE TEST : TOUT PASSE' : `\n${failed} échec(s)`);
  process.exitCode = failed === 0 ? 0 : 1;
} catch (err) {
  console.error('Smoke test interrompu :', err.message);
  process.exitCode = 1;
} finally {
  child.kill('SIGTERM');
  staticServer.close();
  setTimeout(() => process.exit(process.exitCode || 0), 500);
}
