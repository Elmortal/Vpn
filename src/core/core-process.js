'use strict';

const { spawn } = require('child_process');
const dgram = require('dgram');
const { EventEmitter } = require('events');
const net = require('net');
const path = require('path');

const delay = (ms) => new Promise((r) => { setTimeout(r, ms); });

// Порт нужен сразу для TCP и UDP: ядро открывает оба. В Windows они заняты
// порознь, а часть диапазонов зарезервирована системой.
async function freePort(preferred, host = '127.0.0.1') {
  const tcp = (port) => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen({ port, host, exclusive: true }, () => {
      const got = s.address().port;
      s.close(() => resolve(got));
    });
  });
  const udp = (port) => new Promise((resolve, reject) => {
    const s = dgram.createSocket('udp4');
    s.once('error', (e) => {
      s.close();
      reject(e);
    });
    s.bind({ port, address: host, exclusive: true }, () => s.close(() => resolve(port)));
  });
  const both = async (port) => udp(await tcp(port));
  if (preferred) {
    try {
      return await both(preferred);
    } catch { /* занят, берём любой свободный */ }
  }
  for (let i = 0; ; i++) {
    try {
      return await both(0);
    } catch (e) {
      if (i > 30) throw e;
    }
  }
}

function canConnect(port, timeout = 400) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (ok) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

// Последняя осмысленная строка вывода ядра -> понятная причина.
function explainCore(text) {
  const t = String(text || '');
  const has = (re) => re.test(t);
  if (has(/without TLS or other encryption is prohibited|trojan without TLS is prohibited/i)) {
    return 'Сервер работает без шифрования. Ядро Xray такие подключения запрещает: нужна ссылка с TLS или Reality';
  }
  if (has(/wintun|unable to (create|open) (the )?adapter|CreateAdapter|driver/i) || has(/tun.*(0xE0000247|digital signature|certificate|0x800B0109|0x80096004)/i)) {
    return 'Не удалось создать адаптер TUN. На Windows 7 для него нужны обновления KB4474419 и KB4490628';
  }
  if (has(/Access is denied|requires elevation|Отказано в доступе/i)) {
    return 'Режиму TUN нужны права администратора';
  }
  if (has(/bind: |Only one usage of each socket address|address already in use/i)) {
    return 'Локальный порт занят другой программой. Поменяйте порт в настройках';
  }
  if (has(/failed to load geo|geosite.*not found|geoip.*not found|code not found/i)) {
    return 'В списке маршрутов есть имя, которого нет в базе geosite или geoip';
  }
  const m = t.match(/Failed to start: (.+)/);
  const line = (m ? m[1] : t.trim().split('\n').pop() || '').split(' > ').pop().trim();
  return line ? `Ядро не запустилось: ${line.slice(0, 220)}` : 'Ядро не запустилось';
}

class CoreError extends Error {
  constructor(message, output) {
    super(message);
    this.output = output;
  }
}

// События: 'line' (строка журнала), 'exit' ({ code, expected, output }).
class CoreProcess extends EventEmitter {
  constructor(exe, helper) {
    super();
    this.exe = exe;
    this.helper = helper;
    this.child = null;
    this.stopping = false;
  }

  get running() {
    return !!this.child;
  }

  async start(config, { port, timeout = 20000 } = {}) {
    this.stopping = false;
    let output = '';
    let exited = false;
    const child = spawn(this.exe, ['run', '-format', 'json', '-c', 'stdin:'], {
      cwd: path.dirname(this.exe),
      windowsHide: true,
      env: { ...process.env, XRAY_LOCATION_ASSET: path.dirname(this.exe) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    let tail = '';
    const onData = (buf) => {
      const text = buf.toString('utf8');
      if (output.length < 16000) output += text;
      const lines = (tail + text).split(/\r?\n/);
      tail = lines.pop();
      for (const l of lines) if (l.trim()) this.emit('line', l);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.stdin.on('error', () => {});

    const gone = new Promise((resolve) => {
      const finish = (code, err) => {
        if (exited) return;
        exited = true;
        if (tail.trim()) this.emit('line', tail);
        if (this.child === child) this.child = null;
        resolve();
        this.emit('exit', { code, expected: this.stopping, output, error: err });
      };
      child.once('exit', (code) => setTimeout(() => finish(code), 30));
      child.once('error', (err) => finish(-1, err));
    });
    child.gone = gone;
    if (child.pid && this.helper) this.helper.track(child.pid);

    // Конфиг с ключами идёт через stdin и на диск не попадает.
    child.stdin.end(JSON.stringify(config));

    const until = Date.now() + timeout;
    while (Date.now() < until) {
      if (exited) break;
      // Для TUN порт открывается раньше, чем адаптер готов, поэтому ждём
      // ещё и строку «started».
      if (/ started\b/.test(output) && await canConnect(port)) return;
      await delay(60);
    }
    if (exited) throw new CoreError(explainCore(output), output);
    await this.stop();
    throw new CoreError('Ядро не успело запуститься', output);
  }

  async stop() {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    // Ядру нужно завершиться самому: так оно вернёт маршруты и настройки сети.
    const asked = this.helper ? await this.helper.interrupt(child.pid) : child.kill('SIGINT');
    if (asked) await Promise.race([child.gone, delay(4000)]);
    if (this.child === child) {
      child.kill('SIGKILL');
      await Promise.race([child.gone, delay(2000)]);
    }
  }
}

module.exports = { CoreProcess, CoreError, freePort, canConnect, explainCore, delay };
