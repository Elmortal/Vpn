'use strict';

// Сквозные проверки: клиентский конфиг из ссылки подключается к настоящему
// серверу Xray, и через него проходит HTTP-запрос.

const test = require('node:test');
const assert = require('node:assert');
const S = require('./support');
const { parseLink } = require('../src/core/links');
const { parseBody } = require('../src/core/subscription');
const { buildConfig, buildProbeConfig } = require('../src/core/xray-config');
const { CoreProcess, freePort } = require('../src/core/core-process');
const { defaults } = require('../src/core/store');
const http = require('../src/core/http');

const skip = S.xray ? false : 'нет ядра Xray (XRAY_BIN)';
const ID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
const enc = encodeURIComponent;

// Локальный сайт по умолчанию ушёл бы напрямую (частный адрес), поэтому
// просим вести его через прокси личным правилом.
const viaProxy = { ...defaults(), rulesProxy: '127.0.0.1' };

async function fetchThrough(profile, settings = viaProxy, extra = {}) {
  const web = await S.webServer();
  const port = await freePort();
  const metricsPort = await freePort();
  const core = new CoreProcess(S.xray);
  try {
    await core.start(buildConfig(profile, settings, { port, metricsPort, ...extra }), { port });
    const r = await http.get(`http://127.0.0.1:${web.port}/`, { proxy: { host: '127.0.0.1', port }, timeout: 8000 });
    const m = JSON.parse((await http.get(`http://127.0.0.1:${metricsPort}/debug/vars`)).body);
    return { body: r.body.toString(), status: r.status, stats: m.stats.outbound };
  } finally {
    await core.stop();
    web.close();
  }
}

function tlsIn(c) {
  return { security: 'tls', tlsSettings: { certificates: [c.json] } };
}

const cases = {
  'VLESS Reality Vision': async () => {
    const site = await S.tlsSite();
    const k = S.realityKeys();
    const srv = await S.xrayServer({
      protocol: 'vless',
      settings: { clients: [{ id: ID, flow: 'xtls-rprx-vision' }], decryption: 'none' },
      streamSettings: {
        network: 'raw', security: 'reality',
        realitySettings: { target: `127.0.0.1:${site.port}`, serverNames: ['test.vantage'], privateKey: k.privateKey, shortIds: ['ab12'] },
      },
    });
    return { srv, site, link: `vless://${ID}@127.0.0.1:${srv.port}?security=reality&sni=test.vantage&pbk=${k.publicKey}&sid=ab12&flow=xtls-rprx-vision&type=tcp&fp=chrome#r` };
  },
  'VLESS XHTTP TLS': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'vless', settings: { clients: [{ id: ID }], decryption: 'none' },
      streamSettings: { network: 'xhttp', ...tlsIn(c), xhttpSettings: { path: '/x' } },
    });
    return { srv, link: `vless://${ID}@127.0.0.1:${srv.port}?security=tls&sni=test.vantage&pcs=${c.sha256}&type=xhttp&path=%2Fx&extra=${enc('{"xPaddingBytes":"100-900"}')}#x` };
  },
  'VLESS gRPC TLS': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'vless', settings: { clients: [{ id: ID }], decryption: 'none' },
      streamSettings: { network: 'grpc', ...tlsIn(c), grpcSettings: { serviceName: 'svc' } },
    });
    return { srv, link: `vless://${ID}@127.0.0.1:${srv.port}?security=tls&sni=test.vantage&pcs=${c.sha256}&type=grpc&serviceName=svc&alpn=h2#g` };
  },
  'VLESS HTTPUpgrade': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'vless', settings: { clients: [{ id: ID }], decryption: 'none' },
      streamSettings: { network: 'httpupgrade', ...tlsIn(c), httpupgradeSettings: { path: '/up' } },
    });
    return { srv, link: `vless://${ID}@127.0.0.1:${srv.port}?security=tls&sni=test.vantage&pcs=${c.sha256}&type=httpupgrade&path=%2Fup#u` };
  },
  'VMess WebSocket TLS': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'vmess', settings: { clients: [{ id: ID }] },
      streamSettings: { network: 'ws', ...tlsIn(c), wsSettings: { path: '/ws' } },
    });
    const v = { v: '2', ps: 'w', add: '127.0.0.1', port: String(srv.port), id: ID, aid: '0', scy: 'auto', net: 'ws', path: '/ws', tls: 'tls', sni: 'test.vantage' };
    return { srv, link: `vmess://${Buffer.from(JSON.stringify(v)).toString('base64')}`, pins: c.sha256 };
  },
  'VMess mKCP с seed и заголовком': async () => {
    const srv = await S.xrayServer({
      protocol: 'vmess', settings: { clients: [{ id: ID }] },
      streamSettings: {
        network: 'kcp',
        finalmask: { udp: [{ type: 'mkcp-legacy', settings: { value: 'sEEd' } }, { type: 'mkcp-legacy', settings: { header: 'srtp' } }] },
      },
    });
    const v = { v: '2', ps: 'k', add: '127.0.0.1', port: srv.port, id: ID, aid: 0, net: 'kcp', type: 'srtp', path: 'sEEd' };
    return { srv, link: `vmess://${Buffer.from(JSON.stringify(v)).toString('base64')}` };
  },
  'Trojan TLS': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'trojan', settings: { clients: [{ password: 'p/a ss' }] },
      streamSettings: { network: 'raw', ...tlsIn(c) },
    });
    return { srv, link: `trojan://${enc('p/a ss')}@127.0.0.1:${srv.port}?sni=test.vantage&pcs=${c.sha256}#t` };
  },
  'Shadowsocks AEAD': async () => {
    const srv = await S.xrayServer({ protocol: 'shadowsocks', settings: { method: 'chacha20-ietf-poly1305', password: 'pw', network: 'tcp,udp' } });
    return { srv, link: `ss://${Buffer.from('chacha20-ietf-poly1305:pw').toString('base64')}@127.0.0.1:${srv.port}#s` };
  },
  'Shadowsocks 2022': async () => {
    const key = Buffer.alloc(16, 7).toString('base64');
    const srv = await S.xrayServer({ protocol: 'shadowsocks', settings: { method: '2022-blake3-aes-128-gcm', password: key, network: 'tcp,udp' } });
    return { srv, link: `ss://2022-blake3-aes-128-gcm:${enc(key)}@127.0.0.1:${srv.port}#s` };
  },
  'Hysteria2 с salamander': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'hysteria', settings: { version: 2, clients: [{ auth: 'pw', email: 'a' }] },
      streamSettings: {
        network: 'hysteria', security: 'tls', tlsSettings: { certificates: [c.json], alpn: ['h3'] },
        hysteriaSettings: { version: 2, auth: 'pw' },
        finalmask: { udp: [{ type: 'salamander', settings: { password: 'obfspass' } }] },
      },
    });
    return { srv, link: `hy2://pw@127.0.0.1:${srv.port}/?sni=test.vantage&pinSHA256=${c.sha256}&obfs=salamander&obfs-password=obfspass#h` };
  },
  'Hysteria2 со сменой портов': async (c) => {
    const srv = await S.xrayServer({
      protocol: 'hysteria', settings: { version: 2, clients: [{ auth: 'pw', email: 'a' }] },
      streamSettings: { network: 'hysteria', security: 'tls', tlsSettings: { certificates: [c.json], alpn: ['h3'] }, hysteriaSettings: { version: 2, auth: 'pw' } },
    });
    // Основной порт закрыт: ответить может только порт из mport.
    return { srv, link: `hy2://pw@127.0.0.1:9/?sni=test.vantage&pinSHA256=${c.sha256}&mport=${srv.port}-${srv.port}#hop` };
  },
  'SOCKS с паролем': async () => {
    const srv = await S.xrayServer({ protocol: 'socks', settings: { auth: 'password', accounts: [{ user: 'a', pass: 'b' }] } });
    return { srv, link: `socks://${Buffer.from('a:b').toString('base64')}@127.0.0.1:${srv.port}#so` };
  },
};

for (const [name, make] of Object.entries(cases)) {
  test(`трафик проходит: ${name}`, { skip, timeout: 40000 }, async () => {
    const { srv, site, link, pins } = await make(S.cert());
    try {
      const r = await fetchThrough(parseLink(link), viaProxy, { pins });
      assert.equal(r.body, 'vantage-ok');
      assert.ok(r.stats.proxy.downlink > 0, 'счётчик трафика растёт');
    } finally {
      await srv.close();
      if (site) site.close();
    }
  });
}

test('трафик проходит: WireGuard', { skip, timeout: 40000 }, async () => {
  const web = await S.webServer();
  const server = S.wgKeys();
  const client = S.wgKeys();
  const psk = Buffer.alloc(32, 9).toString('base64');
  const srv = await S.xrayServer(
    { protocol: 'wireguard', settings: { secretKey: server.privateKey, address: ['10.9.0.1/32'], noKernelTun: true, peers: [{ publicKey: client.publicKey, preSharedKey: psk, allowedIPs: ['10.9.0.2/32'] }] } },
    { ...S.allowAll, settings: { ...S.allowAll.settings, redirect: `127.0.0.1:${web.port}` } },
  );
  const port = await freePort();
  const core = new CoreProcess(S.xray);
  try {
    const link = `wireguard://${enc(client.privateKey)}@127.0.0.1:${srv.port}?publickey=${enc(server.publicKey)}&presharedkey=${enc(psk)}&address=${enc('10.9.0.2/32')}&mtu=1380&reserved=0,0,0#wg`;
    await core.start(buildConfig(parseLink(link), defaults(), { port, metricsPort: await freePort() }), { port });
    const r = await http.get('http://9.9.9.9/', { proxy: { host: '127.0.0.1', port }, timeout: 12000 });
    assert.equal(r.body.toString(), 'vantage-ok');
  } finally {
    await core.stop();
    await srv.close();
    web.close();
  }
});

test('фрагментация TLS не ломает подключение', { skip, timeout: 40000 }, async () => {
  const { srv, link } = await cases['Trojan TLS'](S.cert());
  try {
    assert.equal((await fetchThrough(parseLink(link), { ...viaProxy, fragment: true })).body, 'vantage-ok');
  } finally {
    await srv.close();
  }
});

test('JSON-подписка старого образца приводится к новой схеме', { skip, timeout: 40000 }, async () => {
  const c = S.cert();
  const { srv } = await cases['VMess WebSocket TLS'](c);
  try {
    const body = JSON.stringify([{
      remarks: '🇫🇷 Париж',
      log: { loglevel: 'warning' },
      inbounds: [{ tag: 'socks', port: 10808, protocol: 'socks' }],
      outbounds: [
        {
          tag: 'proxy', protocol: 'vmess', mux: { enabled: false },
          settings: { vnext: [{ address: '127.0.0.1', port: srv.port, users: [{ id: ID, alterId: 0, security: 'auto' }] }] },
          streamSettings: { network: 'ws', security: 'tls', tlsSettings: { allowInsecure: true, serverName: 'test.vantage' }, wsSettings: { path: '/ws' } },
        },
        { tag: 'direct', protocol: 'freedom' },
        { tag: 'block', protocol: 'blackhole' },
      ],
      routing: { rules: [{ type: 'field', inboundTag: ['socks'], outboundTag: 'proxy' }] },
    }]);
    const { profiles } = parseBody(body);
    assert.equal(profiles[0].name, 'Париж');
    assert.equal(profiles[0].country, 'FR');
    assert.equal(profiles[0].insecure, true);
    const r = await fetchThrough(profiles[0], viaProxy, { pins: c.sha256 });
    assert.equal(r.body, 'vantage-ok');
  } finally {
    await srv.close();
  }
});

test('ядро принимает все режимы маршрутов', { skip, timeout: 60000 }, async () => {
  const p = parseLink(`vless://${ID}@server.example:443?security=tls#m`);
  for (const route of ['all', 'ru', 'blocked']) {
    const port = await freePort();
    const core = new CoreProcess(S.xray);
    const settings = {
      ...defaults(), route, blockAds: true, fragment: true, ipv6: true,
      rulesProxy: 'youtube.com\n8.8.8.8', rulesDirect: 'geosite:steam\n10.1.0.0/16', rulesBlock: 'keyword:tracker',
    };
    const cfg = buildConfig(p, settings, { port, metricsPort: await freePort() });
    await core.start(cfg, { port });
    await core.stop();
  }
});

test('правило «заблокировать» действует', { skip, timeout: 40000 }, async () => {
  const { srv, link } = await cases['Shadowsocks AEAD']();
  try {
    const r = await fetchThrough(parseLink(link), { ...defaults(), rulesBlock: '127.0.0.1' }).catch(() => ({ body: '' }));
    assert.notEqual(r.body, 'vantage-ok');
  } finally {
    await srv.close();
  }
});

test('проверка многих серверов одним ядром', { skip, timeout: 40000 }, async () => {
  const good = await cases['Shadowsocks AEAD']();
  const web = await S.webServer();
  const port = await freePort();
  const core = new CoreProcess(S.xray);
  try {
    const profiles = [parseLink(good.link), parseLink(`ss://${Buffer.from('aes-128-gcm:x').toString('base64')}@127.0.0.1:${await freePort()}#dead`)];
    await core.start(buildProbeConfig(profiles, defaults(), { port }), { port });
    const via = (i) => http.get(`http://127.0.0.1:${web.port}/`, { timeout: 3000, proxy: { host: '127.0.0.1', port, user: `u${i}`, pass: 'x' } });
    assert.equal((await via(0)).body.toString(), 'vantage-ok');
    const dead = await via(1).then((r) => r.status, () => 0);
    assert.notEqual(dead, 200);
  } finally {
    await core.stop();
    await good.srv.close();
    web.close();
  }
});

test('понятные причины отказа ядра', { skip, timeout: 20000 }, async () => {
  const core = new CoreProcess(S.xray);
  const port = await freePort();
  const cfg = buildConfig(parseLink(`vless://${ID}@vpn.vantage-test.com:443#plain`), defaults(), { port, metricsPort: await freePort() });
  await assert.rejects(core.start(cfg, { port }), /без шифрования/);
});
