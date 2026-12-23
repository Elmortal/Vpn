'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { CoreProcess, freePort } = require('../src/core/core-process');

const root = path.join(__dirname, '..');
const candidates = [
  process.env.XRAY_BIN,
  path.join(root, 'resources', 'core', 'x64', 'xray.exe'),
  path.join(root, 'resources', 'core', 'x64', 'xray'),
].filter(Boolean);
const xray = candidates.find((p) => fs.existsSync(p)) || null;

const run = (...args) => execFileSync(xray, args, { encoding: 'utf8' });

let certCache;
function cert() {
  if (!certCache) {
    const j = JSON.parse(run('tls', 'cert', '-domain=test.vantage', '-name=test.vantage', '-expire=240h'));
    const pem = j.certificate.join('\n');
    const der = Buffer.from(j.certificate.filter((l) => !l.startsWith('-----')).join(''), 'base64');
    certCache = {
      json: { certificate: j.certificate, key: j.key },
      cert: pem,
      // Xray подписывает блок PKCS#8 меткой «RSA PRIVATE KEY», Node такое не читает.
      key: j.key.join('\n').replace(/RSA PRIVATE KEY/g, 'PRIVATE KEY'),
      sha256: crypto.createHash('sha256').update(der).digest('hex'),
    };
  }
  return certCache;
}

function realityKeys() {
  const out = run('x25519');
  const get = (re) => (out.match(re) || [])[1];
  return {
    privateKey: get(/Private\s?Key:\s*(\S+)/i),
    publicKey: get(/(?:Public\s?Key|Password)[^:]*:\s*(\S+)/i),
  };
}

// Обычные ключи Curve25519 в том виде, в каком их пишут в конфигах WireGuard.
function wgKeys() {
  const k = crypto.generateKeyPairSync('x25519');
  const raw = (key, type) => key.export({ type, format: 'der' }).subarray(-32).toString('base64');
  return { privateKey: raw(k.privateKey, 'pkcs8'), publicKey: raw(k.publicKey, 'spki') };
}

function listen(server, host = '127.0.0.1') {
  return new Promise((resolve) => { server.listen(0, host, () => resolve(server.address().port)); });
}

async function webServer(body = 'vantage-ok') {
  const s = http.createServer((req, res) => res.end(body));
  const port = await listen(s);
  return { port, close: () => s.close() };
}

async function tlsSite() {
  const c = cert();
  const s = https.createServer({ key: c.key, cert: c.cert, minVersion: 'TLSv1.3', ALPNProtocols: ['h2', 'http/1.1'] }, (q, r) => r.end('site'));
  const port = await listen(s);
  return { port, close: () => s.close() };
}

const allowAll = { tag: 'out', protocol: 'freedom', settings: { firewall: [{ action: 'allow' }] } };

// Настоящий сервер Xray, к которому подключается клиент.
async function xrayServer(inbound, outbound = allowAll) {
  const port = await freePort();
  const probe = await freePort();
  const core = new CoreProcess(xray);
  await core.start({
    log: { logLevel: 'warning' },
    inbounds: [
      { listen: '127.0.0.1', port, ...inbound },
      { listen: '127.0.0.1', port: probe, protocol: 'mixed', settings: {} },
    ],
    outbounds: [outbound],
  }, { port: probe });
  return { port, core, close: () => core.stop() };
}

module.exports = { xray, run, cert, realityKeys, wgKeys, webServer, tlsSite, xrayServer, allowAll, listen };
