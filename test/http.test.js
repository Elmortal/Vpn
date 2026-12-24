'use strict';

const test = require('node:test');
const assert = require('node:assert');
const https = require('https');
const net = require('net');
const http = require('../src/core/http');
const S = require('./support');

// Прокси, который ведёт любой адрес на один порт. Имя test.vantage знает
// только он: запрос мимо прокси не нашёл бы такого сайта.
async function tunnel(target) {
  const open = new Set();
  const asked = [];
  const s = net.createServer((c) => {
    open.add(c);
    c.on('close', () => open.delete(c));
    c.on('error', () => {});
    c.once('data', (d) => {
      asked.push(String(d).split(' ')[1]);
      const up = net.connect(target, '127.0.0.1', () => {
        c.write('HTTP/1.1 200 OK\r\n\r\n');
        c.pipe(up);
        up.pipe(c);
      });
      up.on('error', () => {});
      up.on('close', () => c.destroy());
      c.on('close', () => up.destroy());
    });
  });
  const port = await S.listen(s);
  return {
    proxy: { host: '127.0.0.1', port }, asked, open,
    close: () => { for (const c of open) c.destroy(); s.close(); },
  };
}

test('https идёт через прокси и не оставляет открытых соединений', async () => {
  const c = S.cert();
  const site = https.createServer({ key: c.key, cert: c.cert }, (q, r) => {
    if (q.url === '/') {
      r.writeHead(302, { location: '/дальше'.replace(/[^/]+/, encodeURIComponent), 'content-length': 0 });
      r.end();
    } else r.end('через прокси');
  });
  const port = await S.listen(site);
  const t = await tunnel(port);
  try {
    const url = `https://test.vantage:${port}/`;
    const r = await http.get(url, { proxy: t.proxy, ca: c.cert, timeout: 5000 });
    assert.equal(r.body.toString(), 'через прокси');
    assert.deepEqual(t.asked, [`test.vantage:${port}`, `test.vantage:${port}`]);
    // Забытое соединение оборвалось бы при отключении VPN непойманной ошибкой.
    await new Promise((ok) => { setTimeout(ok, 300); });
    assert.equal(t.open.size, 0);

    // Чужой сертификат не принимается и через прокси.
    await assert.rejects(http.get(url, { proxy: t.proxy, timeout: 5000 }), /self.signed certificate/);
  } finally {
    t.close();
    site.close();
  }
});

test('молчащий сайт за прокси не держит запрос вечно', async () => {
  const silent = net.createServer((c) => c.on('error', () => {}).resume());
  const port = await S.listen(silent);
  const t = await tunnel(port);
  try {
    await assert.rejects(http.get(`https://test.vantage:${port}/`, { proxy: t.proxy, timeout: 500 }), (e) => e.code === 'ETIMEDOUT');
  } finally {
    t.close();
    silent.close();
  }
});
