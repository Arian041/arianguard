// Benchmarks génériques : mesure le débit UDP d'un serveur DNS sur un port donné.
// Usage : node scripts/bench-port.mjs <port> <label> [blockedDomain] [cachedDomain]
import dgram from 'node:dgram';

const port = Number(process.argv[2] || 15353);
const label = process.argv[3] || `port ${port}`;
const blocked = process.argv[4] || 'doubleclick.net';
const cached = process.argv[5] || 'bench-cache.example.org';

function makeQuery(name, id) {
  const buf = Buffer.alloc(512);
  buf.writeUInt16BE(id, 0);
  buf.writeUInt16BE(0x0100, 2);
  buf.writeUInt16BE(1, 4);
  let pos = 12;
  for (const l of name.split('.')) { buf[pos++] = l.length; buf.write(l, pos, 'latin1'); pos += l.length; }
  buf[pos++] = 0;
  buf.writeUInt16BE(1, pos);
  buf.writeUInt16BE(1, pos + 2);
  return buf.subarray(0, pos + 4);
}

async function bench(sock, nameOrFn, n, wave = 200) {
  let received = 0, expected = 0;
  const start = performance.now();
  for (let base = 0; base < n; base += wave) {
    const count = Math.min(wave, n - base);
    expected += count;
    const done = new Promise((resolve) => {
      const onMsg = () => { received++; if (received >= expected) { sock.off('message', onMsg); resolve(); } };
      sock.on('message', onMsg);
      setTimeout(() => { sock.off('message', onMsg); resolve(); }, 10000);
    });
    for (let i = 0; i < count; i++) {
      const name = typeof nameOrFn === 'function' ? nameOrFn(base + i) : nameOrFn;
      sock.send(makeQuery(name, 1000 + base + i), port, '127.0.0.1');
    }
    await done;
  }
  const dur = (performance.now() - start) / 1000;
  return { qps: n / dur, received, n, dur };
}

const sock = dgram.createSocket('udp4');
// Chauffe le cache du domaine "cached"
await new Promise((resolve) => {
  sock.once('message', resolve);
  setTimeout(resolve, 3000);
  sock.send(makeQuery(cached, 1), port, '127.0.0.1');
});
await new Promise((r) => setTimeout(r, 500));

console.log(`\n=== ${label} (port ${port}) ===`);
const r1 = await bench(sock, blocked, 5000);
console.log(`bloqué (local)      : ${Math.round(r1.qps).toLocaleString('fr-FR')} req/s (${r1.received}/${r1.n})`);
const r2 = await bench(sock, cached, 20000);
console.log(`en cache            : ${Math.round(r2.qps).toLocaleString('fr-FR')} req/s (${r2.received}/${r2.n})`);
const r3 = await bench(sock, (i) => `unc-${Date.now()}-${i}.example.org`, 200);
console.log(`unique (via amont)  : ${Math.round(r3.qps).toLocaleString('fr-FR')} req/s (${r3.received}/${r3.n})`);
sock.close();
process.exit(0);
