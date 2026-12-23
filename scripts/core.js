'use strict';

// Скачивает ядро Xray для Windows 7 и списки маршрутов в resources/core.
// Суммы ядра записаны здесь: подмена релиза сборку остановит. Списки
// обновляются ежедневно и старые удаляются, поэтому берём свежие и сверяем
// с суммой, которую публикует GitHub.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { unzip } = require('../src/core/unzip');
const pkg = require('../package.json');

const root = path.join(__dirname, '..', 'resources', 'core');
const CORES = {
  x64: ['Xray-win7-64.zip', '9a27beb0bed3513a8384b2cf9377a9260d957a64e4c9ea2212bef07839db2cc8'],
  ia32: ['Xray-win7-32.zip', '5c17b33cebec665acf2615c3a4084b2899a67b2e0aa25156ab746c5f709f47f7'],
};

async function download(url, sha256, headers = {}) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers });
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer());
      const got = crypto.createHash('sha256').update(b).digest('hex');
      if (sha256 && got !== sha256) throw new Error(`${url}: сумма ${got}, ожидалась ${sha256}`);
      return b;
    } catch (e) {
      if (i >= 3) throw e;
      await new Promise((r) => { setTimeout(r, 3000); });
    }
  }
}

async function main() {
  const token = process.env.GH_TOKEN;
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  const rel = JSON.parse(await download('https://api.github.com/repos/XTLS/Xray-rules-dat/releases/latest', null, auth));
  const geo = {};
  for (const [name, as] of [['geoip-lite.dat', 'geoip.dat'], ['geosite.dat', 'geosite.dat']]) {
    const a = rel.assets.find((x) => x.name === name);
    geo[as] = await download(a.browser_download_url, (a.digest || '').replace('sha256:', '') || null);
  }
  for (const [arch, [zip, sha]] of Object.entries(CORES)) {
    const dir = path.join(root, arch);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, zip);
    fs.writeFileSync(file, await download(`https://github.com/XTLS/Xray-core/releases/download/${pkg.vantage.xray}/${zip}`, sha));
    await unzip(file, dir, fs);
    fs.rmSync(file);
    for (const f of fs.readdirSync(dir)) if (!['xray.exe', 'wintun.dll'].includes(f) && !/^LICENSE/.test(f)) fs.rmSync(path.join(dir, f), { recursive: true });
    for (const [f, data] of Object.entries(geo)) fs.writeFileSync(path.join(dir, f), data);
    console.log(arch, fs.readdirSync(dir).join(' '));
  }
  console.log(`Списки маршрутов: ${rel.tag_name}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
