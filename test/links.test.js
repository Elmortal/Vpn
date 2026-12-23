'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseLink } = require('../src/core/links');
const { parseBody, readMeta, unwrapDeepLink } = require('../src/core/subscription');
const { splitName } = require('../src/core/names');
const { parseRules } = require('../src/core/xray-config');

const ID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
const PBK = 'tMcvIf9Wwd9FI9C70yLd59MOOGTPUoH4IOI7Ic1Ttzw';
const b64 = (s) => Buffer.from(s).toString('base64');

test('VLESS Reality', () => {
  const p = parseLink(`vless://${ID}@example.com:443?security=reality&sni=www.site.com&fp=firefox&pbk=${PBK}&sid=ab12&flow=xtls-rprx-vision&type=tcp#%F0%9F%87%A9%F0%9F%87%AA%20%D0%93%D0%B5%D1%80%D0%BC%D0%B0%D0%BD%D0%B8%D1%8F`);
  assert.equal(p.country, 'DE');
  assert.equal(p.name, 'Германия');
  assert.deepEqual(p.outbound.settings, {
    address: 'example.com', port: 443, id: ID, encryption: 'none', flow: 'xtls-rprx-vision',
  });
  assert.equal(p.outbound.streamSettings.network, 'raw');
  assert.equal(p.outbound.streamSettings.realitySettings.password, PBK);
  assert.equal(p.outbound.streamSettings.realitySettings.fingerprint, 'firefox');
});

test('XHTTP сохраняет extra', () => {
  const extra = encodeURIComponent(JSON.stringify({ xPaddingBytes: '100-1000', scMaxEachPostBytes: 1000000 }));
  const p = parseLink(`vless://${ID}@[2001:db8::1]:8443?security=tls&sni=a.b&type=xhttp&path=%2Fx&mode=packet-up&extra=${extra}#x`);
  assert.equal(p.address, '2001:db8::1');
  assert.equal(p.outbound.streamSettings.xhttpSettings.extra.xPaddingBytes, '100-1000');
});

test('VMess: число в порту, путь ws', () => {
  const p = parseLink(`vmess://${b64(JSON.stringify({ v: '2', ps: '🇳🇱 NL', add: 'h.example', port: 443, id: ID, aid: 0, net: 'ws', host: 'cdn.example', path: '/ws?ed=2048', tls: 'tls' }))}`);
  assert.equal(p.outbound.streamSettings.wsSettings.path, '/ws?ed=2048');
  assert.equal(p.outbound.streamSettings.tlsSettings.serverName, 'cdn.example');
  assert.equal(p.country, 'NL');
});

test('VMess с alterId отклоняется понятно', () => {
  assert.throws(() => parseLink(`vmess://${b64(JSON.stringify({ add: 'h', port: 1, id: ID, aid: 64 }))}`), /alterId/);
});

test('Shadowsocks: три варианта записи', () => {
  const a = parseLink(`ss://${b64('aes-256-gcm:p@ss:w')}@1.2.3.4:8388#a`);
  const b = parseLink(`ss://${b64('aes-256-gcm:p@ss:w@1.2.3.4:8388')}#b`);
  const c = parseLink('ss://2022-blake3-aes-128-gcm:QUJDREVGR0hJSktMTU5PUA%3D%3D@1.2.3.4:8388#c');
  assert.equal(a.outbound.settings.password, 'p@ss:w');
  assert.deepEqual(a.outbound.settings, b.outbound.settings);
  assert.equal(c.outbound.settings.password, 'QUJDREVGR0hJSktMTU5PUA==');
});

test('Hysteria2: диапазон портов, salamander, insecure', () => {
  const p = parseLink('hysteria2://pa%2Fss@h.example:443,20000-30000/?insecure=1&obfs=salamander&obfs-password=qwe&sni=real.site#h');
  const s = p.outbound.streamSettings;
  assert.equal(p.port, 443);
  assert.equal(s.hysteriaSettings.auth, 'pa/ss');
  assert.deepEqual(s.finalmask.udp.map((m) => m.type), ['salamander', 'udphop']);
  assert.equal(p.insecure, true);
  assert.equal(p.udp, true);
});

test('Подписка: base64, комментарии и чужие протоколы', () => {
  const text = `#profile-title: Моя\nvless://${ID}@a.b:443?security=tls#1\nvless://${ID}@a.b:443?security=tls#2\ntuic://x@y:1#t\n`;
  const r = parseBody(b64(text));
  assert.equal(r.profiles.length, 2);
  assert.notEqual(r.profiles[0].id, r.profiles[1].id);
  assert.match(r.skipped[0].reason, /tuic/);
  assert.equal(r.meta['profile-title'], 'Моя');
});

test('Подписка: Clash, HTML и sing-box объясняются', () => {
  assert.throws(() => parseBody('proxies:\n  - name: a'), /Clash/);
  assert.throws(() => parseBody('<!DOCTYPE html><html>'), /веб-страница/);
  assert.throws(() => parseBody('{"outbounds":[{"type":"vless"}]}'), /sing-box/);
});

test('Заголовки подписки', () => {
  const m = readMeta({
    'profile-title': `base64:${b64('Мой VPN')}`,
    'subscription-userinfo': 'upload=1; download=2; total=10; expire=1798761600',
    'support-url': 'https://t.me/x',
    'profile-update-interval': '12',
    'profile-web-page-url': 'javascript:alert(1)',
  }, {});
  assert.equal(m.title, 'Мой VPN');
  assert.deepEqual(m.info, { used: 3, total: 10, expire: 1798761600 });
  assert.equal(m.updateHours, 12);
  assert.equal(m.page, '');
});

test('Обёртки ссылок', () => {
  assert.equal(unwrapDeepLink('happ://add/https://s.example/abc'), 'https://s.example/abc');
  assert.equal(unwrapDeepLink('vantage://add/https%3A%2F%2Fs.example%2Fabc'), 'https://s.example/abc');
  assert.equal(unwrapDeepLink('https://s.example/abc'), 'https://s.example/abc');
  assert.throws(() => unwrapDeepLink('happ://crypt4/AAAA'), /зашифрованная/);
});

test('Флаги и страны', () => {
  assert.deepEqual(splitName('🇫🇮 | Хельсинки ⚡'), { country: 'FI', name: 'Хельсинки ⚡' });
  assert.equal(splitName('Германия 2').country, 'DE');
  assert.equal(splitName('UK-3 fast').country, 'GB');
  assert.equal(splitName('Fast node').country, null);
});

test('Свои правила маршрутов', () => {
  const r = parseRules('youtube.com\n*.google.com\nhttps://пример.рф/страница\n10.0.0.0/8\n2001:db8::/32\ngeosite:telegram\ngeoip:ru\n# комментарий\nплохо!!! строка\n999.1.1.1');
  assert.deepEqual(r.domain, ['domain:youtube.com', 'domain:google.com', 'domain:xn--e1afmkfd.xn--p1ai', 'geosite:telegram']);
  assert.deepEqual(r.ip, ['10.0.0.0/8', '2001:db8::/32', 'geoip:ru']);
  assert.deepEqual(r.bad, ['плохо!!! строка', '999.1.1.1']);
});
