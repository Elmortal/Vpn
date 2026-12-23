// Собирает .ico из assets/*.svg. Нужен puppeteer-core и путь к Chromium:
//   CHROME=/путь/к/chrome node dev/icons.mjs
// Мелкие размеры пишутся как BMP: значки PNG меньше 256 понимают не все
// части Windows 7.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(process.env.PUPPETEER_FROM || import.meta.url);
const puppeteer = require('puppeteer-core');
const dir = path.join(import.meta.dirname, '..', 'assets');
const browser = await puppeteer.launch({ executablePath: process.env.CHROME, args: (process.env.CHROME_ARGS || '').split(' ').filter(Boolean), headless: 'shell' });
const page = await browser.newPage();

async function render(svg, size) {
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return page.evaluate(async (s, n) => {
    const img = new Image();
    img.src = s;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = n;
    c.height = n;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, n, n);
    return { rgba: [...g.getImageData(0, 0, n, n).data], png: c.toDataURL('image/png').split(',')[1] };
  }, src, size);
}

function bmp(rgba, n) {
  const mask = Math.ceil(n / 32) * 4 * n;
  const b = Buffer.alloc(40 + n * n * 4 + mask);
  b.writeUInt32LE(40, 0);
  b.writeInt32LE(n, 4);
  b.writeInt32LE(n * 2, 8);
  b.writeUInt16LE(1, 12);
  b.writeUInt16LE(32, 14);
  b.writeUInt32LE(n * n * 4 + mask, 20);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const s = ((n - 1 - y) * n + x) * 4;
      const d = 40 + (y * n + x) * 4;
      b[d] = rgba[s + 2];
      b[d + 1] = rgba[s + 1];
      b[d + 2] = rgba[s];
      b[d + 3] = rgba[s + 3];
      if (rgba[s + 3] === 0) b[40 + n * n * 4 + y * Math.ceil(n / 32) * 4 + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return b;
}

async function ico(name, sizes) {
  const svg = fs.readFileSync(path.join(dir, `${name}.svg`), 'utf8');
  const images = [];
  for (const n of sizes) {
    const r = await render(svg, n);
    images.push({ n, data: n >= 256 ? Buffer.from(r.png, 'base64') : bmp(r.rgba, n) });
    if (n === 256) fs.writeFileSync(path.join(dir, `${name}.png`), Buffer.from(r.png, 'base64'));
  }
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let at = head.length;
  images.forEach(({ n, data }, i) => {
    const o = 6 + i * 16;
    head[o] = n % 256;
    head[o + 1] = n % 256;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(data.length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += data.length;
  });
  fs.writeFileSync(path.join(dir, `${name}.ico`), Buffer.concat([head, ...images.map((x) => x.data)]));
}

await ico('icon', [16, 20, 24, 32, 40, 48, 64, 256]);
await ico('tray-on', [16, 20, 24, 32]);
await ico('tray-off', [16, 20, 24, 32]);
await browser.close();
