// Codec DNS : encode/décode de messages DNS (RFC 1035), avec support des
// pointeurs de compression en lecture. Suffisant pour filtrer et répondre.

export const QTYPE = { A: 1, AAAA: 28, CNAME: 5, HTTPS: 65, TXT: 16, ANY: 255 };
export const QTYPE_NAME = Object.fromEntries(Object.entries(QTYPE).map(([k, v]) => [v, k]));
export const RCODE = { NOERROR: 0, FORMERR: 1, SERVFAIL: 2, NXDOMAIN: 3, REFUSED: 5 };

export class DnsError extends Error {
  constructor(rcode, message) {
    super(message || `DNS error rcode=${rcode}`);
    this.rcode = rcode;
  }
}

/** Décode un nom DNS (avec pointeurs de compression) à partir de `buf` à `offset`.
 *  Retourne { name, offset } où offset pointe juste après le nom. */
export function decodeName(buf, offset) {
  // Construction du nom en une passe, en minuscules, sans tableau intermédiaire
  let name = '';
  let pos = offset;
  let jumped = false;
  let endOffset = offset;
  let guard = 0;
  while (true) {
    if (guard++ > 128) throw new DnsError(RCODE.FORMERR, 'Boucle de pointeurs DNS');
    if (pos >= buf.length) throw new DnsError(RCODE.FORMERR, 'Nom tronqué');
    const len = buf[pos];
    if (len === 0) {
      if (!jumped) endOffset = pos + 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      if (pos + 1 >= buf.length) throw new DnsError(RCODE.FORMERR, 'Pointeur tronqué');
      const ptr = ((len & 0x3f) << 8) | buf[pos + 1];
      if (!jumped) endOffset = pos + 2;
      jumped = true;
      pos = ptr;
      continue;
    }
    if ((len & 0xc0) !== 0) throw new DnsError(RCODE.FORMERR, 'Label invalide');
    if (pos + 1 + len > buf.length) throw new DnsError(RCODE.FORMERR, 'Label tronqué');
    if (name) name += '.';
    for (let i = 1; i <= len; i++) {
      let c = buf[pos + i];
      if (c >= 0x41 && c <= 0x5a) c += 0x20; // A-Z → a-z
      name += String.fromCharCode(c);
    }
    pos += 1 + len;
  }
  return { name, offset: endOffset };
}

/** Encode un nom DNS en labels (sans compression). */
export function encodeName(name, buf, offset) {
  let pos = offset;
  if (name && name !== '.') {
    for (const label of name.split('.')) {
      const bytes = Buffer.from(label, 'latin1');
      if (bytes.length > 63) throw new DnsError(RCODE.FORMERR, 'Label trop long');
      buf[pos++] = bytes.length;
      bytes.copy(buf, pos);
      pos += bytes.length;
    }
  }
  buf[pos++] = 0;
  return pos;
}

export function parseQuery(buf) {
  if (buf.length < 12) throw new DnsError(RCODE.FORMERR, 'Paquet trop court');
  const id = buf.readUInt16BE(0);
  const flags = buf.readUInt16BE(2);
  const qdcount = buf.readUInt16BE(4);
  if (qdcount < 1) throw new DnsError(RCODE.FORMERR, 'Aucune question');
  const rd = (flags >> 8) & 1;
  const opcode = (flags >> 11) & 0xf;
  const { name, offset } = decodeName(buf, 12);
  if (offset + 4 > buf.length) throw new DnsError(RCODE.FORMERR, 'Question tronquée');
  const qtype = buf.readUInt16BE(offset);
  const qclass = buf.readUInt16BE(offset + 2);
  return {
    id, flags, rd, opcode,
    question: { name, qtype, qclass, qtypeName: QTYPE_NAME[qtype] || `TYPE${qtype}` },
    questionEnd: offset + 4, // fin de la section question (début des réponses)
    raw: buf,
  };
}

/** Extrait le TTL minimal des enregistrements d'une réponse (pour le cache).
 *  Retourne null si illisible ou sans réponse. */
export function extractMinTtl(buf) {
  try {
    if (buf.length < 12) return null;
    const qd = buf.readUInt16BE(4);
    const an = buf.readUInt16BE(6);
    let pos = 12;
    for (let i = 0; i < qd; i++) {
      pos = decodeName(buf, pos).offset + 4;
    }
    let min = null;
    for (let i = 0; i < an; i++) {
      pos = decodeName(buf, pos).offset;
      if (pos + 10 > buf.length) return min;
      const ttl = buf.readUInt32BE(pos + 4);
      const rdlen = buf.readUInt16BE(pos + 8);
      if (min === null || ttl < min) min = ttl;
      pos += 10 + rdlen;
    }
    return min;
  } catch {
    return null;
  }
}

/** Randomise la casse des lettres des labels d'un nom (DNS 0x20).
 *  Modifie `buf` entre `start` et `end` (la zone du QNAME). */
export function randomizeNameCase(buf, start, end) {
  let pos = start;
  while (pos < end && buf[pos] !== 0) {
    const len = buf[pos];
    for (let i = 1; i <= len && pos + i < end; i++) {
      const c = buf[pos + i];
      if ((c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a)) {
        if (Math.random() < 0.5) buf[pos + i] = c ^ 0x20;
      }
    }
    pos += 1 + len;
  }
  return buf;
}

/** Construit une réponse à partir de la requête originale. */
export function buildResponse(query, { rcode = RCODE.NOERROR, answers = [] } = {}) {
  const q = query.raw;
  const qEnd = 12 + nameWireLength(query.question.name) + 4;
  const answerBytes = Buffer.concat(answers.map((a) => encodeRecord(a)));
  const out = Buffer.alloc(qEnd + answerBytes.length);
  q.copy(out, 0, 0, qEnd); // copie l'en-tête + la question telles quelles
  out.writeUInt16BE(query.id, 0);
  const flags = (1 << 15) | (query.opcode << 11) | (query.rd << 8) | (1 << 7) | (rcode & 0xf);
  out.writeUInt16BE(flags, 2);
  out.writeUInt16BE(1, 4); // QDCOUNT
  out.writeUInt16BE(answers.length, 6); // ANCOUNT
  out.writeUInt16BE(0, 8);
  out.writeUInt16BE(0, 10);
  answerBytes.copy(out, qEnd);
  return out;
}

function nameWireLength(name) {
  if (!name || name === '.') return 1;
  return name.split('.').reduce((acc, l) => acc + 1 + Buffer.byteLength(l, 'latin1'), 1);
}

function encodeRecord({ name, type, ttl = 60, data }) {
  const nameLen = nameWireLength(name);
  const rdata = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
  const rec = Buffer.alloc(nameLen + 10 + rdata.length);
  encodeName(name, rec, 0);
  rec.writeUInt16BE(type, nameLen);
  rec.writeUInt16BE(1, nameLen + 2); // CLASS IN
  rec.writeUInt32BE(ttl, nameLen + 4);
  rec.writeUInt16BE(rdata.length, nameLen + 8);
  rdata.copy(rec, nameLen + 10);
  return rec;
}

export function aRecord(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p > 255)) {
    throw new DnsError(RCODE.SERVFAIL, 'IPv4 invalide');
  }
  return Buffer.from(parts);
}

export function aaaaRecord(ip) {
  // ip attendu en forme compressée (::) — on l'étend nous-mêmes.
  const [head, tail] = ip.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  const groups = [...headGroups, ...Array(Math.max(0, missing)).fill('0'), ...tailGroups];
  const buf = Buffer.alloc(16);
  groups.forEach((g, i) => buf.writeUInt16BE(parseInt(g || '0', 16) & 0xffff, i * 2));
  return buf;
}

export function cnameRecord(target) {
  const rdata = Buffer.alloc(nameWireLength(target));
  encodeName(target, rdata, 0);
  return rdata;
}
