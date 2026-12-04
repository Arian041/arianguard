// Génère app/icon.png : un bouclier stylisé 256x256 (encodeur PNG maison,
// aucune dépendance) utilisé comme icône de fenêtre et de barre des tâches.
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SIZE = 256;
const px = new Uint8Array(SIZE * SIZE * 4);

function setPx(x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
}

// Bouclier : équation implicite, rempli avec dégradé bleu
const cx = SIZE / 2;
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    // forme du bouclier : haut arrondi + pointe en bas
    const top = 30, bottom = 226, halfW = 92;
    const inBody = y >= top && y <= bottom && Math.abs(x - cx) <= halfW * (y < 150 ? 1 : Math.max(0, 1 - (y - 150) / (bottom - 150)));
    // coins arrondis en haut
    const corner = y < top + 30 && Math.abs(x - cx) > halfW - 30;
    const inCornerCircle = corner && (() => {
      const ccx = x < cx ? cx - (halfW - 30) : cx + (halfW - 30);
      const ccy = top + 30;
      return (x - ccx) ** 2 + (y - ccy) ** 2 <= 30 * 30;
    })();
    if (inBody && !inCornerCircle) {
      const t = y / SIZE;
      setPx(x, y, Math.round(40 + 40 * t), Math.round(110 + 60 * t), Math.round(220 + 30 * t));
    }
    // coche blanche au centre
    const check = (y > 118 && y < 138 && x > cx - 34 && x < cx + 30 && Math.abs((x - (cx - 34)) - (y - 122) * 1.6) < 7)
      || (y >= 100 && y <= 128 && x >= cx + 4 && x < cx + 34 && Math.abs((x - (cx + 4)) * 0.62 - (128 - y)) < 7);
    if (check && inBody) setPx(x, y, 255, 255, 255);
  }
}

// Encodage PNG (RGBA 8 bits)
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ table[(c ^ buf[i]) & 0xff];
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 6;  // RGBA
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
for (let y = 0; y < SIZE; y++) {
  raw[y * (1 + SIZE * 4)] = 0; // filtre none
  Buffer.from(px.buffer, y * SIZE * 4, SIZE * 4).copy(raw, y * (1 + SIZE * 4) + 1);
}

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../app/icon.png');
fs.writeFileSync(out, png);
console.log('✅ Icône générée :', out, `(${png.length} octets)`);
