'use strict';

// Собирает всё, что попадает в релиз:
//   Vantage-Setup-X.exe            установщик для людей, 32 и 64 бита внутри
//   Vantage-X-portable-{x64,x86}.zip
//   Vantage-X-update-{x64,x86}.exe  установщики поменьше для автообновления
//   latest.json                  описание обновления

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const release = path.resolve(root, process.env.VANTAGE_OUT || 'release');
const pkg = require('../package.json');

const version = process.env.VANTAGE_VERSION || pkg.version;
const only = (process.env.VANTAGE_ONLY || '').split(',').filter(Boolean); // для проверки обновления
const want = (x) => !only.length || only.includes(x);
const eb = (...a) => execFileSync(process.execPath, [path.join(root, 'node_modules', 'electron-builder', 'cli.js'), '--win', ...a, `-c.extraMetadata.version=${version}`, '--publish', 'never'], { cwd: root, stdio: 'inherit' });

const ARCH = { x64: { dir: 'win-unpacked', name: 'x64' }, ia32: { dir: 'win-ia32-unpacked', name: 'x86' } };
const arches = process.env.VANTAGE_ARCH ? [process.env.VANTAGE_ARCH] : ['x64', 'ia32'];

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(release, { recursive: true });

if (want('setup')) {
  eb('nsis', ...arches.map((a) => `--${a}`));
  fs.copyFileSync(path.join(dist, `Vantage-Setup-${version}.exe`), path.join(release, `Vantage-Setup-${version}.exe`));
} else {
  eb('dir', ...arches.map((a) => `--${a}`));
}

const files = {};
function record(kind, arch, name) {
  const data = fs.readFileSync(path.join(release, name));
  files[`${kind}-${arch}`] = { name, size: data.length, sha512: crypto.createHash('sha512').update(data).digest('hex') };
}

for (const a of arches) {
  const from = path.join(dist, ARCH[a].dir);
  if (want('update')) {
    const name = `Vantage-${version}-update-${ARCH[a].name}.exe`;
    const out = path.join('dist', `update-${a}`);
    eb('nsis', `--${a}`, '--prepackaged', from, `-c.nsis.artifactName=${name}`, `-c.directories.output=${out}`);
    fs.copyFileSync(path.join(root, out, name), path.join(release, name));
    record('setup', a, name);
  }
  if (want('portable')) {
    const name = `Vantage-${version}-portable-${ARCH[a].name}.zip`;
    const top = path.join(dist, `zip-${a}`, 'Vantage');
    fs.cpSync(from, top, { recursive: true });
    fs.writeFileSync(path.join(top, 'portable.txt'), 'Этот файл включает портативный режим: серверы и настройки лежат рядом, в папке data.\r\n');
    fs.rmSync(path.join(release, name), { force: true });
    execFileSync('7z', ['a', '-tzip', '-mx=9', path.join(release, name), 'Vantage'], { cwd: path.dirname(top), stdio: 'inherit' });
    record('portable', a, name);
  }
}

const notesFile = path.join(root, 'CHANGELOG.md');
const notes = fs.existsSync(notesFile)
  ? (fs.readFileSync(notesFile, 'utf8').split(/^## /m).find((s) => s.startsWith(version)) || '').split('\n').slice(1).join('\n').replace(/^- /gm, '• ').trim()
  : '';
fs.writeFileSync(path.join(release, 'latest.json'), JSON.stringify({
  version, date: new Date().toISOString(), notes, base: process.env.VANTAGE_BASE || `https://github.com/${pkg.vantage.repo}/releases/download/v${version}/`, files,
}, null, 2));
console.log(fs.readdirSync(release).map((f) => `${f}  ${(fs.statSync(path.join(release, f)).size / 2 ** 20).toFixed(1)} МБ`).join('\n'));
