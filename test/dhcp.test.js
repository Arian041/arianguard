import test from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { parseDhcp, buildDhcpReply, DhcpServer } from '../src/dhcp/server.js';

const silent = { info() {}, warn() {}, error() {}, debug() {} };

function makeDiscover(mac = 'aabbccddeeff', xid = 0x1111) {
  const buf = Buffer.alloc(300);
  buf[0] = 1; buf[1] = 1; buf[2] = 6; // BOOTREQUEST, ethernet, hlen 6
  buf.writeUInt32BE(xid, 4);
  buf.writeUInt16BE(0x8000, 10); // broadcast flag
  Buffer.from(mac, 'hex').copy(buf, 28);
  buf.writeUInt32BE(0x63825363, 236);
  // options: 53=1 (DISCOVER), 12=hostname, 255=end
  let p = 240;
  buf[p++] = 53; buf[p++] = 1; buf[p++] = 1;
  const hn = Buffer.from('tel-ado');
  buf[p++] = 12; buf[p++] = hn.length; hn.copy(buf, p); p += hn.length;
  buf[p++] = 255;
  return buf.subarray(0, p);
}

test('DHCP : parse DISCOVER', () => {
  const d = parseDhcp(makeDiscover());
  assert.equal(d.op, 1);
  assert.equal(d.msgType, 1);
  assert.equal(d.chaddr, 'aabbccddeeff');
  assert.equal(d.hostname, 'tel-ado');
  assert.equal(d.xid, 0x1111);
});

test('DHCP : buildDhcpReply produit un OFFER valide', () => {
  const req = parseDhcp(makeDiscover());
  const reply = buildDhcpReply(req, {
    msgType: 2, yiaddr: '192.168.1.50', serverId: '192.168.1.10',
    netmask: '255.255.255.0', router: '192.168.1.1', dnsServers: ['192.168.1.10'], leaseSeconds: 3600,
  });
  const parsed = parseDhcp(reply);
  assert.equal(parsed.op, 2);
  assert.equal(parsed.msgType, 2);
  assert.equal(parsed.yiaddr, '192.168.1.50');
  assert.equal(parsed.serverId, '192.168.1.10');
  assert.ok(reply.includes(Buffer.from([6, 4, 192, 168, 1, 10])), 'option DNS = IP du serveur');
});

test('DHCP : serveur de bout en bout (DISCOVER → OFFER avec IP + DNS = lui-même)', async () => {
  const dhcp = new DhcpServer({
    rangeStart: '192.168.50.100', rangeEnd: '192.168.50.200',
    gateway: '192.168.50.1', netmask: '255.255.255.0', leaseSeconds: 3600,
    serverIp: '192.168.50.1', logger: silent,
  });
  // On écoute sur un port de test au lieu de 68 (privilégié)
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise((r, j) => { sock.once('error', j); sock.bind(16768, '127.0.0.1', r); });
  sock.setBroadcast(true);
  dhcp.sock = sock;
  dhcp.running = true;
  sock.on('message', (msg, rinfo) => dhcp._handle(msg, rinfo));

  const client = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  await new Promise((r) => client.bind(0, '127.0.0.1', r));
  const clientPort = client.address().port;
  // En test, on remplace l'envoi broadcast par un unicast vers le client
  dhcp._send = (reply) => sock.send(reply, clientPort, '127.0.0.1');
  const offer = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('pas d\'OFFER')), 3000);
    client.once('message', (msg) => { clearTimeout(t); resolve(parseDhcp(msg)); });
    client.send(makeDiscover(), 16768, '127.0.0.1');
  });
  assert.equal(offer.msgType, 2, 'OFFER reçu');
  assert.equal(offer.yiaddr, '192.168.50.100', 'première IP de la plage');
  assert.equal(offer.serverId, '192.168.50.1');
  client.close();
  sock.close();
});
