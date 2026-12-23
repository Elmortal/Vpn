'use strict';

// Разбор ссылок вида vless://, vmess://, trojan://, ss://, hysteria2://,
// socks:// и wireguard:// в исходящее подключение Xray.
//
// Схема настроек соответствует Xray 26.x: адрес и ключи лежат прямо в
// settings (вложенные vnext/servers удалены), allowInsecure удалён.

const crypto = require('crypto');
const { splitName } = require('./names');

class LinkError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'LinkError';
    this.code = code || 'invalid';
  }
}

const SCHEMES = /^(vless|vmess|trojan|ss|hysteria2|hy2|socks|socks5|wireguard|wg):\/\//i;
const FOREIGN = /^(tuic|hysteria|ssr|anytls|snell|naive\+https|naive|juicity|mieru|ssh|awg|vpn):\/\//i;

const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

function b64decode(s) {
  const clean = String(s).trim().replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  return Buffer.from(clean, 'base64').toString('utf8');
}

function looksBase64(s) {
  const clean = String(s).replace(/\s+/g, '');
  return clean.length > 0 && /^[A-Za-z0-9+/_-]+={0,2}$/.test(clean);
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// Встроенный URL ломается на диапазонах портов и на «/», «+», «=» в паролях,
// поэтому авторитет разбираем сами.
function splitUri(link) {
  const scheme = link.slice(0, link.indexOf('://')).toLowerCase();
  let rest = link.slice(link.indexOf('://') + 3).trim();
  let name = '';
  const h = rest.indexOf('#');
  if (h >= 0) {
    name = safeDecode(rest.slice(h + 1).replace(/\+/g, '%20'));
    rest = rest.slice(0, h);
  }
  const params = {};
  const q = rest.indexOf('?');
  if (q >= 0) {
    for (const pair of rest.slice(q + 1).split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      const key = eq < 0 ? pair : pair.slice(0, eq);
      params[safeDecode(key)] = eq < 0 ? '' : safeDecode(pair.slice(eq + 1));
    }
    rest = rest.slice(0, q);
  }
  const at = rest.lastIndexOf('@');
  const user = at >= 0 ? rest.slice(0, at) : '';
  const hostport = (at >= 0 ? rest.slice(at + 1) : rest).replace(/\/.*$/, '');
  return { scheme, user, hostport, params, name };
}

function splitHostPort(hostport, fallbackPort) {
  let host;
  let port;
  const v6 = hostport.match(/^\[([^\]]+)\](?::(.+))?$/);
  if (v6) {
    [, host, port] = v6;
  } else {
    const i = hostport.lastIndexOf(':');
    host = i >= 0 ? hostport.slice(0, i) : hostport;
    port = i >= 0 ? hostport.slice(i + 1) : '';
  }
  host = safeDecode(host || '').trim();
  if (!host) throw new LinkError('В ссылке нет адреса сервера');
  // hysteria2 допускает список: 443,20000-30000
  const ports = String(port || fallbackPort || '');
  const first = Number((ports.match(/\d+/) || [])[0]);
  if (!Number.isInteger(first) || first < 1 || first > 65535) {
    throw new LinkError('В ссылке нет корректного порта');
  }
  return { host, port: first, ports: /[,-]/.test(ports) ? ports : '' };
}

const list = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
const truthy = (v) => v === true || /^(1|true)$/i.test(String(v || ''));

function dropEmpty(obj) {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v === undefined || v === '' || v === null) delete obj[k];
    else if (Array.isArray(v) && !v.length) delete obj[k];
  }
  return obj;
}

function parseJsonParam(value, what) {
  if (!value) return undefined;
  try {
    const v = JSON.parse(value);
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    throw new LinkError(`В ссылке повреждён параметр ${what}`);
  }
}

const TRANSPORTS = {
  '': 'raw', tcp: 'raw', raw: 'raw', ws: 'ws', websocket: 'ws', grpc: 'grpc', gun: 'grpc',
  xhttp: 'xhttp', splithttp: 'xhttp', httpupgrade: 'httpupgrade', kcp: 'kcp', mkcp: 'kcp',
};

// Маски применяются по порядку: первая ближе к данным, последняя — к сети.
// У старого mKCP заголовок шёл снаружи шифрования, поэтому он последний.
function mkcpMask(header, seed) {
  const masks = [{ type: 'mkcp-legacy', settings: seed ? { value: seed } : {} }];
  if (header && header !== 'none') masks.push({ type: 'mkcp-legacy', settings: { header } });
  return masks;
}

function buildStream(p, host, defaultSecurity) {
  const rawType = String(p.type || '').toLowerCase();
  const network = TRANSPORTS[rawType];
  if (!network) {
    throw new LinkError(`Транспорт «${rawType}» удалён из Xray и больше не работает`, 'unsupported');
  }
  const stream = { network };
  let insecure = false;

  const security = String(p.security || defaultSecurity || 'none').toLowerCase();
  if (security === 'tls') {
    insecure = truthy(p.allowInsecure) || truthy(p.insecure);
    stream.security = 'tls';
    stream.tlsSettings = dropEmpty({
      serverName: p.sni || p.peer || p.host || (isIp(host) ? '' : host),
      alpn: list(p.alpn),
      fingerprint: p.fp || 'chrome',
      echConfigList: p.ech,
      pinnedPeerCertSha256: p.pcs,
      verifyPeerCertByName: p.vcn,
    });
    if (p.pcs) insecure = false;
  } else if (security === 'reality') {
    if (!p.pbk) throw new LinkError('В ссылке Reality нет публичного ключа (pbk)');
    stream.security = 'reality';
    stream.realitySettings = dropEmpty({
      serverName: p.sni || host,
      fingerprint: p.fp || 'chrome',
      password: p.pbk,
      shortId: p.sid,
      spiderX: p.spx && p.spx.startsWith('/') ? p.spx : '/',
      mldsa65Verify: p.pqv,
    });
  } else if (security !== 'none') {
    throw new LinkError(`Шифрование «${security}» не поддерживается`, 'unsupported');
  }

  if (network === 'raw' && p.headerType === 'http') {
    stream.rawSettings = {
      header: {
        type: 'http',
        request: dropEmpty({
          path: list(p.path).length ? list(p.path) : ['/'],
          headers: list(p.host).length ? { Host: list(p.host) } : undefined,
        }),
      },
    };
  } else if (network === 'ws') {
    stream.wsSettings = dropEmpty({ path: p.path || '/', host: p.host });
  } else if (network === 'httpupgrade') {
    stream.httpupgradeSettings = dropEmpty({ path: p.path || '/', host: p.host });
  } else if (network === 'grpc') {
    stream.grpcSettings = dropEmpty({
      serviceName: p.serviceName || p.path,
      authority: p.authority,
      multiMode: p.mode === 'multi' || undefined,
    });
  } else if (network === 'xhttp') {
    stream.xhttpSettings = dropEmpty({
      path: p.path || '/',
      host: p.host,
      mode: p.mode || 'auto',
      extra: parseJsonParam(p.extra, 'extra'),
    });
  } else if (network === 'kcp') {
    stream.kcpSettings = {};
    stream.finalmask = { udp: mkcpMask(p.headerType, p.seed) };
  }

  const fm = parseJsonParam(p.fm, 'fm');
  if (fm) stream.finalmask = fm;
  return { stream, insecure };
}

function isIp(host) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':');
}

function finish(link, rawName, fields) {
  const { country, name } = splitName(rawName);
  return {
    id: hash(link.split('#')[0]),
    kind: 'outbound',
    name: name || `${fields.address}:${fields.port}`,
    country,
    link,
    udp: false,
    insecure: false,
    ...fields,
  };
}

function parseVless(link) {
  const u = splitUri(link);
  const { host, port } = splitHostPort(u.hostport, 443);
  const id = safeDecode(u.user);
  if (!id) throw new LinkError('В ссылке VLESS нет идентификатора');
  const p = u.params;
  const { stream, insecure } = buildStream(p, host, 'none');
  return finish(link, u.name, {
    protocol: 'vless',
    address: host,
    port,
    udp: stream.network === 'kcp',
    insecure,
    outbound: {
      protocol: 'vless',
      settings: dropEmpty({
        address: host, port, id, encryption: p.encryption || 'none', flow: p.flow,
      }),
      streamSettings: stream,
    },
  });
}

function parseTrojan(link) {
  const u = splitUri(link);
  const { host, port } = splitHostPort(u.hostport, 443);
  const password = safeDecode(u.user);
  if (!password) throw new LinkError('В ссылке Trojan нет пароля');
  const { stream, insecure } = buildStream(u.params, host, 'tls');
  return finish(link, u.name, {
    protocol: 'trojan',
    address: host,
    port,
    insecure,
    outbound: { protocol: 'trojan', settings: { address: host, port, password }, streamSettings: stream },
  });
}

function parseVmess(link) {
  const body = link.slice(8);
  if (/^[^#?]+@/.test(body) && !looksBase64(body.split('#')[0])) {
    const u = splitUri(link);
    const { host, port } = splitHostPort(u.hostport, 443);
    const { stream, insecure } = buildStream(u.params, host, 'none');
    return finish(link, u.name, {
      protocol: 'vmess',
      address: host,
      port,
      udp: stream.network === 'kcp',
      insecure,
      outbound: {
        protocol: 'vmess',
        settings: { address: host, port, id: safeDecode(u.user), security: u.params.encryption || 'auto' },
        streamSettings: stream,
      },
    });
  }
  let v;
  try {
    v = JSON.parse(b64decode(body.split('#')[0]));
  } catch {
    throw new LinkError('Ссылка VMess повреждена');
  }
  if (Number(v.aid) > 0) {
    throw new LinkError('Старый VMess с alterId больше не поддерживается ядром Xray', 'unsupported');
  }
  const { host, port } = splitHostPort(
    String(v.add || '').includes(':') ? `[${v.add}]:${v.port}` : `${v.add || ''}:${v.port || ''}`,
  );
  const net = String(v.net || 'tcp').toLowerCase();
  const { stream, insecure } = buildStream({
    type: net,
    security: v.tls || 'none',
    sni: v.sni,
    host: v.host,
    path: net === 'kcp' ? undefined : v.path,
    seed: net === 'kcp' ? v.path : undefined,
    headerType: v.type,
    mode: net === 'grpc' || net === 'xhttp' ? v.type : undefined,
    alpn: v.alpn,
    fp: v.fp,
    pbk: v.pbk,
    sid: v.sid,
    allowInsecure: v.insecure || v.allowInsecure || v['skip-cert-verify'],
  }, host, 'none');
  return finish(link, v.ps, {
    protocol: 'vmess',
    address: host,
    port,
    udp: stream.network === 'kcp',
    insecure,
    outbound: {
      protocol: 'vmess',
      settings: { address: host, port, id: String(v.id || ''), security: v.scy || 'auto' },
      streamSettings: stream,
    },
  });
}

const SS_METHODS = new Set([
  'aes-128-gcm', 'aes-256-gcm', 'chacha20-poly1305', 'chacha20-ietf-poly1305',
  'xchacha20-poly1305', 'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305',
]);

function parseShadowsocks(link) {
  const u = splitUri(link);
  let { user, hostport } = u;
  if (!user) {
    const plain = b64decode(hostport);
    const at = plain.lastIndexOf('@');
    if (at < 0) throw new LinkError('Ссылка Shadowsocks повреждена');
    user = plain.slice(0, at);
    hostport = plain.slice(at + 1);
  } else {
    user = safeDecode(user);
    if (!user.includes(':')) user = b64decode(user);
  }
  const c = user.indexOf(':');
  if (c < 0) throw new LinkError('В ссылке Shadowsocks нет метода или пароля');
  const method = user.slice(0, c).toLowerCase();
  const password = user.slice(c + 1);
  if (!SS_METHODS.has(method)) {
    throw new LinkError(`Метод Shadowsocks «${method}» не поддерживается ядром Xray`, 'unsupported');
  }
  const { host, port } = splitHostPort(hostport);
  const stream = { network: 'raw' };
  const [plugin, ...opts] = String(u.params.plugin || '').split(';');
  if (plugin) {
    const o = Object.fromEntries(opts.map((x) => {
      const i = x.indexOf('=');
      return i < 0 ? [x, true] : [x.slice(0, i), x.slice(i + 1)];
    }));
    if (/v2ray-plugin|xray-plugin/.test(plugin) && (!o.mode || o.mode === 'websocket')) {
      stream.network = 'ws';
      stream.wsSettings = dropEmpty({ path: o.path || '/', host: o.host });
      if (o.tls) {
        stream.security = 'tls';
        stream.tlsSettings = { serverName: o.host || host, fingerprint: 'chrome' };
      }
    } else {
      throw new LinkError(`Плагин Shadowsocks «${plugin}» не поддерживается`, 'unsupported');
    }
  }
  return finish(link, u.name, {
    protocol: 'shadowsocks',
    address: host,
    port,
    outbound: {
      protocol: 'shadowsocks',
      settings: { address: host, port, method, password },
      streamSettings: stream,
    },
  });
}

function parseHysteria2(link) {
  const u = splitUri(link);
  const p = u.params;
  const { host, port, ports } = splitHostPort(u.hostport, 443);
  const hop = p.mport || ports;
  const pin = (p.pinSHA256 || p.pcs || '').replace(/[:\s-]/g, '').toLowerCase();
  const udpMasks = [];
  if (p.obfs && p.obfs !== 'none') {
    if (p.obfs !== 'salamander') {
      throw new LinkError(`Маскировка Hysteria «${p.obfs}» не поддерживается`, 'unsupported');
    }
    udpMasks.push({ type: 'salamander', settings: { password: p['obfs-password'] || '' } });
  }
  if (hop) udpMasks.push({ type: 'udphop', settings: { mode: 'intervalRemote', remotePorts: hop } });
  const stream = {
    network: 'hysteria',
    security: 'tls',
    tlsSettings: dropEmpty({
      serverName: p.sni || (isIp(host) ? '' : host),
      alpn: list(p.alpn).length ? list(p.alpn) : ['h3'],
      pinnedPeerCertSha256: /^[0-9a-f]{64}$/.test(pin) ? pin : '',
      echConfigList: p.ech,
    }),
    hysteriaSettings: { version: 2, auth: safeDecode(u.user) },
  };
  if (udpMasks.length) stream.finalmask = { udp: udpMasks };
  const fm = parseJsonParam(p.fm, 'fm');
  if (fm) stream.finalmask = fm;
  return finish(link, u.name, {
    protocol: 'hysteria2',
    address: host,
    port,
    udp: true,
    insecure: truthy(p.insecure) && !stream.tlsSettings.pinnedPeerCertSha256,
    outbound: { protocol: 'hysteria', settings: { version: 2, address: host, port }, streamSettings: stream },
  });
}

function parseSocks(link) {
  const u = splitUri(link);
  const { host, port } = splitHostPort(u.hostport, 1080);
  let user = safeDecode(u.user);
  if (user && !user.includes(':') && looksBase64(user)) user = b64decode(user);
  const c = user.indexOf(':');
  return finish(link, u.name, {
    protocol: 'socks',
    address: host,
    port,
    outbound: {
      protocol: 'socks',
      settings: dropEmpty({
        address: host, port,
        user: c > 0 ? user.slice(0, c) : user,
        pass: c > 0 ? user.slice(c + 1) : '',
      }),
    },
  });
}

function parseWireguard(link) {
  const u = splitUri(link);
  const p = u.params;
  const { host, port } = splitHostPort(u.hostport, 51820);
  const secretKey = safeDecode(u.user);
  if (!secretKey || !p.publickey) throw new LinkError('В ссылке WireGuard не хватает ключей');
  const reserved = list(p.reserved).map(Number);
  return finish(link, u.name, {
    protocol: 'wireguard',
    address: host,
    port,
    udp: true,
    outbound: {
      protocol: 'wireguard',
      settings: dropEmpty({
        secretKey,
        address: list(p.address).length ? list(p.address) : ['10.0.0.2/32'],
        peers: [dropEmpty({
          publicKey: p.publickey,
          preSharedKey: p.presharedkey,
          endpoint: `${host.includes(':') ? `[${host}]` : host}:${port}`,
        })],
        mtu: Number(p.mtu) || undefined,
        reserved: reserved.length === 3 && reserved.every(Number.isInteger) ? reserved : undefined,
        noKernelTun: true,
      }),
    },
  });
}

const PARSERS = {
  vless: parseVless, vmess: parseVmess, trojan: parseTrojan, ss: parseShadowsocks,
  hysteria2: parseHysteria2, hy2: parseHysteria2, socks: parseSocks, socks5: parseSocks,
  wireguard: parseWireguard, wg: parseWireguard,
};

function parseLink(text) {
  const link = String(text).trim();
  const m = link.match(SCHEMES);
  if (!m) {
    const f = link.match(FOREIGN);
    if (f) throw new LinkError(`Протокол ${f[1].toLowerCase()} ядро Xray не поддерживает`, 'unsupported');
    throw new LinkError('Это не похоже на ссылку сервера');
  }
  return PARSERS[m[1].toLowerCase()](link);
}

const isLink = (s) => SCHEMES.test(String(s).trim()) || FOREIGN.test(String(s).trim());

module.exports = { parseLink, isLink, LinkError, b64decode, looksBase64, hash, mkcpMask, isIp, dropEmpty };
