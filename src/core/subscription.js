'use strict';

const { parseLink, isLink, b64decode, looksBase64, LinkError } = require('./links');
const { parseJsonProfile, isXrayConfig } = require('./json-config');

function dedupe(profiles) {
  const seen = new Map();
  for (const p of profiles) {
    const n = seen.get(p.id) || 0;
    seen.set(p.id, n + 1);
    if (n) p.id = `${p.id}-${n}`;
  }
  return profiles;
}

// Возвращает { profiles, skipped: [{reason}], meta } для любого текста:
// списка ссылок, base64 или JSON.
function parseBody(text) {
  const body = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!body) return { profiles: [], skipped: [], meta: {} };

  if (/^[[{]/.test(body)) {
    let data = null;
    try {
      data = JSON.parse(body);
    } catch {
      throw new LinkError('JSON повреждён: его не удалось прочитать');
    }
    return parseJson(data);
  }

  let plain = body;
  if (!/:\/\//.test(body) && looksBase64(body)) plain = b64decode(body);
  if (/^[[{]/.test(plain.trim())) return parseBody(plain);

  const meta = {};
  const profiles = [];
  const skipped = [];
  for (const raw of plain.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^#\s*([a-z-]+)\s*:\s*(.+)$/i);
    if (m) {
      meta[m[1].toLowerCase()] = m[2].trim();
      continue;
    }
    if (!isLink(line)) continue;
    try {
      profiles.push(parseLink(line));
    } catch (e) {
      skipped.push({ reason: e.message });
    }
  }
  if (!profiles.length && !skipped.length) {
    if (/^\s*proxies\s*:/m.test(plain)) {
      throw new LinkError('Это подписка в формате Clash. Попросите у провайдера обычную ссылку (для Xray или Happ)');
    }
    if (/^\s*<(!doctype|html)/i.test(plain)) {
      throw new LinkError('По ссылке открылась веб-страница, а не подписка');
    }
  }
  return { profiles: dedupe(profiles), skipped, meta };
}

function parseJson(data) {
  const items = Array.isArray(data) ? data : [data];
  if (items.length && items.every((x) => typeof x === 'string')) return parseBody(items.join('\n'));
  if (!items.some(isXrayConfig)) {
    if (items.some((x) => x && Array.isArray(x.outbounds))) {
      throw new LinkError('Это конфиг sing-box. Нужна подписка для Xray');
    }
    throw new LinkError('В JSON нет серверов Xray');
  }
  const profiles = [];
  const skipped = [];
  items.forEach((item, i) => {
    try {
      if (!isXrayConfig(item)) throw new LinkError('Неизвестный элемент в JSON');
      profiles.push(parseJsonProfile(item, i));
    } catch (e) {
      skipped.push({ reason: e.message });
    }
  });
  return { profiles: dedupe(profiles), skipped, meta: {} };
}

function decodeHeader(v) {
  if (!v) return '';
  let s = String(v);
  if (/^base64:/i.test(s)) return b64decode(s.slice(7)).trim();
  // Node отдаёт заголовки в latin1, а панели часто шлют туда UTF-8.
  if (/[\u0080-\u00ff]/.test(s)) s = Buffer.from(s, 'latin1').toString('utf8');
  return s.trim();
}

function parseUserInfo(v) {
  if (!v) return null;
  const o = {};
  for (const part of String(v).split(/[;,]/)) {
    const [k, val] = part.split('=').map((x) => x && x.trim());
    if (k && val !== undefined && val !== '') o[k.toLowerCase()] = Number(val);
  }
  const num = (x) => (Number.isFinite(x) && x > 0 ? x : 0);
  const info = { used: num(o.upload) + num(o.download), total: num(o.total), expire: num(o.expire) };
  return info.used || info.total || info.expire ? info : null;
}

const webUrl = (v) => (/^https?:\/\//i.test(v || '') ? v : '');

// Сведения о подписке приходят в заголовках ответа или строками «#ключ: …».
function readMeta(headers, bodyMeta) {
  const get = (k) => decodeHeader(headers[k] || bodyMeta[k]);
  let title = get('profile-title');
  if (!title) {
    const cd = String(headers['content-disposition'] || '');
    const m = cd.match(/filename\*=UTF-8''([^;]+)/i) || cd.match(/filename="?([^";]+)"?/i);
    if (m) {
      try {
        title = decodeURIComponent(m[1]);
      } catch {
        title = m[1];
      }
    }
  }
  const support = get('support-url');
  return {
    title: title.slice(0, 80),
    announce: get('announce').slice(0, 400),
    support: webUrl(support) || (/^(tg|mailto):/i.test(support) ? support : ''),
    page: webUrl(get('profile-web-page-url')),
    updateHours: Math.min(Math.max(Number(get('profile-update-interval')) || 0, 0), 720),
    info: parseUserInfo(get('subscription-userinfo')),
  };
}

// Ссылки-обёртки: happ://add/https://…, vantage://add/…, v2raytun://import/…
function unwrapDeepLink(text) {
  const s = String(text || '').trim();
  const m = s.match(/^(happ|vantage|v2raytun|streisand|hiddify|v2box):\/\/([^/?]+)\/?\??(.*)$/i);
  if (!m) return s;
  if (/^crypt/i.test(m[2])) {
    throw new LinkError('Это зашифрованная ссылка Happ. Открыть её может только Happ; попросите обычную ссылку подписки');
  }
  let rest = m[3] || '';
  if (!rest && /^(https?|[a-z0-9]+):/i.test(m[2])) [, , rest] = m;
  const q = rest.match(/(?:^|&)url=([^&]+)/);
  if (q) [, rest] = q;
  try {
    if (/^[a-z0-9]+%3a/i.test(rest)) rest = decodeURIComponent(rest);
  } catch { /* оставляем как есть */ }
  if (!/:\/\//.test(rest) && looksBase64(rest)) {
    const d = b64decode(rest);
    if (/:\/\//.test(d)) rest = d;
  }
  return rest;
}

module.exports = { parseBody, readMeta, parseUserInfo, decodeHeader, unwrapDeepLink };
