'use strict';

// Сборка конфигурации Xray из выбранного сервера и настроек клиента.

const { isIp } = require('./links');
const { SERVICE } = require('./json-config');

const TUN = {
  name: 'Vantage',
  gateway4: '172.19.137.1/30',
  dns4: '172.19.137.2',
  gateway6: 'fd6a:9c1f:3b7e::1/126',
};

const DEFAULT_DNS = 'https://1.1.1.1/dns-query';

const ROUTES = {
  // Всё идёт через сервер.
  all: { final: 'proxy', direct: { domain: [], ip: [] }, proxy: { domain: [], ip: [] } },
  // Российские сайты открываются напрямую, остальное через сервер.
  ru: {
    final: 'proxy',
    direct: { domain: ['geosite:category-ru', 'geosite:available-only-in-ru'], ip: ['geoip:ru'] },
    proxy: { domain: [], ip: [] },
  },
  // Через сервер идёт только то, что заблокировано в России.
  blocked: {
    final: 'direct',
    direct: { domain: [], ip: [] },
    proxy: { domain: ['geosite:blocked-in-ru'], ip: ['geoip:blacklist-ru'] },
  },
};

// Строка пользователя -> правило Xray. Возвращает null, если это не правило.
function parseRule(line) {
  const s = line.trim().replace(/^https?:\/\//i, '').replace(/[/?#].*$/, (m) => (/^\/\d{1,3}$/.test(m) ? m : ''));
  if (!s || s.startsWith('#')) return null;
  if (/^geoip:[a-z0-9!_-]+$/i.test(s)) return { ip: s.toLowerCase() };
  if (/^(geosite:[a-z0-9!@_.-]+|(domain|full|keyword):[^\s]+)$/i.test(s)) return { domain: s };
  if (/^regexp:.+/i.test(s)) return { domain: s };
  const [addr, mask] = s.split('/');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(addr)) {
    if (addr.split('.').some((x) => Number(x) > 255)) return null;
    if (mask !== undefined && (!/^\d+$/.test(mask) || Number(mask) > 32)) return null;
    return { ip: s };
  }
  if (/^[0-9a-f:]+$/i.test(addr) && addr.split(':').length > 2) {
    if (mask !== undefined && (!/^\d+$/.test(mask) || Number(mask) > 128)) return null;
    return { ip: s };
  }
  const host = s.replace(/^\*\./, '').replace(/^\./, '').replace(/:\d+$/, '');
  if (/^[^\s/:*]+\.[^\s/:*]+$/.test(host) || /^[a-zа-яё0-9-]{2,}$/i.test(host)) {
    return { domain: `domain:${toAscii(host)}` };
  }
  return null;
}

function toAscii(host) {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return host.toLowerCase();
  }
}

function parseRules(text) {
  const out = { domain: [], ip: [], bad: [] };
  for (const line of String(text || '').split(/[\r\n,]+/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const r = parseRule(line);
    if (!r) out.bad.push(line.trim());
    else if (r.ip) out.ip.push(r.ip);
    else out.domain.push(r.domain);
  }
  return out;
}

function rulesFor(set, outboundTag) {
  const rules = [];
  if (set.domain.length) rules.push({ domain: set.domain, outboundTag });
  if (set.ip.length) rules.push({ ip: set.ip, outboundTag });
  return rules;
}

const SNIFF = { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: true };

function inbounds(settings, { tun, port }) {
  const list = [{
    tag: 'mixed-in',
    protocol: 'mixed',
    listen: settings.allowLan ? '0.0.0.0' : '127.0.0.1',
    port,
    settings: { auth: 'noauth', udp: true },
    sniffing: SNIFF,
  }];
  if (tun) {
    list.push({
      tag: 'tun-in',
      protocol: 'tun',
      settings: {
        name: TUN.name,
        mtu: 1500,
        gateway: settings.ipv6 ? [TUN.gateway4, TUN.gateway6] : [TUN.gateway4],
        dns: [TUN.dns4],
        autoSystemRoutingTable: settings.ipv6 ? ['0.0.0.0/0', '::/0'] : ['0.0.0.0/0'],
        autoOutboundsInterface: 'auto',
        autoSystemWfpBlockLeak: ['dns', 'misconfigtun'],
      },
      sniffing: SNIFF,
    });
  }
  return list;
}

const FRAGMENT = { type: 'fragment', settings: { packets: 'tlshello', length: '50-100', delay: '10-20' } };

function withFragment(outbound) {
  const st = outbound.streamSettings;
  if (!st || !['tls', 'reality'].includes(st.security) || st.network === 'hysteria') return outbound;
  const fm = st.finalmask || {};
  if (fm.tcp && fm.tcp.length) return outbound;
  return { ...outbound, streamSettings: { ...st, finalmask: { ...fm, tcp: [FRAGMENT] } } };
}

function applyPins(outbound, pins) {
  const st = outbound.streamSettings;
  if (!pins || !st || !st.tlsSettings || st.tlsSettings.pinnedPeerCertSha256) return outbound;
  return { ...outbound, streamSettings: { ...st, tlsSettings: { ...st.tlsSettings, pinnedPeerCertSha256: pins } } };
}

function dnsSection(settings, route, serverHost, direct, proxied) {
  const remote = settings.dns || DEFAULT_DNS;
  const local = ['geosite:private', ...direct.domain];
  if (serverHost && !isIp(serverHost)) local.push(`full:${serverHost}`);
  const servers = [];
  if (route.final === 'direct') {
    if (proxied.domain.length) servers.push({ address: remote, domains: proxied.domain, skipFallback: true });
    servers.push({ address: 'localhost' });
  } else {
    servers.push({ address: 'localhost', domains: local, skipFallback: true });
    servers.push({ address: remote });
  }
  return { tag: 'dns-in', queryStrategy: settings.ipv6 ? 'UseIP' : 'UseIPv4', servers };
}

const BLOCK = { tag: 'block', protocol: 'blackhole', settings: {} };

/**
 * options: { tun, port, metricsPort, pins, logLevel }
 */
function buildConfig(profile, settings, options) {
  const base = {
    log: { logLevel: options.logLevel || 'warning', access: 'none' },
    stats: {},
    metrics: { tag: 'metrics', listen: `127.0.0.1:${options.metricsPort}` },
    policy: { system: { statsOutboundUplink: true, statsOutboundDownlink: true } },
    inbounds: inbounds(settings, options),
  };
  const user = {
    proxy: parseRules(settings.rulesProxy),
    direct: parseRules(settings.rulesDirect),
    block: parseRules(settings.rulesBlock),
  };
  return profile.kind === 'json'
    ? fromJson(profile, settings, options, base, user)
    : fromOutbound(profile, settings, options, base, user);
}

function fromOutbound(profile, settings, options, base, user) {
  const route = ROUTES[settings.route] || ROUTES.all;
  let proxy = applyPins({ tag: 'proxy', ...profile.outbound }, options.pins);
  if (settings.fragment) proxy = withFragment(proxy);

  const direct = {
    domain: [...user.direct.domain, ...route.direct.domain],
    ip: [...user.direct.ip, ...route.direct.ip],
  };
  const proxied = {
    domain: [...user.proxy.domain, ...route.proxy.domain],
    ip: [...user.proxy.ip, ...route.proxy.ip],
  };

  const rules = [];
  if (options.tun) rules.push({ inboundTag: ['tun-in'], port: '53', outboundTag: 'dns-out' });
  rules.push({ inboundTag: ['dns-in'], outboundTag: 'proxy' });
  rules.push(...rulesFor(user.block, 'block'));
  if (settings.blockAds) rules.push({ domain: ['geosite:category-ads-all'], outboundTag: 'block' });
  rules.push(...rulesFor(user.proxy, 'proxy'));
  rules.push(...rulesFor(user.direct, 'direct'));
  rules.push({ domain: ['geosite:private'], outboundTag: 'direct' });
  rules.push({ ip: ['geoip:private'], outboundTag: 'direct' });
  rules.push(...rulesFor(route.proxy, 'proxy'));
  rules.push(...rulesFor(route.direct, 'direct'));
  rules.push({ network: 'tcp,udp', outboundTag: route.final });

  const needIp = [...direct.ip, ...proxied.ip].length > 0;
  return {
    ...base,
    dns: dnsSection(settings, route, profile.address, direct, proxied),
    outbounds: [
      proxy,
      { tag: 'direct', protocol: 'freedom', settings: {} },
      BLOCK,
      { tag: 'dns-out', protocol: 'dns', settings: {} },
    ],
    routing: { domainStrategy: needIp ? 'IPIfNonMatch' : 'AsIs', rules },
  };
}

// Готовый конфиг провайдера: его маршруты и DNS остаются, наши только входящие,
// статистика и личные правила пользователя.
function fromJson(profile, settings, options, base, user) {
  const cfg = JSON.parse(JSON.stringify(profile.config));
  const first = (cfg.inbounds || []).find((i) => ['socks', 'mixed', 'http'].includes(i.protocol) && i.tag);
  const tag = (first && first.tag) || 'socks';
  const ins = base.inbounds.map((i) => (i.tag === 'mixed-in' ? { ...i, tag } : i));

  const outbounds = cfg.outbounds
    .map((o) => applyPins(o, options.pins))
    .map((o) => (settings.fragment ? withFragment(o) : o));
  const tagOf = (names, fallback) => {
    let o = outbounds.find((x) => names.includes(String(x.protocol).toLowerCase()) && x.tag);
    if (!o) {
      o = { ...fallback, tag: `vantage-${fallback.tag}` };
      outbounds.push(o);
    }
    return o.tag;
  };
  const main = outbounds.find((o) => !SERVICE.has(String(o.protocol).toLowerCase()));
  if (!main.tag) main.tag = 'proxy';

  const rules = [];
  if (options.tun) {
    rules.push({
      inboundTag: ['tun-in'],
      port: '53',
      outboundTag: tagOf(['dns'], { tag: 'dns-out', protocol: 'dns', settings: {} }),
    });
  }
  if (user.block.domain.length || user.block.ip.length || settings.blockAds) {
    const block = tagOf(['blackhole', 'block'], BLOCK);
    rules.push(...rulesFor(user.block, block));
    if (settings.blockAds) rules.push({ domain: ['geosite:category-ads-all'], outboundTag: block });
  }
  rules.push(...rulesFor(user.proxy, main.tag));
  if (user.direct.domain.length || user.direct.ip.length) {
    rules.push(...rulesFor(user.direct, tagOf(['freedom', 'direct'], { tag: 'direct', protocol: 'freedom', settings: {} })));
  }
  const routing = cfg.routing || {};
  // Правила, привязанные к исходным входящим, должны срабатывать и для TUN.
  const own = new Set((cfg.inbounds || []).map((i) => i.tag).filter(Boolean));
  const theirs = (routing.rules || []).map((r) => {
    if (!options.tun || !r.inboundTag) return r;
    const tags = [].concat(r.inboundTag);
    return tags.some((t) => own.has(t)) ? { ...r, inboundTag: [...tags, 'tun-in'] } : r;
  });

  const dns = cfg.dns || {
    queryStrategy: settings.ipv6 ? 'UseIP' : 'UseIPv4',
    servers: [settings.dns || DEFAULT_DNS],
  };
  return {
    ...cfg,
    ...base,
    inbounds: ins,
    dns,
    outbounds,
    routing: { ...routing, rules: [...rules, ...theirs] },
  };
}

// Один экземпляр ядра проверяет сразу много серверов: у каждого свой логин,
// а правило маршрутизации по логину выбирает нужный исходящий.
function buildProbeConfig(profiles, settings, { port, pins = {} }) {
  const outbounds = [];
  const rules = [];
  const accounts = [];
  profiles.forEach((p, i) => {
    let o = applyPins({ ...p.outbound, tag: `o${i}` }, pins[p.id]);
    if (settings.fragment) o = withFragment(o);
    // В готовых конфигах сервер часто ходит через вспомогательный исходящий.
    const via = p.kind === 'json' && o.streamSettings && o.streamSettings.sockopt && o.streamSettings.sockopt.dialerProxy;
    const helper = via && p.config.outbounds.find((x) => x.tag === via);
    if (helper) {
      outbounds.push({ ...helper, tag: `o${i}-via` });
      o = { ...o, streamSettings: { ...o.streamSettings, sockopt: { ...o.streamSettings.sockopt, dialerProxy: `o${i}-via` } } };
    }
    outbounds.push(o);
    accounts.push({ user: `u${i}`, pass: 'x' });
    rules.push({ user: [`u${i}`], outboundTag: `o${i}` });
  });
  return {
    // Не ниже warning: по строке «started» клиент узнаёт о готовности ядра.
    log: { logLevel: 'warning', access: 'none' },
    inbounds: [{
      tag: 'probe', protocol: 'mixed', listen: '127.0.0.1', port,
      settings: { auth: 'password', accounts, udp: false },
    }],
    outbounds,
    routing: { rules },
  };
}

module.exports = {
  buildConfig, buildProbeConfig, parseRules, ROUTES, TUN, DEFAULT_DNS,
};
