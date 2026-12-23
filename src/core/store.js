'use strict';

const fs = require('fs');
const path = require('path');

const defaults = () => ({
  mode: 'proxy', // proxy | tun
  port: 10808,
  allowLan: false,
  ipv6: false,
  dns: '',
  fragment: false,
  route: 'all', // all | ru | blocked
  blockAds: false,
  rulesProxy: '',
  rulesDirect: '',
  rulesBlock: '',
  autostart: false,
  startHidden: false,
  autoConnect: false,
  closeToTray: true,
  subHours: 12,
  sendHwid: true,
  userAgent: '',
  pingMethod: 'proxy', // proxy | tcp
  theme: 'system', // system | light | dark
  autoUpdate: true,
  happLinks: false,
});

const CHECK = {
  mode: ['proxy', 'tun'],
  route: ['all', 'ru', 'blocked'],
  pingMethod: ['proxy', 'tcp'],
  theme: ['system', 'light', 'dark'],
};

// Принимает только известные ключи нужного типа.
function cleanSettings(patch, base = defaults()) {
  const out = { ...base };
  const ref = defaults();
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in ref) || typeof v !== typeof ref[k]) continue;
    if (CHECK[k] && !CHECK[k].includes(v)) continue;
    if (k === 'port' && !(Number.isInteger(v) && v >= 1024 && v <= 65535)) continue;
    if (k === 'subHours' && !(Number.isInteger(v) && v >= 0 && v <= 168)) continue;
    out[k] = typeof v === 'string' ? v.slice(0, 200000) : v;
  }
  return out;
}

class JsonFile {
  constructor(file) {
    this.file = file;
  }

  read(fallback) {
    for (const f of [this.file, `${this.file}.bak`]) {
      try {
        return JSON.parse(fs.readFileSync(f, 'utf8'));
      } catch { /* пробуем резервную копию */ }
    }
    return fallback;
  }

  // Запись через временный файл: при сбое питания остаётся прежняя версия.
  write(data) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, JSON.stringify(data, null, 1));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`);
    } catch { /* копия не обязательна */ }
    fs.renameSync(tmp, this.file);
  }

  remove() {
    for (const f of [this.file, `${this.file}.bak`]) fs.rmSync(f, { force: true });
  }
}

module.exports = { defaults, cleanSettings, JsonFile };
