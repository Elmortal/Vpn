'use strict';

// Список серверов, добавление и подписки.
V.servers = (() => {
  const { h, icon } = V;
  const root = document.getElementById('servers');
  let S = null;
  let query = '';
  let byPing = localStorage.getItem('sort') === 'ping';
  const folded = new Set(JSON.parse(localStorage.getItem('folded') || '[]'));

  const PROTO = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', shadowsocks: 'Shadowsocks', hysteria: 'Hysteria2', hysteria2: 'Hysteria2', socks: 'SOCKS', wireguard: 'WireGuard', http: 'HTTP' };
  const NET = { xhttp: 'XHTTP', splithttp: 'XHTTP', grpc: 'gRPC', ws: 'WebSocket', websocket: 'WebSocket', httpupgrade: 'HTTPUpgrade', kcp: 'mKCP', mkcp: 'mKCP' };
  const kind = (p) => [
    PROTO[p.protocol] || p.protocol,
    p.security === 'reality' ? 'Reality' : p.security === 'tls' && !/^(trojan|hyst)/.test(p.protocol) ? 'TLS' : '',
    NET[p.transport] || '',
    p.custom ? 'готовый конфиг' : '',
  ].filter(Boolean).join(' · ');

  // ---------- постоянная разметка ----------

  const search = h('input', {
    type: 'search', placeholder: 'Найти сервер', 'aria-label': 'Найти сервер', spellcheck: false,
    oninput: () => {
      query = search.value.trim().toLowerCase();
      renderList();
    },
  });
  const pingBtn = h('button.btn', { type: 'button', onclick: () => V.call('ping') });
  const sortBtn = h('button.btn.square', {
    type: 'button',
    title: 'Сначала быстрые',
    'aria-label': 'Сначала быстрые',
    onclick: () => {
      byPing = !byPing;
      localStorage.setItem('sort', byPing ? 'ping' : '');
      renderAll();
    },
  }, icon('sort'));
  const tools = h('div.tools', {},
    h('label.search', {}, icon('search'), search),
    sortBtn, pingBtn,
    h('button.btn.main', { type: 'button', onclick: () => addDialog() }, icon('plus'), 'Добавить'));
  const list = h('div.list');

  // ---------- пустой список ----------

  const emptyInput = h('textarea', { rows: 3, placeholder: 'https://…  или  vless://…', spellcheck: false, 'aria-label': 'Ссылка подписки или ключ' });
  const emptyError = h('p.err', { role: 'alert', hidden: true });
  const emptyBtn = h('button.btn.main', { type: 'submit' }, 'Добавить');
  const empty = h('div.empty', {}, h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (await submitAdd(emptyInput, emptyError, emptyBtn)) emptyInput.value = '';
    },
  },
  h('h2', {}, 'Добавьте первый сервер'),
  h('p', {}, 'Вставьте ссылку подписки или ключ, который выдал ваш VPN-провайдер.'),
  emptyInput, emptyError,
  h('div.actions', {}, emptyBtn, h('button.btn', { type: 'button', onclick: () => pasteInto(emptyInput) }, 'Вставить из буфера')),
  h('p.fine', {}, 'Подходят VLESS, VMess, Trojan, Shadowsocks, Hysteria2, WireGuard, SOCKS и конфиги Xray в JSON.')));

  root.append(tools, list, empty);

  async function pasteInto(field) {
    const text = await V.call('readClipboard');
    if (!text || !text.trim()) {
      V.toast('Буфер обмена пуст');
      return;
    }
    field.value = text.trim();
    field.focus();
  }

  async function submitAdd(field, errorEl, button) {
    errorEl.hidden = true;
    button.disabled = true;
    const label = button.textContent;
    button.textContent = 'Добавляю…';
    const r = await V.ask('add', field.value);
    button.disabled = false;
    button.textContent = label;
    if (!r.ok) {
      errorEl.textContent = r.message;
      errorEl.hidden = false;
      field.focus();
      return false;
    }
    announce(r.value);
    return true;
  }

  function announce(a) {
    const n = (x) => `${x} ${V.plural(x, 'сервер', 'сервера', 'серверов')}`;
    let text = '';
    if (a.kind === 'subscription') text = `«${a.title}»: ${n(a.count)}`;
    else if (a.kind === 'updated') text = `Подписка «${a.title}» уже была, обновлена`;
    else text = a.added ? `Добавлено: ${n(a.added)}` : 'Этот сервер уже есть в списке';
    if (a.skipped) text += `. Не подошло: ${a.skipped}`;
    V.toast(text);
  }

  function addDialog(text = '') {
    const field = h('textarea', { rows: 5, placeholder: 'https://…  или  vless://…', spellcheck: false, 'aria-label': 'Ссылка подписки или ключ', value: text });
    const err = h('p.err', { role: 'alert', hidden: true });
    const p = V.dialog('Добавить сервер или подписку', h('div', {},
      h('p', {}, 'Вставьте ссылку подписки, один или несколько ключей или конфиг Xray.'), field, err), [
      { label: 'Вставить из буфера', run: () => pasteInto(field) },
      { label: 'Отмена', run: (d) => d() },
      {
        label: 'Добавить',
        main: true,
        run: async (d) => {
          const btn = field.closest('dialog').querySelector('.btn.main');
          if (await submitAdd(field, err, btn)) d();
        },
      },
    ]);
    field.focus();
    return p;
  }

  // ---------- меню ----------

  async function fastest(ids) {
    if (S.pinging) return;
    V.toast('Ищу самый быстрый сервер');
    const r = await V.ask('ping', ids);
    if (!r.ok) {
      V.toast(r.message, 'error');
      return;
    }
    const fresh = await V.call('state');
    const best = ids.filter((id) => fresh.state.pings[id] > 0).sort((a, b) => fresh.state.pings[a] - fresh.state.pings[b])[0];
    if (!best) V.toast('Ни один сервер не ответил', 'error');
    else {
      await V.call('select', best);
      const all = fresh.state.groups.flatMap((g) => g.servers);
      V.toast(`Самый быстрый: ${all.find((p) => p.id === best).name}`);
    }
  }

  function groupMenu(anchor, g) {
    const m = g.meta || {};
    const ids = g.servers.map((p) => p.id);
    V.menu(anchor, [
      { label: 'Выбрать самый быстрый', run: () => fastest(ids) },
      { label: 'Проверить серверы', run: () => V.call('ping', ids) },
      m.page && { label: 'Личный кабинет', run: () => V.call('openUrl', m.page) },
      m.support && { label: 'Поддержка провайдера', run: () => V.call('openUrl', m.support) },
      null,
      g.url && { label: 'Копировать ссылку', run: () => V.call('copy', g.url).then(() => V.toast('Ссылка скопирована')) },
      { label: 'Переименовать', run: () => rename(g) },
      {
        label: g.url ? 'Удалить подписку' : 'Удалить все',
        danger: true,
        run: async () => {
          const n = g.servers.length;
          if (await V.confirm(`Удалить «${g.title}»?`, `Из списка пропадёт ${n} ${V.plural(n, 'сервер', 'сервера', 'серверов')}.`, 'Удалить')) V.call('removeGroup', g.id);
        },
      },
    ].filter((x) => x !== '' && x !== undefined && x !== false));
  }

  function rename(g) {
    const field = h('input', { type: 'text', maxLength: 80, value: g.title, 'aria-label': 'Название' });
    V.dialog('Название подписки', field, [
      { label: 'Отмена', run: (d) => d() },
      { label: 'Сохранить', main: true, run: async (d) => { await V.call('renameGroup', g.id, field.value); d(); } },
    ]);
    field.select();
  }

  function serverMenu(anchor, p, at) {
    V.menu(anchor, [
      { label: 'Проверить', run: () => V.call('ping', [p.id]) },
      { label: 'Копировать ключ', run: async () => V.toast(await V.call('copyLink', p.id) ? 'Ключ скопирован' : 'У этого сервера нет ссылки') },
      { label: 'Удалить', danger: true, run: () => V.call('removeServer', p.id) },
    ], at);
  }

  // ---------- строки ----------

  const rows = new Map();
  const heads = new Map();

  function pingView(ms, active) {
    if (ms === undefined) return h('span.ping');
    if (ms === null) return h('span.ping.wait', { 'aria-label': 'Проверяется' }, active ? '…' : '');
    if (ms === -1) return h('span.ping.dead', {}, 'нет ответа');
    if (ms === 0) return h('span.ping', { title: 'UDP-сервер так проверить нельзя' }, '–');
    const q = ms < 250 ? 'good' : ms < 700 ? 'mid' : 'slow';
    return h(`span.ping.${q}`, {}, `${ms}\u00a0мс`);
  }

  function row(p) {
    const on = S.selected === p.id;
    const live = S.conn.serverId === p.id && S.conn.status === 'on' && !(S.conn.check && S.conn.check.state === 'fail');
    const ms = S.pings[p.id];
    const key = [p.name, p.country, on, live, ms === undefined ? 'u' : ms, S.pinging].join('|');
    const old = rows.get(p.id);
    if (old && old.key === key) return old.el;
    const hadFocus = old && old.el.contains(document.activeElement);
    const el = h(`div.row${on ? '.on' : ''}${live ? '.live' : ''}`, {
      oncontextmenu: (e) => {
        e.preventDefault();
        serverMenu(el, p, { x: e.clientX, y: e.clientY });
      },
    },
    h('button.pick', { type: 'button', 'aria-pressed': String(on), onclick: () => V.call('select', p.id), ondblclick: () => { if (!['on', 'connecting'].includes(S.conn.status)) V.call('toggle'); } },
      V.flag(p.country),
      h('span.name', {}, h('b', { title: p.name }, p.name), h('small', {}, live ? `Подключён · ${kind(p)}` : kind(p))),
      pingView(ms, S.pinging)),
    h('button.more', { type: 'button', 'aria-label': `Действия: ${p.name}`, onclick: (e) => serverMenu(e.currentTarget, p) }, icon('dots')));
    rows.set(p.id, { key, el });
    if (hadFocus) requestAnimationFrame(() => el.querySelector('.pick').focus({ preventScroll: true }));
    return el;
  }

  function facts(g) {
    const out = [];
    const i = (g.meta || {}).info;
    if (i) {
      if (i.total) out.push(`${V.bytes(i.used)} из ${V.bytes(i.total)}`);
      else if (i.used) out.push(`${V.bytes(i.used)} израсходовано`);
      if (i.expire) out.push(i.expire * 1000 < Date.now() ? `закончилась ${V.day(i.expire * 1000)}` : `до ${V.day(i.expire * 1000)}`);
    }
    if (!out.length) out.push(`${g.servers.length} ${V.plural(g.servers.length, 'сервер', 'сервера', 'серверов')}`);
    if (g.url && g.updated) out.push(`обновлена ${V.ago(g.updated)}`);
    return out.join(' · ');
  }

  function head(g) {
    const shut = folded.has(g.id);
    const key = JSON.stringify([g.title, g.meta, g.error, g.busy, g.skipped, g.servers.length, shut, facts(g)]);
    const old = heads.get(g.id);
    if (old && old.key === key) return old.el;
    const i = (g.meta || {}).info;
    const share = i && i.total ? Math.min(1, i.used / i.total) : 0;
    const bar = share ? h(`span.quota${share > 0.9 ? '.low' : ''}`, { 'aria-hidden': 'true' }, h('i')) : null;
    if (bar) bar.firstChild.style.width = `${Math.max(1, share * 100)}%`;
    const el = h('header.group', {},
      h('button.fold', {
        type: 'button',
        'aria-expanded': String(!shut),
        onclick: () => {
          if (shut) folded.delete(g.id);
          else folded.add(g.id);
          localStorage.setItem('folded', JSON.stringify([...folded]));
          renderList();
        },
      }, icon('down'), h('span.name', {}, h('b', {}, g.title), h('small', {}, facts(g)))),
      g.url && h(`button.ib${g.busy ? '.busy' : ''}`, { type: 'button', title: 'Обновить подписку', 'aria-label': 'Обновить подписку', disabled: g.busy, onclick: () => V.call('updateGroup', g.id) }, icon('refresh')),
      h('button.ib', { type: 'button', title: 'Действия', 'aria-label': `Действия: ${g.title}`, 'aria-haspopup': 'menu', onclick: (e) => groupMenu(e.currentTarget, g) }, icon('dots')),
      bar,
      g.error && h('p.err', {}, `Не обновилась: ${g.error}`),
      g.meta && g.meta.announce && h('p.say', {}, g.meta.announce),
      g.skipped > 0 && h('p.say', { title: g.skipReason }, `Не подошло серверов: ${g.skipped}. ${g.skipReason}`));
    heads.set(g.id, { key, el });
    return el;
  }

  const speed = (id) => {
    const v = S.pings[id];
    if (v > 0) return v;
    return v === 0 ? 1e6 : v === -1 ? 1e8 : 1e7;
  };

  // Меняет только то, что изменилось: список бывает на сотни строк.
  function place(parent, want) {
    let at = parent.firstChild;
    for (const el of want) {
      if (el === at) at = at.nextSibling;
      else parent.insertBefore(el, at);
    }
    while (at) {
      const next = at.nextSibling;
      at.remove();
      at = next;
    }
  }

  const nothing = h('p.nothing');

  function renderList() {
    const want = [];
    const words = query.split(/\s+/).filter(Boolean);
    for (const g of S.groups) {
      let items = g.servers;
      if (words.length) {
        items = items.filter((p) => {
          const hay = `${p.name} ${V.country(p.country)} ${kind(p)} ${p.address}`.toLowerCase();
          return words.every((x) => hay.includes(x));
        });
        if (!items.length) continue;
      }
      if (byPing) items = [...items].sort((a, b) => speed(a.id) - speed(b.id));
      want.push(head(g));
      if (!folded.has(g.id) || words.length) want.push(...items.map(row));
    }
    if (!want.length) {
      nothing.textContent = `По запросу «${search.value.trim()}» ничего нет`;
      want.push(nothing);
    }
    place(list, want);
  }

  function renderAll() {
    const any = S.groups.length > 0;
    tools.hidden = !any;
    list.hidden = !any;
    empty.hidden = any;
    if (!any) {
      rows.clear();
      heads.clear();
      return;
    }
    const alive = new Set(S.groups.flatMap((g) => [g.id, ...g.servers.map((p) => p.id)]));
    for (const m of [rows, heads]) for (const id of m.keys()) if (!alive.has(id)) m.delete(id);
    if (pingBtn.dataset.on !== String(S.pinging)) {
      pingBtn.dataset.on = String(S.pinging);
      pingBtn.replaceChildren(icon(S.pinging ? 'stop' : 'gauge'), S.pinging ? 'Остановить' : 'Проверить');
    }
    sortBtn.setAttribute('aria-pressed', String(byPing));
    renderList();
  }

  return {
    render(state) {
      S = state;
      renderAll();
    },
    addDialog,
    announce,
    kind,
    reveal() {
      const r = rows.get(S.selected);
      if (r) r.el.scrollIntoView({ block: 'nearest' });
    },
    focusSearch() {
      search.focus();
      search.select();
    },
  };
})();
