// Serveur DHCPv4 minimal mais complet (DISCOVER/OFFER/REQUEST/ACK/NAK/RELEASE),
// en Node pur. Il distribue des baux dans une plage configurée et annonce
// lui-même comme serveur DNS (option 6) — comme le fait AdGuard Home.
import dgram from 'node:dgram';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const MAGIC = 0x63825363;
const OP_BOOTREQUEST = 1;
const OP_BOOTREPLY = 2;
const MSG_DISCOVER = 1, MSG_OFFER = 2, MSG_REQUEST = 3, MSG_DECLINE = 4, MSG_ACK = 5, MSG_NAK = 6, MSG_RELEASE = 7, MSG_INFORM = 8;

function ipToBytes(ip) {
  return Buffer.from(ip.split('.').map(Number));
}
function bytesToIp(buf, off) {
  return `${buf[off]}.${buf[off + 1]}.${buf[off + 2]}.${buf[off + 3]}`;
}

export function parseDhcp(buf) {
  if (buf.length < 240 || buf.readUInt32BE(236) !== MAGIC) return null;
  const options = new Map();
  let pos = 240;
  while (pos < buf.length) {
    const code = buf[pos++];
    if (code === 0) continue;
    if (code === 255) break;
    const len = buf[pos++];
    options.set(code, buf.subarray(pos, pos + len));
    pos += len;
  }
  return {
    op: buf[0],
    xid: buf.readUInt32BE(4),
    flags: buf.readUInt16BE(10),
    ciaddr: bytesToIp(buf, 12),
    yiaddr: bytesToIp(buf, 16),
    chaddr: buf.subarray(28, 28 + buf[2]).toString('hex'),
    hostname: (options.get(12) || Buffer.alloc(0)).toString('utf8').replace(/\0.*$/s, ''),
    msgType: options.get(53)?.[0] || 0,
    requestedIp: options.get(50) ? bytesToIp(options.get(50), 0) : null,
    serverId: options.get(54) ? bytesToIp(options.get(54), 0) : null,
    raw: buf,
  };
}

export function buildDhcpReply(req, { msgType, yiaddr, serverId, netmask, router, dnsServers, leaseSeconds }) {
  const out = Buffer.alloc(240);
  req.raw.subarray(0, Math.min(236, req.raw.length)).copy(out, 0); // en-tête + chaddr copiés
  out[0] = OP_BOOTREPLY;
  ipToBytes(yiaddr).copy(out, 16);       // yiaddr
  ipToBytes(serverId).copy(out, 20);      // siaddr
  out.writeUInt32BE(MAGIC, 236);
  const opts = [];
  const opt = (code, data) => { opts.push(Buffer.from([code, data.length]), data); };
  opt(53, Buffer.from([msgType]));
  opt(54, ipToBytes(serverId));
  opt(51, (() => { const b = Buffer.alloc(4); b.writeUInt32BE(leaseSeconds, 0); return b; })());
  if (netmask) opt(1, ipToBytes(netmask));
  if (router) opt(3, ipToBytes(router));
  if (dnsServers?.length) opt(6, Buffer.concat(dnsServers.map(ipToBytes)));
  opts.push(Buffer.from([255]));
  return Buffer.concat([out, ...opts]);
}

export class DhcpServer {
  constructor({ rangeStart, rangeEnd, gateway, netmask = '255.255.255.0', leaseSeconds = 86400, serverIp, leasesFile, logger }) {
    this.rangeStart = rangeStart;
    this.rangeEnd = rangeEnd;
    this.gateway = gateway;
    this.netmask = netmask;
    this.leaseSeconds = leaseSeconds;
    this.serverIp = serverIp || detectPrimaryIp();
    this.leasesFile = leasesFile;
    this.logger = logger;
    this.leases = new Map(); // mac -> { ip, hostname, expiresAt }
    this.sock = null;
    this.running = false;
    this._load();
  }

  _load() {
    try {
      if (this.leasesFile && fs.existsSync(this.leasesFile)) {
        const data = JSON.parse(fs.readFileSync(this.leasesFile, 'utf8'));
        for (const [mac, l] of Object.entries(data)) {
          if (l.expiresAt > Date.now()) this.leases.set(mac, l);
        }
      }
    } catch { /* fichier absent/corrompu : on repart à zéro */ }
  }

  _save() {
    if (!this.leasesFile) return;
    try {
      fs.mkdirSync(path.dirname(this.leasesFile), { recursive: true });
      fs.writeFileSync(this.leasesFile, JSON.stringify(Object.fromEntries(this.leases), null, 2), { mode: 0o600 });
    } catch { /* best-effort */ }
  }

  start() {
    return new Promise((resolve, reject) => {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      let bound = false;
      sock.on('error', (err) => { if (!bound) reject(err); else this.logger.error('Erreur DHCP', { err: err.message }); });
      sock.on('message', (msg, rinfo) => {
        try { this._handle(msg, rinfo); } catch (err) { this.logger.error('Erreur traitement DHCP', { err: err.message }); }
      });
      sock.setBroadcast(true);
      sock.bind(68, '0.0.0.0', () => {
        bound = true;
        this.running = true;
        this.logger.info('Serveur DHCP démarré', { serverIp: this.serverIp, plage: `${this.rangeStart}–${this.rangeEnd}`, dns: this.serverIp });
        resolve();
      });
      this.sock = sock;
    });
  }

  stop() {
    this.running = false;
    this._save();
    return new Promise((resolve) => {
      if (!this.sock) return resolve();
      try { this.sock.close(() => resolve()); } catch { resolve(); }
    });
  }

  _handle(msg, rinfo) {
    const req = parseDhcp(msg);
    if (!req || req.op !== OP_BOOTREQUEST) return;
    const dnsServers = [this.serverIp];
    const common = { serverId: this.serverIp, netmask: this.netmask, router: this.gateway, dnsServers, leaseSeconds: this.leaseSeconds };

    if (req.msgType === MSG_DISCOVER) {
      const ip = this._allocate(req.chaddr, req.hostname, req.requestedIp);
      if (!ip) return;
      const reply = buildDhcpReply(req, { msgType: MSG_OFFER, yiaddr: ip, ...common });
      this._send(reply, req);
      this.logger.info('DHCP OFFER', { mac: req.chaddr, ip, hostname: req.hostname });
    } else if (req.msgType === MSG_REQUEST) {
      const wanted = req.requestedIp || (req.ciaddr !== '0.0.0.0' ? req.ciaddr : null);
      const lease = this.leases.get(req.chaddr);
      const ip = wanted && this._inRange(wanted) && (!lease || lease.ip === wanted) && !this._takenByOther(wanted, req.chaddr)
        ? wanted
        : (lease && this._inRange(lease.ip) ? lease.ip : this._allocate(req.chaddr, req.hostname, null));
      if (!ip) {
        const reply = buildDhcpReply(req, { msgType: MSG_NAK, yiaddr: '0.0.0.0', ...common });
        this._send(reply, req);
        return;
      }
      this.leases.set(req.chaddr, { ip, hostname: req.hostname || lease?.hostname || '', expiresAt: Date.now() + this.leaseSeconds * 1000 });
      this._save();
      const reply = buildDhcpReply(req, { msgType: MSG_ACK, yiaddr: ip, ...common });
      this._send(reply, req);
      this.logger.info('DHCP ACK', { mac: req.chaddr, ip, hostname: req.hostname });
    } else if (req.msgType === MSG_RELEASE) {
      this.leases.delete(req.chaddr);
      this._save();
      this.logger.info('DHCP RELEASE', { mac: req.chaddr });
    }
  }

  _send(reply, req) {
    // Réponse en broadcast (le client n'a pas encore d'IP)
    this.sock.send(reply, 68, '255.255.255.255');
  }

  _inRange(ip) {
    const toInt = (s) => s.split('.').reduce((a, o) => (a << 8) + Number(o), 0);
    const v = toInt(ip);
    return v >= toInt(this.rangeStart) && v <= toInt(this.rangeEnd);
  }

  _takenByOther(ip, mac) {
    for (const [m, l] of this.leases) {
      if (m !== mac && l.ip === ip && l.expiresAt > Date.now()) return true;
    }
    return false;
  }

  _allocate(mac, hostname, requestedIp) {
    const lease = this.leases.get(mac);
    if (lease && lease.expiresAt > Date.now() && this._inRange(lease.ip)) return lease.ip;
    if (requestedIp && this._inRange(requestedIp) && !this._takenByOther(requestedIp, mac)) return requestedIp;
    const toInt = (s) => s.split('.').reduce((a, o) => (a << 8) + Number(o), 0);
    const from = toInt(this.rangeStart), to = toInt(this.rangeEnd);
    for (let v = from; v <= to; v++) {
      const ip = [v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join('.');
      if (ip === this.serverIp || ip === this.gateway) continue;
      if (!this._takenByOther(ip, mac)) return ip;
    }
    return null;
  }

  status() {
    return {
      enabled: this.running,
      serverIp: this.serverIp,
      range: `${this.rangeStart} – ${this.rangeEnd}`,
      gateway: this.gateway,
      netmask: this.netmask,
      dns: [this.serverIp],
      leases: [...this.leases.entries()].map(([mac, l]) => ({ mac, ip: l.ip, hostname: l.hostname, expiresAt: new Date(l.expiresAt).toISOString() })),
    };
  }
}

export function detectPrimaryIp() {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return '127.0.0.1';
}
