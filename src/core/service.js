'use strict';

// Вся логика клиента без привязки к Electron: состояние, подписки,
// подключение, проверка серверов. Окно получает готовый снимок состояния.

const crypto = require('crypto');
const { EventEmitter } = require('events');
const path = require('path');

const http = require('./http');
const { CoreProcess, freePort, delay } = require('./core-process');
const { buildConfig, parseRules } = require('./xray-config');
const { cleanSettings, defaults, JsonFile } = require('./store');
const { parseBody, readMeta, unwrapDeepLink } = require('./subscription');
const probe = require('./probe');

const BYPASS = [
  'localhost', '127.*', '10.*', '192.168.*', '169.254.*',
  ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*`), '<local>',
].join(';');

const LOCAL = { id: 'local', title: 'Мои серверы', url: '' };
const HOUR = 3600e3;
const uid = () => crypto.randomBytes(8).toString('hex');

async function choosePort(settings, findPort = freePort) {
  const host = settings.allowLan ? '0.0.0.0' : '127.0.0.1';
  try {
    return await findPort(settings.port, host);
  } catch {
    return findPort(undefined, host);
  }
}

// Ключи, которые меняют работающее подключение.
const NEEDS_RESTART = [
  'mode', 'port', 'allowLan', 'ipv6', 'dns', 'fragment', 'route', 'blockAds', 'rulesProxy', 'rulesDirect', 'rulesBlock',
];

class UserError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
    this.user = true;
  }
}

class Service extends EventEmitter {
  /**
   * env: { dataDir, coreExe, version, helper, osName, probeUrls }
   */
  constructor(env) {
    super();
    this.env = env;
    this.helper = env.helper;
    this.settingsFile = new JsonFile(path.join(env.dataDir, 'settings.json'));
    this.profilesFile = new JsonFile(path.join(env.dataDir, 'servers.json'));
    this.proxyFile = new JsonFile(path.join(env.dataDir, 'proxy-restore.json'));

    this.settings = cleanSettings(this.settingsFile.read({}));
    const saved = this.profilesFile.read({}) || {};
    this.groups = Array.isArray(saved.groups) ? saved.groups.filter((g) => g && Array.isArray(g.servers)) : [];
    this.selected = saved.selected || null;

    this.conn = { status: 'off', error: '', since: 0, check: null, serverId: null };
    this.traffic = { up: 0, down: 0, upTotal: 0, downTotal: 0 };
    this.pings = {};
    this.pinging = false;
    this.pendingRestart = false;
    this.busyGroups = new Set();
    this.log = [];
    this.core = null;
    this.job = Promise.resolve();
    this.wanted = false;
    this.epoch = 0;
  }

  async init() {
    const left = this.proxyFile.read(null);
    if (left && left.ours) {
      try {
        if (await this.helper.restoreIfOurs(left.ours, left.prev)) this.note('Возвращены настройки прокси после внезапного выключения');
      } catch (e) {
        this.note(`Не удалось проверить настройки прокси: ${e.message}`);
      }
      this.proxyFile.remove();
    }
    this.subTimer = setInterval(() => this.refreshDue(), 10 * 60e3);
    setTimeout(() => this.refreshDue(), 4000).unref();
  }

  // ---------- состояние ----------

  note(text, source = 'app') {
    const line = { t: Date.now(), source, text: String(text).slice(0, 2000) };
    this.log.push(line);
    if (this.log.length > 1500) this.log.splice(0, 500);
    this.emit('log', line);
  }

  changed() {
    if (this.changeQueued) return;
    this.changeQueued = true;
    // Замеры сотен серверов идут пачками: окну хватит 20 снимков в секунду.
    setTimeout(() => {
      this.changeQueued = false;
      this.emit('state', this.snapshot());
    }, 50);
  }

  snapshot() {
    const brief = (p) => {
      const st = (p.outbound && p.outbound.streamSettings) || {};
      return {
        id: p.id,
        name: p.name,
        country: p.country,
        protocol: p.protocol,
        transport: st.network || st.method || '',
        security: st.security || '',
        address: p.address,
        custom: p.kind === 'json',
        udp: p.udp,
      };
    };
    return {
      conn: { ...this.conn },
      selected: this.selected,
      groups: this.groups.map((g) => ({
        id: g.id,
        title: g.title,
        url: g.url,
        updated: g.updated || 0,
        error: g.error || '',
        skipped: g.skipped || 0,
        skipReason: g.skipReason || '',
        meta: g.meta || {},
        busy: this.busyGroups.has(g.id),
        servers: g.servers.map(brief),
      })),
      pings: { ...this.pings },
      pinging: this.pinging,
      pendingRestart: this.pendingRestart,
      settings: { ...this.settings },
      admin: this.helper.info.admin,
      os: this.helper.info.os,
      version: this.env.version,
    };
  }

  saveProfiles() {
    this.profilesFile.write({ groups: this.groups, selected: this.selected });
    this.changed();
  }

  all() {
    return this.groups.flatMap((g) => g.servers);
  }

  find(id) {
    return this.all().find((p) => p.id === id) || null;
  }

  current() {
    return this.find(this.selected) || this.all()[0] || null;
  }

  // ---------- добавление ----------

  async add(input) {
    const text = unwrapDeepLink(String(input || '').trim());
    if (!text) throw new UserError('Вставьте ссылку подписки или ключ сервера');
    if (/^https?:\/\/\S+$/i.test(text)) return this.addSubscription(text);
    const { profiles, skipped } = parseBody(text);
    if (!profiles.length) {
      throw new UserError(skipped.length ? skipped[0].reason : 'Не похоже на ссылку подписки или ключ сервера');
    }
    let g = this.groups.find((x) => x.id === LOCAL.id);
    if (!g) {
      g = { ...LOCAL, servers: [] };
      this.groups.push(g);
    }
    const known = new Set(g.servers.map((p) => p.id));
    const fresh = profiles.filter((p) => !known.has(p.id));
    g.servers.push(...fresh);
    const target = fresh[0] || profiles[0];
    if (!this.isActive()) this.selected = target.id;
    this.saveProfiles();
    return { kind: 'servers', added: fresh.length, known: profiles.length - fresh.length, skipped: skipped.length };
  }

  async addSubscription(url) {
    const same = this.groups.find((g) => g.url === url);
    if (same) {
      await this.updateGroup(same.id);
      return { kind: 'updated', title: same.title, count: same.servers.length };
    }
    const data = await this.fetchSubscription(url);
    const g = {
      id: uid(),
      url,
      title: data.meta.title || new URL(url).hostname,
      servers: this.uniqueIds(data.profiles),
      updated: Date.now(),
      meta: data.meta,
      skipped: data.skipped.length,
      skipReason: data.skipped.length ? data.skipped[0].reason : '',
    };
    this.groups.push(g);
    if (!this.current() || !this.find(this.selected)) this.selected = g.servers[0].id;
    this.saveProfiles();
    return { kind: 'subscription', title: g.title, count: g.servers.length, skipped: g.skipped };
  }

  // Один и тот же сервер может прийти из двух подписок.
  uniqueIds(profiles, exceptGroup) {
    const taken = new Set(this.groups.filter((g) => g.id !== exceptGroup).flatMap((g) => g.servers.map((p) => p.id)));
    return profiles.map((p) => {
      let { id } = p;
      while (taken.has(id)) id = `${id}+`;
      taken.add(id);
      return { ...p, id };
    });
  }

  headers() {
    const h = { 'User-Agent': this.settings.userAgent || `Volna/${this.env.version}` };
    if (this.settings.sendHwid) {
      const { machine, os } = this.helper.info;
      if (machine) h['X-HWID'] = crypto.createHash('sha256').update(`volna:${machine}`).digest('hex').slice(0, 32);
      h['X-Device-OS'] = 'Windows';
      if (os) h['X-Ver-OS'] = os;
    }
    return h;
  }

  async fetchSubscription(url) {
    const opts = { headers: this.headers(), timeout: 20000 };
    const via = this.conn.status === 'on' ? { proxy: { host: '127.0.0.1', port: this.livePort } } : null;
    let res;
    try {
      res = await http.get(url, { ...opts, ...via });
    } catch (e) {
      if (!via) throw new UserError(http.explain(e));
      res = await http.get(url, opts).catch((e2) => { throw new UserError(http.explain(e2)); });
    }
    if (res.status === 404) throw new UserError('Подписка не найдена (404). Возможно, ссылка устарела');
    if (res.status === 401 || res.status === 403) throw new UserError(`Сервер подписки отказал в доступе (${res.status})`);
    if (res.status >= 400) throw new UserError(`Сервер подписки ответил ошибкой ${res.status}`);
    const { profiles, skipped, meta } = parseBody(res.body.toString('utf8'));
    if (!profiles.length) {
      throw new UserError(skipped.length ? `В подписке нет подходящих серверов. ${skipped[0].reason}` : 'В подписке нет серверов');
    }
    return { profiles, skipped, meta: readMeta(res.headers, meta) };
  }

  async updateGroup(id) {
    const g = this.groups.find((x) => x.id === id);
    if (!g || !g.url || this.busyGroups.has(id)) return;
    this.busyGroups.add(id);
    this.changed();
    try {
      const data = await this.fetchSubscription(g.url);
      const before = g.servers.find((p) => p.id === this.selected);
      g.servers = this.uniqueIds(data.profiles, g.id);
      g.meta = data.meta;
      if (!g.renamed && data.meta.title) g.title = data.meta.title;
      g.skipped = data.skipped.length;
      g.skipReason = data.skipped.length ? data.skipped[0].reason : '';
      g.updated = Date.now();
      g.error = '';
      if (before && !this.find(this.selected)) {
        // Ключи сменились: держимся за сервер с тем же именем.
        const twin = g.servers.find((p) => p.name === before.name) || g.servers[0];
        this.selected = twin.id;
      }
      this.note(`Подписка «${g.title}»: серверов ${g.servers.length}`);
    } catch (e) {
      g.error = e.message;
      this.note(`Подписка «${g.title}»: ${e.message}`);
      throw e;
    } finally {
      this.busyGroups.delete(id);
      this.saveProfiles();
    }
  }

  async updateAll() {
    const jobs = this.groups.filter((g) => g.url).map((g) => this.updateGroup(g.id).then(() => 1, () => 0));
    const done = await Promise.all(jobs);
    return { total: done.length, ok: done.reduce((a, b) => a + b, 0) };
  }

  refreshDue() {
    for (const g of this.groups) {
      const hours = (g.meta && g.meta.updateHours) || this.settings.subHours;
      if (!g.url || !this.settings.subHours) continue;
      if (Date.now() - Math.max(g.updated || 0, g.tried || 0) < hours * HOUR) continue;
      g.tried = Date.now() - hours * HOUR + 30 * 60e3; // после ошибки повтор через полчаса
      this.updateGroup(g.id).catch(() => {});
    }
  }

  renameGroup(id, title) {
    const g = this.groups.find((x) => x.id === id);
    const t = String(title || '').trim().slice(0, 80);
    if (!g || !t) return;
    g.title = t;
    g.renamed = true;
    this.saveProfiles();
  }

  async removeGroup(id) {
    const g = this.groups.find((x) => x.id === id);
    if (!g) return;
    if (this.isActive() && g.servers.some((p) => p.id === this.conn.serverId)) await this.disconnect();
    this.groups = this.groups.filter((x) => x !== g);
    this.fixSelection();
    this.saveProfiles();
  }

  async removeServer(id) {
    const g = this.groups.find((x) => x.servers.some((p) => p.id === id));
    if (!g) return;
    if (this.isActive() && this.conn.serverId === id) await this.disconnect();
    g.servers = g.servers.filter((p) => p.id !== id);
    if (!g.servers.length && !g.url) this.groups = this.groups.filter((x) => x !== g);
    this.fixSelection();
    this.saveProfiles();
  }

  fixSelection() {
    if (this.find(this.selected)) return;
    const first = this.all()[0];
    this.selected = first ? first.id : null;
  }

  linkOf(id) {
    const p = this.find(id);
    return p ? p.link : '';
  }

  // ---------- подключение ----------

  isActive() {
    return ['on', 'connecting'].includes(this.conn.status);
  }

  setConn(patch) {
    this.conn = { ...this.conn, ...patch };
    this.changed();
  }

  // Все смены состояния идут по очереди: быстрые щелчки по серверам
  // не должны запускать два ядра сразу.
  enqueue(fn) {
    const run = this.job.then(fn, fn);
    this.job = run.catch(() => {});
    return run;
  }

  async select(id) {
    if (!this.find(id)) return;
    this.selected = id;
    this.saveProfiles();
    if (this.wanted && this.conn.serverId !== id) await this.connect();
  }

  connect() {
    this.wanted = true;
    const epoch = ++this.epoch;
    return this.enqueue(() => (epoch === this.epoch ? this.doConnect(epoch) : undefined));
  }

  disconnect() {
    this.wanted = false;
    const epoch = ++this.epoch;
    return this.enqueue(() => (epoch === this.epoch ? this.doDisconnect() : undefined));
  }

  toggle() {
    return this.wanted ? this.disconnect() : this.connect();
  }

  async doConnect(epoch) {
    const p = this.current();
    if (!p) {
      this.wanted = false;
      throw new UserError('Сначала добавьте сервер или подписку');
    }
    const tun = this.settings.mode === 'tun';
    if (tun && !this.helper.info.admin) {
      this.wanted = false;
      throw new UserError('Режиму TUN нужны права администратора', 'NEED_ADMIN');
    }
    if (this.selected !== p.id) this.selected = p.id;
    this.cancelPing();
    this.setConn({ status: 'connecting', error: '', check: null, serverId: p.id, since: 0 });
    try {
      await this.stopCore();
      await this.startCore(p, tun);
      if (!tun) await this.applyProxy();
      else await this.dropProxy();
    } catch (e) {
      this.wanted = false;
      await this.stopCore();
      await this.dropProxy();
      this.note(e.message);
      if (e.output) for (const l of e.output.split(/\r?\n/).slice(-12)) if (l.trim()) this.note(l, 'core');
      this.setConn({ status: 'error', error: e.message, since: 0 });
      return;
    }
    this.pendingRestart = false;
    this.retries = 0;
    this.setConn({ status: 'on', error: '', since: Date.now(), check: { state: 'pending' } });
    this.note(`Подключено: ${p.name} (${tun ? 'TUN' : 'системный прокси'})`);
    this.profilesFile.write({ groups: this.groups, selected: this.selected });
    this.verify(epoch);
  }

  async startCore(p, tun) {
    let pins = null;
    if (p.insecure) {
      if (!p.udp) pins = await probe.certPin(p);
      if (!pins && p.protocol === 'hysteria2') {
        throw new UserError('Сервер Hysteria2 просит не проверять сертификат. Ядро Xray такое больше не допускает: попросите у провайдера ссылку с pinSHA256');
      }
    }
    const port = await choosePort(this.settings);
    if (port !== this.settings.port) this.note(`Порт ${this.settings.port} занят, использую ${port}`);
    const metricsPort = await freePort();
    const config = buildConfig(p, this.settings, { tun, port, metricsPort, pins });
    const core = new CoreProcess(this.env.coreExe, this.helper);
    core.on('line', (l) => this.note(l.replace(/^\d{4}\/\d\d\/\d\d [\d:.]+ /, ''), 'core'));
    core.on('exit', (e) => this.onCoreExit(core, e));
    this.core = core;
    await core.start(config, { port, timeout: tun ? 40000 : 20000 });
    this.livePort = port;
    this.metricsPort = metricsPort;
    this.startStats();
  }

  async stopCore() {
    clearInterval(this.statsTimer);
    this.traffic = { up: 0, down: 0, upTotal: 0, downTotal: 0 };
    const { core } = this;
    this.core = null;
    if (core) await core.stop();
  }

  async applyProxy() {
    const ours = `127.0.0.1:${this.livePort}`;
    if (this.proxyOn === ours) return;
    const prev = await this.helper.setProxy(ours, BYPASS);
    // Запомнить исходное состояние один раз: при смене порта оно уже наше.
    const keep = this.proxyOn ? this.proxyFile.read(null) : null;
    this.proxyFile.write({ ours, prev: (keep && keep.prev) || prev });
    this.proxyOn = ours;
  }

  async dropProxy() {
    if (!this.proxyOn) return;
    try {
      await this.helper.clearProxy();
      this.proxyFile.remove();
    } catch (e) {
      this.note(`Не удалось вернуть настройки прокси: ${e.message}`);
    }
    this.proxyOn = '';
  }

  async doDisconnect() {
    if (this.conn.status === 'off') return;
    this.setConn({ status: 'stopping' });
    // Сначала прокси, потом ядро: иначе браузер успеет получить ошибку.
    await this.dropProxy();
    await this.stopCore();
    this.pendingRestart = false;
    this.setConn({ status: 'off', error: '', since: 0, check: null, serverId: null });
    this.note('Отключено');
  }

  onCoreExit(core, { expected, code, output }) {
    if (expected || this.core !== core || this.conn.status !== 'on') return;
    this.note(`Ядро остановилось само (код ${code})`);
    const last = output.trim().split('\n').slice(-3).join(' ');
    if (last) this.note(last, 'core');
    const epoch = this.epoch;
    this.enqueue(async () => {
      if (epoch !== this.epoch) return;
      clearInterval(this.statsTimer);
      this.retries = (this.retries || 0) + 1;
      if (this.retries > 3) {
        this.wanted = false;
        await this.dropProxy();
        this.core = null;
        this.setConn({ status: 'error', error: 'Подключение оборвалось, и восстановить его не удалось. Подробности в журнале', since: 0 });
        return;
      }
      this.setConn({ status: 'connecting' });
      await delay(700 * this.retries);
      if (epoch !== this.epoch) return;
      try {
        await this.startCore(this.find(this.conn.serverId) || this.current(), this.settings.mode === 'tun');
        if (this.settings.mode !== 'tun') await this.applyProxy();
        this.setConn({ status: 'on', since: Date.now(), check: { state: 'pending' } });
        this.verify(epoch);
      } catch (e) {
        this.wanted = false;
        await this.stopCore();
        await this.dropProxy();
        this.setConn({ status: 'error', error: e.message, since: 0 });
      }
    });
  }

  async verify(epoch = this.epoch) {
    if (this.conn.status !== 'on') return;
    const r = await probe.checkConnection(this.livePort, this.env.probeUrls);
    if (epoch !== this.epoch || this.conn.status !== 'on') return;
    const p = this.find(this.conn.serverId);
    if (r.ok) {
      this.setConn({ check: { state: 'ok', ms: r.ms, ip: r.ip, country: r.country } });
      return;
    }
    const known = p ? await probe.resolves(p.address) : true;
    if (epoch !== this.epoch || this.conn.status !== 'on') return;
    this.setConn({
      check: {
        state: 'fail',
        reason: known
          ? 'Сервер не отвечает. Попробуйте другой или обновите подписку'
          : 'Не удалось найти адрес сервера. Проверьте интернет',
      },
    });
    this.note('Проверка: через сервер не проходит трафик');
  }

  async recheck() {
    this.setConn({ check: { state: 'pending' } });
    await this.verify();
  }

  // После сна сеть появляется не сразу.
  async onResume() {
    if (this.conn.status !== 'on') return;
    await delay(4000);
    const epoch = this.epoch;
    await this.verify(epoch);
    if (epoch === this.epoch && this.conn.check && this.conn.check.state === 'fail') await this.connect();
  }

  startStats() {
    clearInterval(this.statsTimer);
    let last = null;
    const url = `http://127.0.0.1:${this.metricsPort}/debug/vars`;
    const { core } = this;
    this.statsTimer = setInterval(async () => {
      try {
        const r = await http.get(url, { timeout: 900 });
        if (this.core !== core) return;
        const out = JSON.parse(r.body.toString()).stats.outbound || {};
        let up = 0;
        let down = 0;
        for (const [tag, v] of Object.entries(out)) {
          if (/^(direct|block|dns|freedom|blackhole|volna-)/i.test(tag)) continue;
          up += v.uplink || 0;
          down += v.downlink || 0;
        }
        const now = Date.now();
        if (last) {
          const dt = Math.max(0.2, (now - last.now) / 1000);
          this.traffic = {
            up: Math.max(0, (up - last.up) / dt),
            down: Math.max(0, (down - last.down) / dt),
            upTotal: up,
            downTotal: down,
          };
          this.emit('traffic', this.traffic);
        }
        last = { up, down, now };
      } catch { /* ядро занято или закрывается */ }
    }, 1000);
  }

  // ---------- проверка серверов ----------

  cancelPing() {
    if (this.pingAbort) this.pingAbort.abort();
  }

  async ping(ids) {
    if (this.pinging) {
      this.cancelPing();
      return;
    }
    if (this.settings.mode === 'tun' && this.isActive()) {
      throw new UserError('Пока включён TUN, замеры шли бы через сам VPN. Отключитесь и проверьте серверы');
    }
    const want = ids && ids.length ? new Set(ids) : null;
    const profiles = this.all().filter((p) => !want || want.has(p.id));
    if (!profiles.length) return;
    this.pinging = true;
    for (const p of profiles) this.pings[p.id] = null;
    this.changed();
    const abort = new AbortController();
    this.pingAbort = abort;
    const onResult = (id, ms) => {
      this.pings[id] = ms;
      this.changed();
    };
    try {
      if (this.settings.pingMethod === 'tcp') {
        await probe.probeTcp({ profiles, onResult, signal: abort.signal });
      } else {
        await probe.probeThroughCore({
          exe: this.env.coreExe,
          helper: this.helper,
          profiles,
          settings: this.settings,
          onResult,
          signal: abort.signal,
          url: this.env.probeUrls && this.env.probeUrls.url,
        });
      }
    } finally {
      this.pinging = false;
      for (const p of profiles) if (this.pings[p.id] === null) delete this.pings[p.id];
      this.changed();
    }
  }

  // ---------- настройки ----------

  async setSettings(patch) {
    const before = this.settings;
    if (patch && 'port' in patch && !(Number.isInteger(patch.port) && patch.port >= 1024 && patch.port <= 65535)) {
      throw new UserError('Порт должен быть числом от 1024 до 65535');
    }
    if (patch && patch.dns && !/^((https|tcp|quic)(\+local)?:\/\/\S+|[\d.]+|[0-9a-f:]+)$/i.test(patch.dns.trim())) {
      throw new UserError('DNS: укажите IP или адрес вида https://1.1.1.1/dns-query');
    }
    for (const k of ['rulesProxy', 'rulesDirect', 'rulesBlock']) {
      if (!patch || typeof patch[k] !== 'string') continue;
      const { bad } = parseRules(patch[k]);
      if (bad.length) throw new UserError(`Не понимаю правило «${bad[0]}». Укажите сайт, IP или подсеть`);
    }
    this.settings = cleanSettings(patch, before);
    if (typeof this.settings.dns === 'string') this.settings.dns = this.settings.dns.trim();
    this.settingsFile.write(this.settings);
    const diff = NEEDS_RESTART.some((k) => before[k] !== this.settings[k]);
    if (diff && this.isActive()) this.pendingRestart = true;
    this.changed();
    return { restart: diff && this.isActive() };
  }

  resetSettings() {
    return this.setSettings(defaults());
  }

  async shutdown() {
    this.wanted = false;
    this.epoch++;
    clearInterval(this.subTimer);
    this.cancelPing();
    await this.enqueue(async () => {
      await this.dropProxy();
      await this.stopCore();
    });
  }
}

module.exports = { Service, UserError, BYPASS, choosePort };
