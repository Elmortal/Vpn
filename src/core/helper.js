'use strict';

const { spawn } = require('child_process');
const path = require('path');

const clean = (s) => String(s === undefined || s === null ? '' : s).replace(/[\t\r\n]+/g, ' ');

// Обёртка над vantage-helper.exe: одна команда — одна строка ответа.
class Helper {
  constructor(exe) {
    this.exe = exe;
    this.child = null;
    this.queue = [];
    this.info = { admin: false, os: '', machine: '' };
  }

  start() {
    return new Promise((resolve, reject) => {
      // detached обязателен: обычных потомков Node держит в общем задании
      // Windows и убивает вместе с собой, а помощник должен пережить падение
      // программы и вернуть настройки прокси.
      const child = spawn(this.exe, [], {
        cwd: path.dirname(this.exe), detached: true, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
      });
      this.child = child;
      let tail = '';
      const fail = (e) => {
        if (this.child === child) this.child = null;
        const waiting = this.queue.splice(0);
        for (const w of waiting) w.reject(e);
        reject(e);
      };
      child.once('error', fail);
      child.once('exit', (code) => fail(new Error(`Помощник остановился (код ${code})`)));
      child.stdin.on('error', () => {});
      child.stdout.on('data', (d) => {
        const lines = (tail + d.toString('utf8')).split('\n');
        tail = lines.pop();
        for (const line of lines) {
          const f = line.replace(/\r$/, '').split('\t');
          if (f[0] === 'ready') {
            this.info = { admin: f[1] === '1', os: f[2] || '', machine: f[3] || '' };
            resolve(this.info);
            continue;
          }
          const w = this.queue.shift();
          if (!w) continue;
          if (f[0] === 'ok') w.resolve(f.slice(1));
          else w.reject(Object.assign(new Error(`Системная ошибка ${f[1]}`), { code: Number(f[1]) }));
        }
      });
    });
  }

  send(...fields) {
    if (!this.child) return Promise.reject(new Error('Помощник не запущен'));
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
      this.child.stdin.write(`${fields.map(clean).join('\t')}\n`);
    });
  }

  async setProxy(server, bypass) {
    const [flags, prev, prevBypass, pac] = await this.send('proxy', server, bypass);
    return { flags: Number(flags) || 1, server: prev || '', bypass: prevBypass || '', pac: pac || '' };
  }

  clearProxy() {
    return this.send('unproxy');
  }

  async restoreIfOurs(ours, prev) {
    const [changed] = await this.send('restore', ours, prev.flags, prev.server, prev.bypass, prev.pac);
    return changed === '1';
  }

  async queryProxy() {
    const [flags, server, bypass] = await this.send('query');
    return { flags: Number(flags), server: server || '', bypass: bypass || '' };
  }

  track(pid) {
    return this.send('track', pid).catch(() => {});
  }

  async interrupt(pid) {
    try {
      const [gone] = await this.send('interrupt', pid);
      return gone === '1';
    } catch {
      return false;
    }
  }

  runElevated(exe, args, dir) {
    return this.send('runas', exe, args, dir);
  }

  stop() {
    if (this.child) this.child.stdin.end();
  }
}

// Заглушка для разработки вне Windows.
class NullHelper {
  constructor() {
    this.info = { admin: true, os: '', machine: 'dev' };
    this.proxy = '';
  }

  async start() { return this.info; }

  async setProxy(server) { this.proxy = server; return { flags: 1, server: '', bypass: '', pac: '' }; }

  async clearProxy() { this.proxy = ''; }

  async restoreIfOurs() { return false; }

  async queryProxy() { return { flags: this.proxy ? 3 : 1, server: this.proxy, bypass: '' }; }

  async track() { /* нечего отслеживать */ }

  async interrupt(pid) {
    try {
      process.kill(pid, 'SIGINT');
      return true;
    } catch {
      return false;
    }
  }

  async runElevated() { throw new Error('Только для Windows'); }

  stop() { /* нечего останавливать */ }
}

module.exports = { Helper, NullHelper };
