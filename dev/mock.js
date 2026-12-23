'use strict';

// Демо-данные для просмотра окна в обычном браузере. В сборку не входит.
(() => {
  const q = new URLSearchParams(location.search);
  const listeners = {};
  const emit = (e, d) => (listeners[e] || []).forEach((f) => f(d));
  let n = 0;
  const srv = (name, country, protocol, security, transport, extra) => ({ id: `s${++n}`, name, country, protocol, security, transport, address: 'example.net', udp: false, custom: false, ...extra });
  const groups = q.has('empty') ? [] : [
    {
      id: 'g1', title: 'Северный ветер', url: 'https://example.net/sub', updated: Date.now() - 40 * 60e3, error: '', skipped: 0, skipReason: '', busy: false,
      meta: { info: { used: 38.4 * 2 ** 30, total: 150 * 2 ** 30, expire: 1804982400 }, page: 'https://example.net', support: 'https://t.me/example', announce: '' },
      servers: [
        srv('Амстердам', 'NL', 'vless', 'reality', 'raw'),
        srv('Франкфурт ⚡ быстрый', 'DE', 'vless', 'reality', 'xhttp'),
        srv('Хельсинки', 'FI', 'vless', 'tls', 'grpc'),
        srv('Стокгольм', 'SE', 'hysteria2', 'tls', 'hysteria', { udp: true }),
        srv('Алматы', 'KZ', 'trojan', 'tls', 'raw'),
        srv('Стамбул', 'TR', 'vmess', 'tls', 'ws'),
        srv('Нью-Джерси, для видеосервисов и всего, что требует американский адрес', 'US', 'shadowsocks', '', 'raw'),
        srv('Автовыбор', '', 'vless', 'reality', 'raw', { custom: true }),
      ],
    },
    {
      id: 'local', title: 'Мои серверы', url: '', updated: 0, error: '', skipped: 0, skipReason: '', busy: false, meta: {},
      servers: [srv('Домашний сервер', 'RU', 'vless', 'reality', 'raw'), srv('Работа', '', 'wireguard', '', '')],
    },
  ];
  const ms = { s1: 64, s2: 48, s3: 91, s4: 310, s5: 780, s6: -1, s7: 142, s9: 12 };
  const S = {
    conn: { status: 'off', error: '', since: 0, check: null, serverId: null },
    selected: 's1', groups, pings: q.has('empty') || q.has('fresh') ? {} : { ...ms }, pinging: false, pendingRestart: q.has('restart'), admin: false, os: '6.1.7601', version: '1.0.0',
    settings: {
      mode: 'proxy', port: 10808, allowLan: false, ipv6: false, dns: '', fragment: false, route: 'all', blockAds: false, rulesProxy: '', rulesDirect: '', rulesBlock: '',
      autostart: false, startHidden: false, autoConnect: false, closeToTray: true, subHours: 12, sendHwid: true, userAgent: '', pingMethod: 'proxy', theme: 'system', autoUpdate: true, happLinks: false,
    },
  };
  let U = { status: q.get('update') || 'idle', version: '1.1.0', notes: 'Быстрее проверка серверов\nИсправлен запуск свёрнутой', percent: 42, error: 'Сервер не ответил вовремя', checkedAt: 0 };
  const push = () => emit('state', JSON.parse(JSON.stringify(S)));
  const log = (text, source = 'app') => emit('log', { t: Date.now(), source, text });
  const wait = (t) => new Promise((r) => { setTimeout(r, t); });
  const find = (id) => S.groups.flatMap((g) => g.servers).find((p) => p.id === id);

  async function connect() {
    const p = find(S.selected);
    S.conn = { status: 'connecting', error: '', since: 0, check: null, serverId: S.selected };
    push();
    if (q.get('state') === 'connecting') return;
    await wait(1100);
    if (q.get('state') === 'error') {
      S.conn = { ...S.conn, status: 'error', error: 'Локальный порт занят другой программой. Поменяйте порт в настройках' };
      push();
      return;
    }
    S.conn = { ...S.conn, status: 'on', since: Date.now() - (q.has('state') ? 4365e3 : 0), check: { state: 'pending' } };
    log(`Подключено: ${p.name} (системный прокси)`);
    push();
    await wait(700);
    if (S.conn.status !== 'on') return;
    const dead = S.pings[S.selected] === -1 || q.get('state') === 'fail';
    S.conn.check = dead ? { state: 'fail', reason: 'Сервер не отвечает. Попробуйте другой или обновите подписку' } : { state: 'ok', ms: 80, ip: '203.0.113.42', country: p.country };
    push();
  }
  function disconnect() {
    S.conn = { status: 'off', error: '', since: 0, check: null, serverId: null };
    log('Отключено');
    push();
  }
  let t0 = 0;
  setInterval(() => {
    if (S.conn.status !== 'on' || (S.conn.check && S.conn.check.state === 'fail')) return;
    t0 += 0.35;
    const swell = Math.max(0, Math.sin(t0 / 2)) ** 2;
    emit('traffic', { down: 3e4 + swell * 5.4e6, up: 9e3 + swell * 4e5, upTotal: 0, downTotal: 0 });
  }, 1000);

  const api = {
    state: () => ({ state: S, traffic: {}, update: U, window: { maximized: false }, about: { version: '1.0.0', repo: 'Elmortal/Vpn', portable: false, dataDir: '', arch: 'x64', windows: true }, log: [
      { t: Date.now() - 9000, source: 'app', text: 'Подписка «Северный ветер»: серверов 8' },
      { t: Date.now() - 5000, source: 'core', text: '[Warning] core: Xray 26.12.22 started' },
    ] }),
    toggle: () => (['on', 'connecting'].includes(S.conn.status) ? disconnect() : connect()),
    connect: () => { S.pendingRestart = false; return connect(); },
    recheck: () => connect(),
    select: (id) => {
      S.selected = id;
      push();
      if (S.conn.status === 'on') connect();
    },
    ping: async (ids) => {
      if (S.pinging) {
        S.pinging = false;
        push();
        return;
      }
      const all = S.groups.flatMap((g) => g.servers).map((p) => p.id).filter((id) => !ids || ids.includes(id));
      S.pinging = true;
      all.forEach((id) => { S.pings[id] = null; });
      push();
      for (const id of all) {
        await wait(160);
        S.pings[id] = ms[id] || 120;
        push();
      }
      S.pinging = false;
      push();
    },
    add: async (text) => {
      await wait(500);
      if (!/:\/\//.test(text)) throw new Error('Не похоже на ссылку подписки или ключ сервера');
      let g = S.groups.find((x) => x.id === 'local');
      if (!g) {
        g = { id: 'local', title: 'Мои серверы', url: '', meta: {}, servers: [] };
        S.groups.push(g);
      }
      g.servers.push(srv('Новый сервер', 'NL', 'vless', 'reality', 'raw'));
      push();
      return { kind: 'servers', added: 1, skipped: 0 };
    },
    updateGroup: async (id) => {
      const g = S.groups.find((x) => x.id === id);
      g.busy = true;
      push();
      await wait(900);
      Object.assign(g, { busy: false, updated: Date.now() });
      push();
    },
    removeGroup: (id) => { S.groups = S.groups.filter((g) => g.id !== id); push(); },
    removeServer: (id) => { S.groups.forEach((g) => { g.servers = g.servers.filter((p) => p.id !== id); }); push(); },
    renameGroup: (id, title) => { S.groups.find((g) => g.id === id).title = title; push(); },
    setSettings: (patch) => {
      if ('port' in patch && !(patch.port >= 1024 && patch.port <= 65535)) throw new Error('Порт должен быть числом от 1024 до 65535');
      Object.assign(S.settings, patch);
      push();
      return { restart: S.conn.status === 'on' };
    },
    updateCheck: async () => {
      U = { ...U, status: 'checking' };
      emit('update', U);
      await wait(700);
      U = { ...U, status: 'none' };
      emit('update', U);
    },
    readClipboard: () => 'vless://demo@example.net:443?security=reality#Демо',
    copyLink: () => true,
  };
  window.vantage = {
    on: (e, f) => { (listeners[e] = listeners[e] || []).push(f); },
    call: async (name, ...args) => {
      try {
        return { ok: true, value: api[name] ? await api[name](...args) : undefined };
      } catch (e) {
        return { ok: false, message: e.message };
      }
    },
  };
  if (q.has('state') && q.get('state') !== 'off') setTimeout(connect, 50);
})();
