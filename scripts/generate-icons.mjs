/**
 * 纯 Node 生成 ManageBac+ 图标（十一配色：校门朱红 #E9503D → 红砖 #8B2F25 渐变圆角 + 暖白 M+）
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePng(w, h, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function render(size) {
  const buf = Buffer.alloc(size * size * 4);
  const r = size * 0.25;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = Math.max(r - x - 0.5, x + 0.5 - (size - r), 0);
      const dy = Math.max(r - y - 0.5, y + 0.5 - (size - r), 0);
      const d = Math.hypot(dx, dy);
      if (d > r) continue;
      const a = Math.max(0, Math.min(1, r - d + 0.7));
      const t = (x + y) / (2 * size);
      // 十一配色：校门朱红 #E9503D → 红砖 #8B2F25
      let cr = Math.round(233 + (139 - 233) * t);
      let cg = Math.round(80 + (47 - 80) * t);
      let cb = Math.round(61 + (37 - 61) * t);

      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;
      const s = 0.08;
      const left = nx >= 0.19 && nx <= 0.19 + s && ny >= 0.29 && ny <= 0.73;
      const right = nx >= 0.55 && nx <= 0.55 + s && ny >= 0.29 && ny <= 0.73;
      const dl = ny >= 0.29 && ny <= 0.59 && Math.abs((nx - 0.23) - (ny - 0.29) * 0.6) < s * 0.55;
      const dr = ny >= 0.29 && ny <= 0.59 && Math.abs((0.59 - nx) - (ny - 0.29) * 0.6) < s * 0.55;
      const ph = nx >= 0.69 && nx <= 0.88 && Math.abs(ny - 0.42) < s * 0.46;
      const pv = ny >= 0.32 && ny <= 0.52 && Math.abs(nx - 0.785) < s * 0.46;
      if (left || right || dl || dr || ph || pv) { cr = 255; cg = 248; cb = 239; }

      buf[i] = cr; buf[i + 1] = cg; buf[i + 2] = cb; buf[i + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, size, buf);
}

export function generateIcons(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const s of [16, 32, 48, 128]) fs.writeFileSync(path.join(outDir, `icon${s}.png`), render(s));
}
