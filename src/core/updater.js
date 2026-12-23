'use strict';

// Обновления по воздуху. В каждом релизе на GitHub лежит latest.json:
//   { version, date, notes, base, files: { "setup-x64": { name, size, sha512 } } }
// Клиент сверяет версию, качает свой файл, проверяет размер и SHA-512.
// Установленная версия запускает тихий установщик, портативная заменяет
// собственные файлы (см. portable-update.js).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const http = require('./http');

function parseVersion(v) {
  const m = String(v || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] || '' } : null;
}

function isNewer(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] > y.n[i];
  if (x.pre === y.pre) return false;
  if (!x.pre || !y.pre) return !x.pre;
  return x.pre.localeCompare(y.pre, 'en', { numeric: true }) > 0;
}

class Updater extends EventEmitter {
  /**
   * opts: { feed, version, kind: 'setup'|'portable', arch: 'x64'|'ia32', dir, proxy: () => proxy|null,
   *         prepare: (file) => Promise — подготовка до того, как предложить установку }
   */
  constructor(opts) {
    super();
    this.opts = opts;
    // idle | checking | none | available | downloading | preparing | ready | error
    this.state = { status: 'idle', version: '', notes: '', percent: 0, error: '', checkedAt: 0 };
    this.found = null;
    this.file = null;
  }

  set(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  // Сначала через VPN, если он включён: GitHub бывает недоступен напрямую.
  async request(fn) {
    const proxy = this.opts.proxy && this.opts.proxy();
    if (proxy) {
      try {
        return await fn({ proxy });
      } catch { /* пробуем напрямую */ }
    }
    return fn({});
  }

  async check() {
    if (['checking', 'downloading', 'preparing', 'ready'].includes(this.state.status)) return this.state;
    this.set({ status: 'checking', error: '' });
    try {
      const res = await this.request((o) => http.get(this.opts.feed, { ...o, timeout: 15000, maxSize: 1 << 20 }));
      if (res.status === 404) {
        this.set({ status: 'none', checkedAt: Date.now() });
        return this.state;
      }
      if (res.status !== 200) throw new Error(`Сервер обновлений ответил ${res.status}`);
      const m = JSON.parse(res.body.toString('utf8'));
      const f = m.files && m.files[`${this.opts.kind}-${this.opts.arch}`];
      if (!f || !isNewer(m.version, this.opts.version)) {
        this.set({ status: 'none', checkedAt: Date.now() });
        return this.state;
      }
      if (!/^[A-Za-z0-9._-]+$/.test(f.name) || !/^[0-9a-f]{128}$/.test(f.sha512) || !(f.size > 0)) {
        throw new Error('Описание обновления повреждено');
      }
      this.found = { version: m.version, url: new URL(f.name, new URL(m.base || '.', this.opts.feed)).toString(), ...f };
      this.set({ status: 'available', version: m.version, notes: String(m.notes || '').slice(0, 4000), size: f.size, checkedAt: Date.now() });
    } catch (e) {
      this.set({ status: 'error', error: http.explain(e), checkedAt: Date.now() });
    }
    return this.state;
  }

  async download() {
    if (!this.found || ['downloading', 'preparing', 'ready'].includes(this.state.status)) return this.state;
    const f = this.found;
    const dest = path.join(this.opts.dir, f.name);
    this.set({ status: 'downloading', percent: 0, error: '' });
    try {
      fs.mkdirSync(this.opts.dir, { recursive: true });
      this.cleanup(f.name);
      // Файл с прошлого раза годится, если сумма совпала.
      if (!(await this.matches(dest, f))) {
        await this.request((o) => this.fetchFile(f, dest, o));
        if (!(await this.matches(dest, f))) throw new Error('Контрольная сумма не совпала, файл удалён');
      }
      if (this.opts.prepare) {
        this.set({ status: 'preparing', percent: 100 });
        await this.opts.prepare(dest);
      }
      this.file = dest;
      this.set({ status: 'ready', percent: 100 });
    } catch (e) {
      fs.rmSync(dest, { force: true });
      this.set({ status: 'error', error: `Не удалось скачать обновление. ${http.explain(e)}` });
    }
    return this.state;
  }

  async matches(file, f) {
    let st;
    try {
      st = fs.statSync(file);
    } catch {
      return false;
    }
    if (st.size !== f.size) return false;
    const h = crypto.createHash('sha512');
    for await (const chunk of fs.createReadStream(file)) h.update(chunk);
    return h.digest('hex') === f.sha512;
  }

  async fetchFile(f, dest, o) {
    const res = await http.stream(f.url, { ...o, timeout: 30000 });
    if (res.statusCode !== 200) {
      res.resume();
      throw new Error(`Сервер обновлений ответил ${res.statusCode}`);
    }
    const part = `${dest}.part`;
    const out = fs.createWriteStream(part);
    let got = 0;
    let shown = 0;
    await new Promise((resolve, reject) => {
      const fail = (e) => {
        res.destroy();
        out.destroy();
        reject(e);
      };
      res.on('data', (c) => {
        got += c.length;
        if (got > f.size) {
          fail(new Error('Файл больше заявленного'));
          return;
        }
        const pct = Math.floor((got / f.size) * 100);
        if (pct !== shown) {
          shown = pct;
          this.set({ percent: pct });
        }
      });
      res.once('error', fail);
      res.once('aborted', () => fail(Object.assign(new Error('Соединение оборвалось'), { code: 'ECONNRESET' })));
      out.once('error', fail);
      out.once('finish', resolve);
      res.pipe(out);
    });
    fs.renameSync(part, dest);
  }

  // Скачанное, но не установленное обновление остаётся до следующего раза.
  cleanup(keep = '') {
    let names = [];
    try {
      names = fs.readdirSync(this.opts.dir);
    } catch { /* папки ещё нет */ }
    for (const n of names) if (n !== keep) fs.rmSync(path.join(this.opts.dir, n), { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { Updater, isNewer };
