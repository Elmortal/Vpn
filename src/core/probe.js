'use strict';

const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const tls = require('tls');
const http = require('./http');
const { CoreProcess, freePort } = require('./core-process');
const { buildProbeConfig } = require('./xray-config');
const { isIp } = require('./links');

const PROBE_URL = 'http://www.gstatic.com/generate_204';
const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';

async function pool(items, size, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

function tcpPing(host, port, timeout = 4000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    let t = Date.now();
    s.once('lookup', () => { t = Date.now(); });
    const done = (ms) => {
      s.destroy();
      resolve(ms);
    };
    s.setTimeout(timeout, () => done(-1));
    s.once('connect', () => done(Math.max(1, Date.now() - t)));
    s.once('error', () => done(-1));
  });
}

// allowInsecure из ядра убрали. Если провайдер просит не проверять
// сертификат, узнаём его отпечаток и закрепляем: защита от подмены не хуже,
// чем была при allowInsecure, а подключение работает.
function certPin(profile, timeout = 6000) {
  const t = (profile.outbound.streamSettings || {}).tlsSettings || {};
  return new Promise((resolve) => {
    const s = tls.connect({
      host: profile.address,
      port: profile.port,
      servername: t.serverName && !isIp(t.serverName) ? t.serverName : undefined,
      rejectUnauthorized: false,
      ALPNProtocols: ['h2', 'http/1.1'],
    });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeout, () => done(null));
    s.once('error', () => done(null));
    s.once('secureConnect', () => {
      const c = s.getPeerCertificate();
      done(c && c.raw ? crypto.createHash('sha256').update(c.raw).digest('hex') : null);
    });
  });
}

// Проверка «по-настоящему»: запрос через каждый сервер. onResult(id, ms),
// где ms = -1, если сервер не работает.
async function probeThroughCore({ exe, helper, profiles, settings, onResult, signal, url = PROBE_URL }) {
  const pins = {};
  await pool(profiles.filter((p) => p.insecure && !p.udp), 16, async (p) => {
    const pin = await certPin(p);
    if (pin) pins[p.id] = pin;
  });

  async function batch(list) {
    if (!list.length || (signal && signal.aborted)) return;
    const core = new CoreProcess(exe, helper);
    const port = await freePort();
    try {
      await core.start(buildProbeConfig(list, settings, { port, pins }), { port });
    } catch {
      // Один негодный сервер роняет весь конфиг, поэтому ищем его делением.
      if (list.length === 1) {
        onResult(list[0].id, -1);
        return;
      }
      const mid = list.length >> 1;
      await batch(list.slice(0, mid));
      await batch(list.slice(mid));
      return;
    }
    try {
      await pool(list.map((p, i) => ({ p, i })), 24, async ({ p, i }) => {
        if (signal && signal.aborted) return;
        const t = Date.now();
        let ms = -1;
        try {
          const r = await http.get(url, { proxy: { host: '127.0.0.1', port, user: `u${i}`, pass: 'x' }, timeout: 8000, signal });
          if (r.status < 400) ms = Math.max(1, Date.now() - t);
        } catch { /* сервер не ответил */ }
        if (!(signal && signal.aborted)) onResult(p.id, ms);
      });
    } finally {
      await core.stop();
    }
  }
  await batch(profiles);
}

async function probeTcp({ profiles, onResult, signal }) {
  await pool(profiles, 32, async (p) => {
    if (signal && signal.aborted) return;
    const ms = p.udp || !p.port ? 0 : await tcpPing(p.address, p.port);
    if (!(signal && signal.aborted)) onResult(p.id, ms);
  });
}

// После подключения: работает ли сервер и какой у нас теперь адрес.
async function checkConnection(port, { timeout = 10000, traceUrl = TRACE_URL, url = PROBE_URL } = {}) {
  const proxy = { host: '127.0.0.1', port };
  const t = Date.now();
  try {
    const r = await http.get(traceUrl, { proxy, timeout });
    const ms = Date.now() - t;
    const kv = Object.fromEntries(r.body.toString().split('\n').map((l) => l.split('=')));
    if (r.status === 200 && kv.ip) return { ok: true, ms, ip: kv.ip, country: /^[A-Z]{2}$/.test(kv.loc || '') ? kv.loc : null };
  } catch { /* Cloudflare может быть закрыт, пробуем второй адрес */ }
  const t2 = Date.now();
  try {
    const r = await http.get(url, { proxy, timeout });
    if (r.status < 400) return { ok: true, ms: Date.now() - t2, ip: null, country: null };
  } catch { /* ниже */ }
  return { ok: false };
}

async function resolves(host) {
  if (!host || isIp(host)) return true;
  try {
    await dns.lookup(host);
    return true;
  } catch {
    return false;
  }
}

module.exports = { probeThroughCore, probeTcp, checkConnection, certPin, tcpPing, resolves, PROBE_URL };
