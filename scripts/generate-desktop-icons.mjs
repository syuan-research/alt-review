import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "packages", "desktop", "assets");
fs.mkdirSync(outDir, { recursive: true });

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function inRoundedRect(x, y, x0, y0, x1, y1, radius) {
  const cx = Math.max(x0 + radius, Math.min(x, x1 - radius));
  const cy = Math.max(y0 + radius, Math.min(y, y1 - radius));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

const BG_TOP = [47, 79, 74];
const BG_BOTTOM = [27, 49, 47];
const PAGE = [246, 242, 232];
const INK = [43, 74, 70];
const ACCENT = [217, 119, 87];

function sample(x, y) {
  if (!inRoundedRect(x, y, 0.02, 0.02, 0.98, 0.98, 0.18)) return [0, 0, 0, 0];
  const t = Math.max(0, Math.min(1, (y - 0.02) / 0.96));
  const bg = [
    Math.round(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t),
    Math.round(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t),
    Math.round(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t),
  ];
  if (!inRoundedRect(x, y, 0.24, 0.16, 0.76, 0.84, 0.05)) return [...bg, 255];
  if (x >= 0.57 && x <= 0.68 && y >= 0.16 && y <= 0.32) return [...ACCENT, 255];
  for (const [cy, xEnd] of [[0.42, 0.67], [0.54, 0.67], [0.66, 0.56]]) {
    if (x >= 0.33 && x <= xEnd && Math.abs(y - cy) <= 0.024) return [...INK, 255];
  }
  return [...PAGE, 255];
}

function renderPng(size) {
  const samples = 3;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const x = (px + (sx + 0.5) / samples) / size;
          const y = (py + (sy + 0.5) / samples) / size;
          const [sr, sg, sb, sa] = sample(x, y);
          const alpha = sa / 255;
          r += sr * alpha;
          g += sg * alpha;
          b += sb * alpha;
          a += alpha;
        }
      }
      const total = samples * samples;
      const outA = a / total;
      const idx = (py * size + px) * 4;
      if (a > 0) {
        rgba[idx] = Math.round(r / a);
        rgba[idx + 1] = Math.round(g / a);
        rgba[idx + 2] = Math.round(b / a);
        rgba[idx + 3] = Math.round(outA * 255);
      } else {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      }
    }
  }
  return encodePng(size, size, rgba);
}

const pngCache = new Map();
function pngFor(size) {
  if (!pngCache.has(size)) pngCache.set(size, renderPng(size));
  return pngCache.get(size);
}

const icoSizes = [16, 32, 48, 64, 128, 256];
const icoPngs = icoSizes.map((size) => ({ size, data: pngFor(size) }));
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(icoPngs.length, 4);
let icoOffset = 6 + icoPngs.length * 16;
const icoEntries = [];
for (const { size, data } of icoPngs) {
  const entry = Buffer.alloc(16);
  entry[0] = size >= 256 ? 0 : size;
  entry[1] = size >= 256 ? 0 : size;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(data.length, 8);
  entry.writeUInt32LE(icoOffset, 12);
  icoEntries.push(entry);
  icoOffset += data.length;
}
const icoFile = Buffer.concat([icoHeader, ...icoEntries, ...icoPngs.map((p) => p.data)]);
fs.writeFileSync(path.join(outDir, "icon.ico"), icoFile);

const icnsChunks = [
  ["ic11", 32],
  ["ic12", 64],
  ["ic07", 128],
  ["ic08", 256],
  ["ic09", 512],
  ["ic10", 1024],
].map(([type, size]) => {
  const data = pngFor(size);
  const header = Buffer.alloc(8);
  header.write(type, 0, 4, "ascii");
  header.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([header, data]);
});
const icnsBody = Buffer.concat(icnsChunks);
const icnsHeader = Buffer.alloc(8);
icnsHeader.write("icns", 0, 4, "ascii");
icnsHeader.writeUInt32BE(icnsBody.length + 8, 4);
fs.writeFileSync(path.join(outDir, "icon.icns"), Buffer.concat([icnsHeader, icnsBody]));

const png512 = pngFor(512);
fs.writeFileSync(path.join(outDir, "icon.png"), png512);

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2f4f4a"/>
      <stop offset="1" stop-color="#1b312f"/>
    </linearGradient>
  </defs>
  <rect x="10" y="10" width="492" height="492" rx="92" fill="url(#bg)"/>
  <rect x="123" y="82" width="266" height="348" rx="26" fill="#f6f2e8"/>
  <rect x="292" y="82" width="56" height="82" fill="#d97757"/>
  <rect x="169" y="191" width="174" height="24" rx="12" fill="#2b4a46"/>
  <rect x="169" y="253" width="174" height="24" rx="12" fill="#2b4a46"/>
  <rect x="169" y="315" width="118" height="24" rx="12" fill="#2b4a46"/>
</svg>
`;
fs.writeFileSync(path.join(outDir, "icon.svg"), svg, "utf8");

console.log("Generated desktop icons:");
for (const name of ["icon.png", "icon.ico", "icon.icns", "icon.svg"]) {
  const stat = fs.statSync(path.join(outDir, name));
  console.log(`  packages/desktop/assets/${name} (${stat.size} bytes)`);
}
