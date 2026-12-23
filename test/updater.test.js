'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { Updater, isNewer } = require('../src/core/updater');
const { isSecureDowngrade } = require('../src/core/http');
const { stage, apply } = require('../src/core/portable-update');
const { listen } = require('./support');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vantage-'));

// Минимальный zip: достаточно, чтобы проверить распаковку.
function makeZip(files, { evil } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(evil || name);
    const l = Buffer.alloc(30);
    l.writeUInt32LE(0x04034b50, 0);
    l.writeUInt16LE(8, 8);
    l.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(8, 10);
    c.writeUInt32LE(comp.length, 20);
    c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(l, n, comp);
    central.push(c, n);
    offset += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0);
  e.writeUInt16LE(Object.keys(files).length, 10);
  e.writeUInt32LE(cd.length, 12);
  e.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, e]);
}

const sha = (b) => crypto.createHash('sha512').update(b).digest('hex');

async function feedServer(file, over = {}) {
  const manifest = {
    version: '1.2.0', notes: 'Новое', base: './files/',
    files: { 'portable-x64': { name: 'Vantage-portable.zip', size: file.length, sha512: sha(file) } },
    ...over,
  };
  let hits = 0;
  const s = http.createServer((q, r) => {
    if (q.url === '/latest.json') r.end(JSON.stringify(manifest));
    else if (q.url === '/files/Vantage-portable.zip') {
      hits++;
      r.end(file);
    } else {
      r.statusCode = 404;
      r.end();
    }
  });
  const port = await listen(s);
  return { feed: `http://127.0.0.1:${port}/latest.json`, hits: () => hits, close: () => s.close() };
}

test('перенаправление с https на http запрещено при любом регистре схемы', () => {
  assert.equal(isSecureDowngrade('https://a.example/x', 'http://a.example/y'), true);
  assert.equal(isSecureDowngrade('HTTPS://a.example/x', 'http://a.example/y'), true);
  assert.equal(isSecureDowngrade('HTTPS://a.example/x', 'https://b.example/y'), false);
  assert.equal(isSecureDowngrade('http://a.example/x', 'http://a.example/y'), false);
});

test('сравнение версий', () => {
  assert.ok(isNewer('1.0.1', '1.0.0'));
  assert.ok(isNewer('v1.10.0', '1.9.9'));
  assert.ok(isNewer('1.0.0', '1.0.0-beta.2'));
  assert.ok(isNewer('1.0.0-beta.10', '1.0.0-beta.2'));
  assert.ok(!isNewer('1.0.0', '1.0.0'));
  assert.ok(!isNewer('0.9.0', '1.0.0'));
  assert.ok(!isNewer('ерунда', '1.0.0'));
});

test('скачивание проверяет контрольную сумму', async () => {
  const file = Buffer.from('настоящий файл');
  const good = await feedServer(file);
  const bad = await feedServer(file, { files: { 'portable-x64': { name: 'Vantage-portable.zip', size: file.length, sha512: sha('другое') } } });
  const mk = (feed) => new Updater({ feed, version: '1.0.0', kind: 'portable', arch: 'x64', dir: tmp() });
  try {
    const u = mk(good.feed);
    assert.equal((await u.check()).status, 'available');
    assert.equal((await u.download()).status, 'ready');
    assert.equal(fs.readFileSync(u.file, 'utf8'), 'настоящий файл');

    const v = mk(bad.feed);
    await v.check();
    const st = await v.download();
    assert.equal(st.status, 'error');
    assert.match(st.error, /Контрольная сумма/);
    assert.deepEqual(fs.readdirSync(v.opts.dir), []);
  } finally {
    good.close();
    bad.close();
  }
});

test('подготовка идёт до готовности, отложенный файл не качается заново', async () => {
  const f = await feedServer(Buffer.from('новая версия'));
  try {
    const dir = tmp();
    const seen = [];
    const mk = () => {
      const u = new Updater({ feed: f.feed, version: '1.0.0', kind: 'portable', arch: 'x64', dir, prepare: async (file) => { seen.push(['prepare', fs.existsSync(file)]); } });
      u.on('state', (s) => seen.push(s.status));
      return u;
    };
    fs.writeFileSync(path.join(dir, 'старый.zip'), 'x');
    const a = mk();
    await a.check();
    assert.equal((await a.download()).status, 'ready');
    assert.deepEqual(seen.filter((x) => x !== 'downloading').slice(-3), ['preparing', ['prepare', true], 'ready']);
    assert.equal(fs.existsSync(path.join(dir, 'старый.zip')), false);
    const loads = f.hits();
    const b = mk();
    await b.check();
    assert.equal((await b.download()).status, 'ready');
    assert.equal(f.hits(), loads);
  } finally {
    f.close();
  }
});

test('своя или старая версия не предлагается', async () => {
  const f = await feedServer(Buffer.from('x'));
  try {
    for (const version of ['1.2.0', '2.0.0']) {
      const u = new Updater({ feed: f.feed, version, kind: 'portable', arch: 'x64', dir: tmp() });
      assert.equal((await u.check()).status, 'none');
    }
    const other = new Updater({ feed: f.feed, version: '1.0.0', kind: 'setup', arch: 'x64', dir: tmp() });
    assert.equal((await other.check()).status, 'none');
  } finally {
    f.close();
  }
});

test('портативная замена файлов сохраняет данные', async () => {
  const target = tmp();
  fs.mkdirSync(path.join(target, 'data', 'update'), { recursive: true });
  fs.mkdirSync(path.join(target, 'resources'));
  fs.writeFileSync(path.join(target, 'data', 'settings.json'), 'мои');
  fs.writeFileSync(path.join(target, 'portable.txt'), 'метка');
  fs.writeFileSync(path.join(target, 'Vantage.exe'), 'старый');
  // Архив распаковали туда, где уже лежали свои файлы.
  fs.mkdirSync(path.join(target, 'Фото'));
  fs.writeFileSync(path.join(target, 'Фото', '1.jpg'), 'моё');
  fs.writeFileSync(path.join(target, 'отчёт.docx'), 'моё');
  fs.writeFileSync(path.join(target, 'resources', 'заметка.txt'), 'моё');
  const zip = path.join(target, 'data', 'update', 'n.zip');
  fs.writeFileSync(zip, makeZip({ 'Vantage/Vantage.exe': 'новый', 'Vantage/resources/app.asar': 'asar', 'Vantage/portable.txt': 'чужая' }));
  const from = await stage(zip, path.join(target, 'data', 'update'), fs);

  // Старая версия ещё закрывается: замена обязана её дождаться.
  const old = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 600)']);
  const t = Date.now();
  await apply({ from, target, pid: old.pid, fs });
  assert.ok(Date.now() - t > 400);
  const read = (...p) => fs.readFileSync(path.join(target, ...p), 'utf8');
  assert.equal(read('Vantage.exe'), 'новый');
  assert.equal(read('resources', 'app.asar'), 'asar');
  assert.equal(read('data', 'settings.json'), 'мои');
  assert.equal(read('portable.txt'), 'метка');
  new Updater({ feed: 'http://127.0.0.1/', version: '1.2.0', kind: 'portable', arch: 'x64', dir: path.join(target, 'data', 'update') }).cleanup();
  for (const f of [['Фото', '1.jpg'], ['отчёт.docx'], ['resources', 'заметка.txt']]) assert.equal(read(...f), 'моё');
});

test('сбой посреди замены возвращает прежнюю версию', async () => {
  const target = tmp();
  const from = tmp();
  fs.writeFileSync(path.join(target, 'Vantage.exe'), 'старый');
  fs.writeFileSync(path.join(from, 'Vantage.exe'), 'новый');
  fs.mkdirSync(path.join(from, 'новая', 'папка'), { recursive: true });
  fs.writeFileSync(path.join(from, 'новая', 'папка', 'a.dll'), 'новый');
  fs.writeFileSync(path.join(from, 'zzz.dll'), 'новый');
  fs.writeFileSync(path.join(target, 'моё.txt'), 'моё');
  const broken = {
    ...fs,
    promises: {
      ...fs.promises,
      copyFile: async (a, b) => {
        if (a.endsWith('zzz.dll')) throw Object.assign(new Error('нет места'), { code: 'ENOSPC' });
        return fs.promises.copyFile(a, b);
      },
    },
  };
  await assert.rejects(apply({ from, target, fs: broken }), /нет места/);
  assert.equal(fs.readFileSync(path.join(target, 'Vantage.exe'), 'utf8'), 'старый');
  assert.deepEqual(fs.readdirSync(target).sort(), ['Vantage.exe', 'data', 'моё.txt'].sort());
});

test('архив не может записать файл за пределы папки', async () => {
  const dir = tmp();
  const zip = path.join(dir, 'e.zip');
  fs.writeFileSync(zip, makeZip({ a: 'x' }, { evil: '../../evil.txt' }));
  await assert.rejects(stage(zip, dir, fs), /недопустимый путь/);
});
