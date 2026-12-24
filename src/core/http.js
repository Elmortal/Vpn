'use strict';

// Небольшой HTTP-клиент: нужен свой, потому что запросы должны уметь ходить
// через локальный прокси ядра и проверять TLS по корням, встроенным в Node.
// На Windows 7 без обновлений системный TLS 1.2 и корневые сертификаты
// обычно непригодны.

const http = require('http');
const https = require('https');
const tls = require('tls');
const zlib = require('zlib');

class HttpError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function proxyAuth(proxy) {
  return proxy.user ? { 'Proxy-Authorization': `Basic ${Buffer.from(`${proxy.user}:${proxy.pass}`).toString('base64')}` } : {};
}

function connectTunnel(proxy, host, port, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: proxy.host, port: proxy.port, method: 'CONNECT', path: `${host}:${port}`,
      headers: { Host: `${host}:${port}`, ...proxyAuth(proxy) }, agent: false,
    });
    const timer = setTimeout(() => req.destroy(new HttpError('Время ожидания истекло', 'ETIMEDOUT')), timeout);
    req.once('connect', (res, socket) => {
      clearTimeout(timer);
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new HttpError(`Прокси ответил ${res.statusCode}`, 'EPROXY'));
        return;
      }
      resolve(socket);
    });
    req.once('response', (res) => {
      clearTimeout(timer);
      res.resume();
      reject(new HttpError(`Прокси ответил ${res.statusCode}`, 'EPROXY'));
    });
    req.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    req.end();
  });
}

async function open(url, opts) {
  const u = new URL(url);
  const secure = u.protocol === 'https:';
  if (!secure && u.protocol !== 'http:') throw new HttpError('Нужна ссылка http или https', 'EPROTOCOL');
  const port = Number(u.port) || (secure ? 443 : 80);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const timeout = opts.timeout || 15000;
  const headers = { Host: u.host, 'Accept-Encoding': 'gzip, deflate, br', ...opts.headers };
  let req;
  if (opts.proxy && secure) {
    const raw = await connectTunnel(opts.proxy, u.hostname, port, timeout);
    const socket = tls.connect({ socket: raw, host, servername: /^[\d.]+$|:/.test(host) ? undefined : host, ca: opts.ca });
    // Обрыв после ответа, например при отключении VPN, уже никого не касается.
    for (const s of [raw, socket]) s.on('error', () => {});
    // Без agent: с ним Node не смотрит на createConnection и идёт мимо прокси.
    req = https.request({ host, port, path: u.pathname + u.search, method: 'GET', headers, createConnection: () => socket });
  } else if (opts.proxy) {
    req = http.request({
      host: opts.proxy.host, port: opts.proxy.port, path: url, method: 'GET',
      headers: { ...headers, ...proxyAuth(opts.proxy) }, agent: false,
    });
  } else {
    req = (secure ? https : http).request({
      host, port, path: u.pathname + u.search, method: 'GET', headers, agent: false, ca: opts.ca,
    });
  }
  return new Promise((resolve, reject) => {
    req.setTimeout(timeout, () => req.destroy(new HttpError('Время ожидания истекло', 'ETIMEDOUT')));
    if (opts.signal) {
      if (opts.signal.aborted) req.destroy(new HttpError('Отменено', 'ECANCELED'));
      opts.signal.addEventListener('abort', () => req.destroy(new HttpError('Отменено', 'ECANCELED')), { once: true });
    }
    req.once('response', resolve);
    req.on('error', reject);
    req.end();
  });
}

async function openFollow(url, opts) {
  let current = url;
  for (let i = 0; i < 6; i++) {
    const res = await open(current, opts);
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.resume();
      const next = new URL(res.headers.location, current).toString();
      if (isSecureDowngrade(current, next)) {
        throw new HttpError('Сервер перенаправил с https на незащищённый адрес', 'EDOWNGRADE');
      }
      current = next;
      continue;
    }
    return res;
  }
  throw new HttpError('Слишком много перенаправлений', 'EREDIRECT');
}

// Схему в адресе могут написать и заглавными, поэтому сравниваем разобранную.
function isSecureDowngrade(from, to) {
  return new URL(from).protocol === 'https:' && new URL(to, from).protocol !== 'https:';
}

function decoded(res) {
  const enc = String(res.headers['content-encoding'] || '').toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') return res.pipe(zlib.createGunzip());
  if (enc === 'deflate') return res.pipe(zlib.createInflate());
  if (enc === 'br') return res.pipe(zlib.createBrotliDecompress());
  return res;
}

async function get(url, opts = {}) {
  const res = await openFollow(url, opts);
  const max = opts.maxSize || 24 * 1024 * 1024;
  const stream = decoded(res);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    const fail = (e) => {
      res.destroy();
      reject(e);
    };
    res.once('error', fail);
    res.once('aborted', () => fail(new HttpError('Соединение оборвалось', 'ECONNRESET')));
    stream.once('error', fail);
    stream.on('data', (c) => {
      size += c.length;
      if (size > max) fail(new HttpError('Ответ слишком большой', 'ETOOBIG'));
      else chunks.push(c);
    });
    stream.once('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  });
}

// Поток без распаковки, для скачивания файлов обновления.
const stream = (url, opts = {}) => openFollow(url, { ...opts, headers: { ...opts.headers, 'Accept-Encoding': 'identity' } });

function explain(e) {
  const code = (e && e.code) || '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'Адрес не найден. Проверьте ссылку и подключение к интернету';
  if (code === 'ECONNREFUSED') return 'Сервер отказал в соединении';
  if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'Сервер не ответил вовремя';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'Соединение оборвалось';
  if (/^CERT_|CERT|SELF_SIGNED|UNABLE_TO/.test(code)) return 'Сертификат сайта не прошёл проверку. Проверьте дату и время на компьютере';
  return (e && e.message) || 'Неизвестная ошибка';
}

module.exports = { get, stream, explain, HttpError, isSecureDowngrade };
