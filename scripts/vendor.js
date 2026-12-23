'use strict';

// Кладёт шрифты и флаги рядом с окном: программа не загружает ничего из сети.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'src', 'renderer', 'vendor');
const mod = (...p) => path.join(root, 'node_modules', ...p);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'flags'), { recursive: true });

const font = mod('@fontsource-variable', 'golos-text', 'files');
fs.copyFileSync(path.join(font, 'golos-text-cyrillic-wght-normal.woff2'), path.join(out, 'golos-cyrillic.woff2'));
fs.copyFileSync(path.join(font, 'golos-text-latin-wght-normal.woff2'), path.join(out, 'golos-latin.woff2'));
fs.copyFileSync(mod('twemoji-colr-font', 'twemoji.woff2'), path.join(out, 'twemoji.woff2'));

const flags = mod('country-flag-icons', '3x2');
let n = 0;
for (const f of fs.readdirSync(flags)) {
  if (!/^[A-Z]{2}\.svg$/.test(f)) continue;
  fs.copyFileSync(path.join(flags, f), path.join(out, 'flags', f));
  n++;
}
console.log(`Шрифты и ${n} флагов готовы`);
