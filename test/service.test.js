'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const S = require('./support');
const { Service, choosePort } = require('../src/core/service');
const { delay } = require('../src/core/core-process');

const skip = S.xray ? false : 'нет ядра Xray (XRAY_BIN)';
const PASS = 'service-pass';

// Помощник, который запоминает, что стало с системным прокси.
function fakeHelper() {
  const h = {
    info: { admin: false, os: '6.1.7601', machine: 'M-1' },
    proxy: '',
    log: [],
    async setProxy(s) { h.proxy = s; h.log.push(`set ${s}`); return { flags: 1, server: 'старый:1', bypass: '', pac: '' }; },
    async clearProxy() { h.proxy = ''; h.log.push('clear'); },
    async restoreIfOurs(ours, prev) { h.log.push(`restore ${ours} ${prev.server}`); return true; },
    async track() {},
    async interrupt(pid) { process.kill(pid, 'SIGINT'); return true; },
  };
  return h;
}

async function trojan(password = PASS) {
  const c = S.cert();
  const srv = await S.xrayServer({
    protocol: 'trojan', settings: { clients: [{ password }] },
    streamSettings: { network: 'raw', security: 'tls', tlsSettings: { certificates: [c.json] } },
  });
  const link = (name, pw = password) => `trojan://${pw}@127.0.0.1:${srv.port}?sni=test.volna&pcs=${c.sha256}#${encodeURIComponent(name)}`;
  return { srv, link, c };
}

async function rig() {
  const site = http.createServer((q, r) => {
    if (q.url === '/trace') r.end('fl=1\nip=203.0.113.7\nloc=NL\n');
    else {
      r.statusCode = 204;
      r.end();
    }
  });
  const port = await S.listen(site);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volna-s-'));
  const helper = fakeHelper();
  const env = {
    dataDir: dir, coreExe: S.xray, version: '1.0.0', helper,
    probeUrls: { timeout: 4000, traceUrl: `http://127.0.0.1:${port}/trace`, url: `http://127.0.0.1:${port}/` },
  };
  const svc = new Service(env);
  svc.settings.rulesProxy = '127.0.0.1';
  return { svc, helper, dir, env, port, close: async () => { await svc.shutdown(); site.close(); } };
}

const until = async (fn, ms = 12000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await delay(40);
  }
  throw new Error('Не дождались');
};


test('запасной порт сохраняет интерфейс LAN', async () => {
  const calls = [];
  const port = await choosePort({ port: 10808, allowLan: true }, async (preferred, host) => {
    calls.push([preferred, host]);
    if (preferred) throw new Error('порт занят');
    return 43210;
  });
  assert.equal(port, 43210);
  assert.deepEqual(calls, [[10808, '0.0.0.0'], [undefined, '0.0.0.0']]);

  const localCalls = [];
  await choosePort({ port: 10808, allowLan: false }, async (preferred, host) => {
    localCalls.push([preferred, host]);
    if (preferred) throw new Error('порт занят');
    return 43211;
  });
  assert.deepEqual(localCalls, [[10808, '127.0.0.1'], [undefined, '127.0.0.1']]);
});

test('подключение, проверка, трафик, отключение', { skip, timeout: 40000 }, async () => {
  const t = await trojan();
  const r = await rig();
  try {
    await r.svc.add(t.link('🇳🇱 Амстердам'));
    await r.svc.connect();
    assert.equal(r.svc.conn.status, 'on', r.svc.conn.error);
    assert.equal(r.helper.proxy, `127.0.0.1:${r.svc.livePort}`);
    await until(() => r.svc.conn.check && r.svc.conn.check.state !== 'pending');
    assert.equal(r.svc.conn.check.state, 'ok');
    assert.equal(r.svc.conn.check.ip, '203.0.113.7');
    assert.equal(r.svc.conn.check.country, 'NL');
    await until(() => r.svc.traffic.downTotal > 0);
    await r.svc.disconnect();
    assert.equal(r.svc.conn.status, 'off');
    assert.equal(r.helper.proxy, '');
    assert.ok(!fs.existsSync(path.join(r.dir, 'proxy-restore.json')));
  } finally {
    await r.close();
    await t.srv.close();
  }
});

test('нерабочий сервер показывает «не отвечает», а не «подключено»', { skip, timeout: 40000 }, async () => {
  const t = await trojan();
  const r = await rig();
  try {
    await r.svc.add(t.link('чужой пароль', 'wrong'));
    await r.svc.connect();
    await until(() => r.svc.conn.check && r.svc.conn.check.state !== 'pending');
    assert.equal(r.svc.conn.check.state, 'fail');
  } finally {
    await r.close();
    await t.srv.close();
  }
});

test('быстрое переключение серверов оставляет одно ядро', { skip, timeout: 60000 }, async () => {
  const t = await trojan();
  const r = await rig();
  try {
    await r.svc.add([t.link('один'), t.link('два', 'x2'), t.link('три', 'x3')].join('\n'));
    const [a, b, c] = r.svc.all().map((p) => p.id);
    await r.svc.connect();
    r.svc.select(b);
    r.svc.select(c);
    await r.svc.select(a);
    assert.equal(r.svc.conn.status, 'on');
    assert.equal(r.svc.conn.serverId, a);
    r.svc.connect();
    r.svc.disconnect();
    r.svc.connect();
    await r.svc.disconnect();
    assert.equal(r.svc.conn.status, 'off');
    assert.equal(r.svc.core, null);
    assert.equal(r.helper.proxy, '');
  } finally {
    await r.close();
    await t.srv.close();
  }
});

test('упавшее ядро поднимается само', { skip, timeout: 40000 }, async () => {
  const t = await trojan();
  const r = await rig();
  try {
    await r.svc.add(t.link('сервер'));
    await r.svc.connect();
    const first = r.svc.core.child.pid;
    process.kill(first, 'SIGKILL');
    await until(() => r.svc.core && r.svc.core.child && r.svc.core.child.pid !== first && r.svc.conn.status === 'on');
    await until(() => r.svc.conn.check && r.svc.conn.check.state === 'ok');
    assert.equal(r.helper.proxy, `127.0.0.1:${r.svc.livePort}`);
  } finally {
    await r.close();
    await t.srv.close();
  }
});

test('прокси возвращается после аварийного выхода', async () => {
  const r = await rig();
  try {
    fs.writeFileSync(path.join(r.dir, 'proxy-restore.json'), JSON.stringify({ ours: '127.0.0.1:10808', prev: { flags: 1, server: 'старый:1', bypass: '', pac: '' } }));
    await r.svc.init();
    assert.deepEqual(r.helper.log, ['restore 127.0.0.1:10808 старый:1']);
    assert.ok(!fs.existsSync(path.join(r.dir, 'proxy-restore.json')));
  } finally {
    await r.close();
  }
});

test('подписка: добавление, обновление, сохранение выбора', async () => {
  const r = await rig();
  let body = ['trojan://a@one.example:443#Один', 'trojan://b@two.example:443#Два', 'tuic://x@y:1#Не умеем'].join('\n');
  const seen = [];
  const s = http.createServer((q, res) => {
    seen.push(q.headers);
    if (q.url !== '/sub') {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('profile-title', `base64:${Buffer.from('Моя сеть').toString('base64')}`);
    res.setHeader('subscription-userinfo', 'upload=10; download=20; total=100; expire=1900000000');
    res.end(Buffer.from(body).toString('base64'));
  });
  const url = `http://127.0.0.1:${await S.listen(s)}/sub`;
  try {
    await r.svc.add(`volna://add/${url}`);
    const g = r.svc.groups[0];
    assert.equal(g.title, 'Моя сеть');
    assert.equal(g.servers.length, 2);
    assert.equal(g.meta.info.used, 30);
    assert.match(seen[0]['x-hwid'], /^[0-9a-f]{32}$/);
    assert.ok(!JSON.stringify(seen[0]).includes('M-1'));

    await r.svc.select(g.servers[1].id);
    body = ['trojan://c@three.example:443#Три', 'trojan://new@two.example:443#Два'].join('\n');
    await r.svc.updateGroup(g.id);
    assert.equal(r.svc.current().name, 'Два');
    assert.equal(r.svc.current().outbound.settings.password, 'new');

    // Сбой обновления не должен стирать серверы.
    body = '<html>капча</html>';
    await assert.rejects(r.svc.updateGroup(g.id), /веб-страница/);
    assert.equal(g.servers.length, 2);
    await assert.rejects(r.svc.add(`${url}/нет`), /404/);

    await r.svc.setSettings({ sendHwid: false });
    await r.svc.updateGroup(g.id).catch(() => {});
    assert.equal(seen[seen.length - 1]['x-hwid'], undefined);

    const again = new Service(r.env);
    assert.equal(again.groups[0].servers.length, 2);
    assert.equal(again.current().name, 'Два');
  } finally {
    s.close();
    await r.close();
  }
});

test('проверка многих серверов: живые, мёртвые и негодный', { skip, timeout: 60000 }, async () => {
  const t = await trojan();
  const r = await rig();
  try {
    await r.svc.add([t.link('жив'), t.link('пароль', 'bad'), 'trojan://x@127.0.0.1:1?sni=a.b#закрыт'].join('\n'));
    // Сломанный исходящий роняет общий конфиг: остальные всё равно проверяются.
    r.svc.groups[0].servers.push({ ...r.svc.all()[0], id: 'broken', name: 'broken', outbound: { protocol: 'нет-такого', settings: {} } });
    await r.svc.ping();
    const by = Object.fromEntries(r.svc.all().map((p) => [p.name, r.svc.pings[p.id]]));
    assert.ok(by['жив'] > 0);
    assert.equal(by['пароль'], -1);
    assert.equal(by['закрыт'], -1);
    assert.equal(by.broken, -1);
    assert.equal(r.svc.pinging, false);
  } finally {
    await r.close();
    await t.srv.close();
  }
});

test('ссылка с allowInsecure подключается через отпечаток', { skip, timeout: 40000 }, async () => {
  const t = await trojan();
  const r = await rig();
  try {
    await r.svc.add(`trojan://${PASS}@127.0.0.1:${t.srv.port}?sni=test.volna&allowInsecure=1#i`);
    assert.equal(r.svc.all()[0].insecure, true);
    await r.svc.connect();
    assert.equal(r.svc.conn.status, 'on', r.svc.conn.error);
    await until(() => r.svc.conn.check && r.svc.conn.check.state !== 'pending');
    assert.equal(r.svc.conn.check.state, 'ok');
  } finally {
    await r.close();
    await t.srv.close();
  }
});

test('TUN без прав просит администратора', async () => {
  const r = await rig();
  try {
    await r.svc.add('trojan://a@one.example:443#Один');
    await r.svc.setSettings({ mode: 'tun' });
    await assert.rejects(r.svc.connect(), (e) => e.code === 'NEED_ADMIN');
    assert.equal(r.svc.wanted, false);
  } finally {
    await r.close();
  }
});

test('настройки: неверные значения отклоняются', async () => {
  const r = await rig();
  try {
    await assert.rejects(r.svc.setSettings({ port: 80 }), /1024/);
    await assert.rejects(r.svc.setSettings({ dns: 'ерунда тут' }), /DNS/);
    await assert.rejects(r.svc.setSettings({ rulesProxy: '999.1.1.1' }), /правило/);
    await r.svc.setSettings({ route: 'ru', rulesDirect: 'example.com\n10.0.0.0/8' });
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.dir, 'settings.json'))).route, 'ru');
  } finally {
    await r.close();
  }
});
