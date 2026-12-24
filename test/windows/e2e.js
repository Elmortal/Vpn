'use strict';

// Полный путь пользователя на настоящей Windows, с готовыми файлами релиза:
//   node test/windows/e2e.js <папка релиза> <папка следующей версии> [tun|github]
// С github обновление приходит с настоящего адреса, как у пользователей.

const assert = require('node:assert');
const { execFile, execFileSync, spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const S = require('../support');
const { CoreProcess, freePort, delay } = require('../../src/core/core-process');
const { Page } = require('./cdp');

const [,, releaseDir, nextDir, mode] = process.argv;
const out = path.resolve('e2e');
fs.mkdirSync(out, { recursive: true });
const HOST = 'only-through-vpn.vantage-e2e.net'; // такого домена нет, его знает только сервер
const IE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const log = (t) => {
  console.log(t);
  fs.appendFileSync(path.join(out, 'report.txt'), `${new Date().toISOString().slice(11, 19)} ${t}\n`);
};

const ps = (cmd) => execFileSync('powershell', ['-NoProfile', '-Command', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 40000 }).trim();
// Веб-сервер проверки живёт в этом же процессе, поэтому запросы к нему
// нельзя ждать синхронно.
const psAsync = (cmd) => new Promise((resolve) => {
  execFile('powershell', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${cmd}`], { encoding: 'utf8', timeout: 40000 }, (e, out, err) => {
    resolve(e ? `ошибка: ${String(err || e.message).split('\n')[0]}` : out.trim());
  }).stdin.end();
});
function reg(key, name) {
  try {
    return (execFileSync('reg', ['query', key, ...(name ? ['/v', name] : ['/ve'])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/REG_\w+\s+(.*)/) || [, ''])[1].trim();
  } catch {
    return null;
  }
}
const proxy = () => (reg(IE, 'ProxyEnable') === '0x1' ? reg(IE, 'ProxyServer') : '');
const running = (name) => {
  const o = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'csv', '/NH'], { encoding: 'utf8' });
  return (o.match(new RegExp(`"${name}"`, 'gi')) || []).length;
};
async function until(what, fn, ms = 30000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return;
    await delay(300);
  }
  throw new Error(`Не дождались: ${what}`);
}
const desktop = (name) => {
  try {
    ps(`Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; [Drawing.Graphics]::FromImage($i).CopyFromScreen(0,0,0,0,$i.Size); $i.Save('${path.join(out, name)}')`);
  } catch (e) {
    log(`снимок экрана не удался: ${e.message.split('\n')[0]}`);
  }
};
const asar = require('@electron/asar');
function versionIn(dir) {
  const file = path.join(dir, 'resources', 'app.asar');
  asar.uncache(file); // иначе после обновления виден прежний файл
  return JSON.parse(asar.extractFile(file, 'package.json')).version;
}
// Внутренние ошибки программа пишет в error.log. Его быть не должно.
function noCrashes(dataDir, name) {
  for (const f of ['update.log', 'error.log']) {
    if (fs.existsSync(path.join(dataDir, f))) fs.copyFileSync(path.join(dataDir, f), path.join(out, `${name}-${f}`));
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'error.log')), false, `${name}: в error.log есть ошибки`);
}

async function world() {
  const c = S.cert();
  const web = http.createServer((q, r) => r.end('через vpn'));
  const webPort = await S.listen(web);
  const port = await freePort();
  const ready = await freePort();
  const server = new CoreProcess(S.xray);
  await server.start({
    log: { logLevel: 'warning' },
    dns: { hosts: { [HOST]: '127.0.0.1' }, servers: ['1.1.1.1'] },
    inbounds: [
      { listen: '127.0.0.1', port, protocol: 'trojan', settings: { clients: [{ password: 'e2e' }] }, streamSettings: { network: 'raw', security: 'tls', tlsSettings: { certificates: [c.json] } } },
      { listen: '127.0.0.1', port: ready, protocol: 'mixed', settings: {} },
    ],
    outbounds: [{ tag: 'web', protocol: 'freedom', settings: { domainStrategy: 'UseIPv4', firewall: [{ action: 'allow' }] }, streamSettings: { sockopt: mode === 'tun' ? { interface: process.env.NET_IFACE } : {} } }],
  }, { port: ready });
  const key = (name) => `trojan://e2e@127.0.0.1:${port}?sni=test.vantage&pcs=${c.sha256}#${encodeURIComponent(name)}`;
  const next = nextDir && fs.existsSync(path.join(nextDir, 'latest.json')) ? JSON.parse(fs.readFileSync(path.join(nextDir, 'latest.json'))) : null;
  const site = http.createServer((q, r) => {
    if (q.url === '/sub') {
      r.setHeader('profile-title', 'base64:' + Buffer.from('Проверка').toString('base64'));
      r.setHeader('subscription-userinfo', 'upload=1000000000; download=9000000000; total=50000000000; expire=1830000000');
      r.end(Buffer.from([key('🇳🇱 Амстердам ⚡'), key('🇩🇪 Франкфурт'), key('🇫🇮 Хельсинки').replace('e2e@', 'wrong@')].join('\n')).toString('base64'));
    } else if (q.url === '/latest.json' && next) r.end(JSON.stringify({ ...next, base: './' }));
    else {
      const f = path.join(nextDir || '.', path.basename(q.url));
      if (nextDir && fs.existsSync(f)) fs.createReadStream(f).pipe(r);
      else {
        r.statusCode = 404;
        r.end();
      }
    }
  });
  const sitePort = await S.listen(site);
  return {
    webPort, sub: `http://127.0.0.1:${sitePort}/sub`, feed: `http://127.0.0.1:${sitePort}/latest.json`, next,
    close: async () => { await server.stop(); web.close(); site.close(); },
  };
}

const viaSystemProxy = (w) => psAsync(`$c=New-Object Net.WebClient; $c.Encoding=[Text.Encoding]::UTF8; $c.DownloadString('http://${HOST}:${w.webPort}/')`);

function launch(exe, w, extra = []) {
  return spawn(exe, ['--remote-debugging-port=9333', ...extra], { env: { ...process.env, VANTAGE_FEED: mode === 'github' ? '' : w.feed }, detached: true, stdio: 'ignore' });
}

async function connectByHand(page, w, name) {
  await page.eval(`(() => { const t = document.querySelector('.empty textarea'); t.value = ${JSON.stringify(w.sub)}; t.form.requestSubmit(); })()`);
  await page.until('document.querySelectorAll(".row").length === 3');
  await page.eval('document.getElementById("power").click()');
  await page.until('document.getElementById("sea").dataset.state === "on"');
  assert.match(proxy(), /^127\.0\.0\.1:\d+$/);
  assert.equal(await viaSystemProxy(w), 'через vpn');
  log(`${name}: подключилась, системный прокси ${proxy()}, запрос прошёл через сервер`);
}

async function portable(w, arch) {
  const base = path.join(process.env.RUNNER_TEMP || 'C:\\t', `Мои программы ${arch}`);
  fs.rmSync(base, { recursive: true, force: true });
  fs.mkdirSync(base, { recursive: true });
  const zip = fs.readdirSync(releaseDir).find((f) => f.endsWith(`portable-${arch}.zip`));
  execFileSync('7z', ['x', path.resolve(releaseDir, zip), `-o${base}`], { stdio: 'ignore' });
  const dir = path.join(base, 'Vantage');
  const exe = path.join(dir, 'Vantage.exe');
  const app = launch(exe, w);
  let page = await Page.open(9333);
  await delay(800);
  await page.shot(path.join(out, `portable-${arch}-1-empty.png`));
  await connectByHand(page, w, `портативная ${arch}`);
  await page.until('/·|отвечает/.test(document.querySelector("#who small").textContent)', 25000).catch((e) => log(`проверка адреса: ${e.message}`));
  await page.eval('window.vantage.call("ping")');
  await delay(500);
  await page.shot(path.join(out, `portable-${arch}-2-on.png`));
  desktop(`portable-${arch}-desktop.png`);
  const pings = await page.eval('[...document.querySelectorAll(".row .ping")].map((x) => x.textContent)');
  log(`портативная ${arch}: замеры ${pings.join(', ')}`);
  assert.equal(fs.existsSync(path.join(process.env.APPDATA, 'Vantage')), false, 'портативная версия не должна писать в профиль');

  if (arch === 'x64' || mode === 'github') {
    // Снятая задача не должна оставить компьютер без интернета.
    execFileSync('taskkill', ['/F', '/PID', String(app.pid)], { stdio: 'ignore' });
    page.close();
    await until('прокси возвращён после снятия задачи', () => proxy() === '');
    await until('ядро закрыто', () => running('xray.exe') === 1); // остаётся только сервер
    log(`портативная ${arch}: после снятия задачи прокси возвращён, ядро закрыто`);

    launch(exe, w);
    page = await Page.open(9333);
    assert.equal(await page.eval('document.querySelectorAll(".row").length'), 3);
    await page.eval('document.getElementById("power").click()');
    await page.until('document.getElementById("sea").dataset.state === "on"');
    if (w.next) {
      // Чужие файлы в папке программы обновление не трогает.
      const mine = [path.join(dir, 'отчёт.docx'), path.join(dir, 'Фото', '1.jpg'), path.join(dir, 'resources', 'заметка.txt')];
      fs.mkdirSync(path.join(dir, 'Фото'));
      for (const f of mine) fs.writeFileSync(f, 'моё');
      await update(page, w, dir, 'портативная');
      await until('временные файлы обновления убраны', () => !fs.existsSync(path.join(dir, 'data', 'update', 'backup')));
      for (const f of mine) assert.equal(fs.readFileSync(f, 'utf8'), 'моё');
      log('портативная: чужие файлы в папке программы остались на месте');
      assert.ok(fs.existsSync(path.join(dir, 'data', 'servers.json')));
      assert.ok(fs.existsSync(path.join(dir, 'portable.txt')));
    }
    await close(exe);
  } else {
    // У третьего сервера неверный пароль. Программа должна это заметить:
    // её собственная проверка обязана идти через VPN, а не напрямую.
    const { value } = await page.call('state');
    await page.call('select', value.state.groups[0].servers[2].id);
    let check;
    await until('проверка нерабочего сервера', async () => {
      check = (await page.call('state')).value.state.conn.check;
      return check && check.state !== 'pending';
    }, 40000);
    assert.equal(check.state, 'fail', 'нерабочий сервер выглядит рабочим');
    log(`портативная x86: нерабочий сервер: ${check.reason || check.state}`);
    page.close();
    await close(exe);
  }
  noCrashes(path.join(dir, 'data'), `portable-${arch}`);
}

async function update(page, w, dir, name) {
  const before = versionIn(dir);
  await page.call('updateCheck');
  const t = Date.now();
  await page.call('updateDownload');
  log(`${name}: обновление скачано и подготовлено за ${((Date.now() - t) / 1000).toFixed(1)} с`);
  await page.until('/скачана/.test(document.getElementById("notice").textContent)', 90000);
  await page.shot(path.join(out, `update-${name === 'портативная' ? 'portable' : 'setup'}.png`));
  page.eval('document.querySelector("#notice button").click()').catch(() => {});
  await until('новая версия на месте', () => {
    try {
      return versionIn(dir) === w.next.version;
    } catch {
      return false;
    }
  }, 120000);
  page.close();
  // Ошибки уже выпущенной версии не исправить, здесь важна новая.
  if (mode === 'github') fs.rmSync(path.join(name === 'портативная' ? path.join(dir, 'data') : path.join(process.env.APPDATA, 'Vantage'), 'error.log'), { force: true });
  await until('подключение восстановлено после обновления', () => proxy() !== '', 60000);
  assert.equal(await viaSystemProxy(w), 'через vpn');
  log(`${name}: обновилась ${before} → ${versionIn(dir)}, подключение восстановлено`);
  desktop(`after-update-${name === 'портативная' ? 'portable' : 'setup'}.png`);
}

async function close(exe) {
  spawn(exe, ['--quit'], { stdio: 'ignore' });
  await until('программа закрылась', () => running('Vantage.exe') === 0, 20000);
  assert.equal(proxy(), '');
}

async function installed(w) {
  const setup = path.resolve(releaseDir, fs.readdirSync(releaseDir).find((f) => /^Vantage-Setup-.*\.exe$/.test(f)));
  execFileSync(setup, ['/S'], { timeout: 180000 });
  const dir = path.join(process.env.LOCALAPPDATA, 'Programs', 'Vantage');
  const exe = path.join(dir, 'Vantage.exe');
  assert.ok(fs.existsSync(exe));
  assert.ok(fs.existsSync(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Vantage.lnk')));
  log(`установщик: ${versionIn(dir)} в ${dir}`);
  launch(exe, w);
  const page = await Page.open(9333);
  await connectByHand(page, w, 'установленная');
  await page.call('setSettings', { autostart: true });
  await delay(500);
  assert.match(reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Vantage') || '', /Vantage\.exe.*--autostart/);
  assert.match(reg('HKCU\\Software\\Classes\\vantage\\shell\\open\\command') || '', /Vantage\.exe/);
  if (w.next) await update(page, w, dir, 'установленная');
  else page.close();

  // Удаление при работающей программе: она обязана закрыться и вернуть прокси.
  const un = path.join(dir, 'Uninstall Vantage.exe');
  execFileSync(un, ['/S'], { timeout: 120000 });
  await until('папка удалена', () => !fs.existsSync(dir), 60000).catch((e) => {
    throw new Error(`${e.message}. Осталось: ${fs.readdirSync(dir, { recursive: true }).slice(0, 20).join(', ') || 'пустая папка'}`);
  });
  assert.equal(running('Vantage.exe'), 0);
  assert.equal(proxy(), '');
  assert.equal(reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', 'Vantage'), null);
  assert.equal(reg('HKCU\\Software\\Classes\\vantage\\shell\\open\\command'), null);
  assert.ok(fs.existsSync(path.join(process.env.APPDATA, 'Vantage', 'servers.json')));
  noCrashes(path.join(process.env.APPDATA, 'Vantage'), 'setup');
  log('удаление: чисто, прокси возвращён, серверы остались в профиле');
}

async function tun(w) {
  const zip = fs.readdirSync(releaseDir).find((f) => f.endsWith('portable-x64.zip'));
  const base = path.join(process.env.RUNNER_TEMP || 'C:\\t', 'tun');
  execFileSync('7z', ['x', path.resolve(releaseDir, zip), `-o${base}`, '-y'], { stdio: 'ignore' });
  const exe = path.join(base, 'Vantage', 'Vantage.exe');
  launch(exe, w);
  const page = await Page.open(9333);
  const routes = () => ps("(Get-NetRoute -DestinationPrefix 0.0.0.0/0 | Sort-Object RouteMetric | ForEach-Object { $_.InterfaceAlias }) -join ', '");
  log(`TUN: маршруты до: ${routes()}`);
  await page.call('setSettings', { mode: 'tun' });
  await page.eval(`(() => { const t = document.querySelector('.empty textarea'); t.value = ${JSON.stringify(w.sub)}; t.form.requestSubmit(); })()`);
  await page.until('document.querySelectorAll(".row").length === 3');
  await page.eval('document.getElementById("power").click()');
  try {
    await page.until('document.getElementById("sea").dataset.state === "on"', 60000);
    log(`TUN: маршруты во время: ${routes()}`);
    assert.equal(proxy(), '', 'в режиме TUN системный прокси не нужен');
    // Без прокси: имя знает только сервер, значит, ответ пришёл через TUN.
    const answer = await viaSystemProxy(w);
    log(`TUN: запрос без прокси: ${answer}`);
    const real = await psAsync("try { (New-Object Net.WebClient).DownloadString('http://www.gstatic.com/generate_204').Length; 'ok' } catch { $_.Exception.Message }");
    log(`TUN: настоящий сайт: ${real.replace(/\s+/g, ' ')}`);
    // Файл качается без прокси. Если он прошёл через TUN, его увидит счётчик ядра.
    const before = (await page.call('state')).value.traffic.downTotal;
    const size = Number(await psAsync("[Net.ServicePointManager]::SecurityProtocol='Tls12'; (New-Object Net.WebClient).DownloadData('https://registry.npmjs.org/typescript/-/typescript-5.0.4.tgz').Length"));
    await delay(2500);
    const grown = (await page.call('state')).value.traffic.downTotal - before;
    log(`TUN: скачано ${size} байт, через сервер прошло ${grown}`);
    assert.ok(size > 5e6 && grown >= size, 'файл должен пройти через TUN');
    await page.shot(path.join(out, 'tun.png'));
    const { value } = await page.call('state');
    log(`TUN: проверка ${JSON.stringify(value.state.conn.check)}, трафик ${JSON.stringify(value.traffic)}`);
    assert.match(real, /ok/);
  } finally {
    const { value } = await page.call('state');
    fs.writeFileSync(path.join(out, 'tun-log.txt'), value.log.map((l) => `${l.source} ${l.text}`).join('\n'));
    await page.eval('window.vantage.call("toggle")').catch(() => {});
    await page.until('document.getElementById("sea").dataset.state !== "on"').catch(() => {});
    page.close();
    await close(exe);
  }
  noCrashes(path.join(path.dirname(exe), 'data'), 'tun');
  await until('маршрут убран', () => !/Vantage/.test(routes()));
  log(`TUN: маршруты после: ${routes()}`);
}

(async () => {
  const w = await world();
  let failed = false;
  const steps = mode === 'tun' ? [['TUN', () => tun(w)]] : [['портативная x64', () => portable(w, 'x64')], ['портативная x86', () => portable(w, 'x86')], ['установщик', () => installed(w)]];
  for (const [name, fn] of steps) {
    try {
      await fn();
    } catch (e) {
      failed = true;
      log(`СБОЙ (${name}): ${e.stack}`);
      desktop(`fail-${steps.findIndex((s) => s[0] === name)}.png`);
      try {
        execFileSync('taskkill', ['/F', '/IM', 'Vantage.exe'], { stdio: 'ignore' });
      } catch { /* уже закрыта */ }
      await delay(3000);
    }
  }
  log(failed ? 'ИТОГ: есть сбои' : 'ИТОГ: всё прошло');
  await w.close().catch(() => {});
  process.exit(failed ? 1 : 0);
})();
