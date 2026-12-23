'use strict';

// Помощник на настоящей Windows: прокси возвращается в любом исходе.

const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawn } = require('child_process');
const path = require('path');
const S = require('../support');
const { Helper } = require('../../src/core/helper');
const { CoreProcess, freePort, delay } = require('../../src/core/core-process');

const exe = path.join(__dirname, '..', '..', 'resources', 'core', process.env.VANTAGE_TEST_ARCH || 'x64', 'vantage-helper.exe');
const IE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const ONCE = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce';

function reg(key, name) {
  try {
    const out = execFileSync('reg', ['query', key, '/v', name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return (out.match(/REG_\w+\s+(.*)/) || [, ''])[1].trim();
  } catch {
    return null;
  }
}
const setReg = (name, type, v) => execFileSync('reg', ['add', IE, '/v', name, '/t', type, '/d', v, '/f'], { stdio: 'ignore' });
const proxy = () => [reg(IE, 'ProxyEnable'), reg(IE, 'ProxyServer')];

const OLD = ['0x1', 'old.example:3128'];
async function withOld(fn) {
  const h = new Helper(exe);
  await h.start();
  const was = await h.queryProxy();
  setReg('ProxyEnable', 'REG_DWORD', '1');
  setReg('ProxyServer', 'REG_SZ', OLD[1]);
  // Через WinINet, чтобы обновился и двоичный блок настроек.
  await h.setProxy(OLD[1], 'corp.example');
  execFileSync('taskkill', ['/F', '/PID', String(h.child.pid)], { stdio: 'ignore' });
  await delay(300);
  execFileSync('reg', ['delete', 'HKCU\\Software\\Vantage', '/f'], { stdio: 'ignore' });
  try {
    await fn();
  } finally {
    const r = new Helper(exe);
    await r.start();
    await r.restoreIfOurs(OLD[1], { ...was, pac: '' });
    r.stop();
  }
}

test('сведения о системе', async () => {
  const h = new Helper(exe);
  const i = await h.start();
  assert.match(i.os, /^\d+\.\d+\.\d+$/);
  assert.match(i.machine, /^[0-9a-f-]{36}$/i);
  h.stop();
});

test('прокси включается и возвращается', async () => {
  await withOld(async () => {
    const h = new Helper(exe);
    await h.start();
    const prev = await h.setProxy('127.0.0.1:10808', 'localhost;<local>');
    assert.equal(prev.server, OLD[1]);
    assert.equal(prev.bypass, 'corp.example');
    assert.deepEqual(proxy(), ['0x1', '127.0.0.1:10808']);
    assert.match(reg(ONCE, 'VantageProxyRestore'), /--undo$/);
    await h.clearProxy();
    assert.deepEqual(proxy(), OLD);
    assert.equal((await h.queryProxy()).bypass, 'corp.example');
    assert.equal(reg(ONCE, 'VantageProxyRestore'), null);
    h.stop();
  });
});

test('снятая задача: помощник возвращает прокси', async () => {
  await withOld(async () => {
    const code = `const {Helper}=require(${JSON.stringify(path.join(__dirname, '..', '..', 'src', 'core', 'helper.js'))});const h=new Helper(${JSON.stringify(exe)});h.start().then(()=>h.setProxy('127.0.0.1:10808','<local>')).then(()=>console.log('set'));setInterval(()=>{},1e3)`;
    const app = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise((r) => { app.stdout.once('data', r); });
    assert.deepEqual(proxy(), ['0x1', '127.0.0.1:10808']);
    execFileSync('taskkill', ['/F', '/PID', String(app.pid)], { stdio: 'ignore' });
    await delay(2000);
    assert.deepEqual(proxy(), OLD);
  });
});

test('отключение питания: настройки возвращает RunOnce', async () => {
  await withOld(async () => {
    const h = new Helper(exe);
    await h.start();
    await h.setProxy('127.0.0.1:10808', '<local>');
    execFileSync('taskkill', ['/F', '/PID', String(h.child.pid)], { stdio: 'ignore' });
    await delay(300);
    assert.deepEqual(proxy(), ['0x1', '127.0.0.1:10808']);
    const cmd = reg(ONCE, 'VantageProxyRestore');
    execFileSync('cmd', ['/s', '/c', `"${cmd}"`], { windowsVerbatimArguments: true });
    await delay(500);
    assert.deepEqual(proxy(), OLD);
    assert.equal(reg(ONCE, 'VantageProxyRestore'), null);
  });
});

test('ядро закрывается само по просьбе помощника', { skip: !S.xray }, async (t) => {
  const h = new Helper(exe);
  await h.start();
  const core = new CoreProcess(S.xray, h);
  t.after(() => {
    if (core.child) core.child.kill('SIGKILL');
    h.stop();
  });
  const port = await freePort();
  await core.start({ log: { logLevel: 'warning' }, inbounds: [{ listen: '127.0.0.1', port, protocol: 'mixed', settings: {} }], outbounds: [{ protocol: 'freedom', settings: {} }] }, { port });
  const { pid } = core.child;
  assert.equal(await h.interrupt(pid), true);
  await delay(200);
  assert.equal(core.running, false);
});
