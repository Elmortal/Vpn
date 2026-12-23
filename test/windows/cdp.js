'use strict';

const fs = require('fs');
const { delay } = require('../../src/core/core-process');

// Управление окном собранной программы через порт отладки Chromium.
class Page {
  static async open(port, timeout = 40000) {
    const end = Date.now() + timeout;
    for (;;) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
        const t = list.find((x) => x.type === 'page' && /index\.html$/.test(x.url));
        if (t) {
          const p = new Page();
          p.ws = new WebSocket(t.webSocketDebuggerUrl);
          p.id = 0;
          p.wait = new Map();
          p.ws.onmessage = (m) => {
            const d = JSON.parse(m.data);
            const w = p.wait.get(d.id);
            if (w) {
              p.wait.delete(d.id);
              w(d);
            }
          };
          await new Promise((ok, no) => { p.ws.onopen = ok; p.ws.onerror = no; });
          await p.until('document.body.classList.contains("ready")', 30000);
          return p;
        }
      } catch { /* окно ещё не открылось */ }
      if (Date.now() > end) throw new Error('Окно программы не появилось');
      await delay(250);
    }
  }

  send(method, params = {}) {
    return new Promise((r) => {
      const id = ++this.id;
      this.wait.set(id, r);
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception.description);
    return r.result.result.value;
  }

  call(name, ...args) {
    return this.eval(`window.vantage.call(${JSON.stringify(name)}, ...${JSON.stringify(args)})`);
  }

  async until(expression, timeout = 25000) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
      last = await this.eval(expression);
      if (last) return last;
      await delay(150);
    }
    const s = await this.eval('document.getElementById("status").textContent + " / " + document.getElementById("substatus").textContent + " / " + document.getElementById("who").textContent');
    throw new Error(`Не дождались: ${expression}. На экране: ${s}`);
  }

  async shot(file) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
  }

  close() {
    this.ws.close();
  }
}

module.exports = { Page };
