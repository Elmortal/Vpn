'use strict';

(async () => {
  const { h, icon } = V;
  const $ = (id) => document.getElementById(id);
  let S = null;
  let U = null;

  const MODES = {
    proxy: { label: 'Системный прокси', hint: 'Браузеры и большинство программ' },
    tun: { label: 'TUN', hint: 'Все программы и игры. Нужны права администратора' },
  };
  const ROUTES = {
    all: { label: 'Все сайты', hint: 'Весь трафик идёт через сервер' },
    ru: { label: 'Кроме российских', hint: 'Российские сайты открываются напрямую' },
    blocked: { label: 'Заблокированные', hint: 'Через сервер только то, что закрыто в России' },
  };

  // ---------- левая панель ----------

  function look() {
    const { status, check } = S.conn;
    if (status === 'error') return 'bad';
    if (status === 'on' && check && check.state === 'fail') return 'bad';
    return status;
  }

  function current() {
    const all = S.groups.flatMap((g) => g.servers);
    return all.find((p) => p.id === (S.conn.serverId || S.selected)) || all.find((p) => p.id === S.selected) || all[0] || null;
  }

  let whoKey = '';
  function renderSea() {
    const { conn } = S;
    const p = current();
    const state = look();
    $('sea').dataset.state = state;
    V.sea.set(state);

    const c = conn.check || {};
    $('status').textContent = {
      off: 'Отключено',
      connecting: 'Подключаюсь',
      stopping: 'Отключаюсь',
      on: c.state === 'fail' ? 'Нет связи' : 'Подключено',
      error: 'Не подключилось',
    }[conn.status];

    const sub = $('substatus');
    let text = '';
    if (conn.status === 'off') text = p ? 'Интернет идёт напрямую' : 'Сначала добавьте сервер справа';
    else if (conn.status === 'error') text = conn.error;
    else if (c.state === 'fail') text = c.reason;
    else if (conn.status === 'on') text = V.clock(Date.now() - conn.since);
    if (sub.textContent !== text) sub.textContent = text;
    sub.classList.toggle('time', conn.status === 'on' && c.state !== 'fail');

    const on = ['on', 'connecting'].includes(conn.status);
    $('power').setAttribute('aria-label', on ? 'Отключить' : 'Подключить');
    $('power').title = on ? 'Отключить' : 'Подключить';
    $('power').disabled = !p || conn.status === 'stopping';

    let place = p ? V.servers.kind(p) : 'Список пуст';
    if (conn.status === 'on' && c.state === 'ok') {
      place = [V.country(c.country), c.ip].filter(Boolean).join(' · ') || 'Сервер отвечает';
    } else if (conn.status === 'on' && c.state === 'pending') place = 'Проверяю соединение…';
    const key = [p && p.id, p && p.name, place, c.state].join('|');
    if (key !== whoKey) {
      whoKey = key;
      $('who').replaceChildren(
        p ? V.flag(p.country) : V.flag(''),
        h('span.name', {}, h('b', { title: p ? p.name : '' }, p ? p.name : 'Сервер не выбран'), h('small', {}, place)),
        c.state === 'fail' ? h('button.again', { type: 'button', onclick: () => V.call('recheck') }, 'Проверить ещё раз') : '',
      );
    }
    $('mode').replaceChildren(h('span', {}, MODES[S.settings.mode].label), icon('down'));
    $('mode').setAttribute('aria-label', `Режим: ${MODES[S.settings.mode].label}`);
    $('route').replaceChildren(h('span', {}, ROUTES[S.settings.route].label), icon('down'));
    $('route').setAttribute('aria-label', `Через VPN: ${ROUTES[S.settings.route].label}`);
  }

  setInterval(() => {
    if (S && S.conn.status === 'on' && !document.hidden && $('substatus').classList.contains('time')) {
      $('substatus').textContent = V.clock(Date.now() - S.conn.since);
    }
  }, 1000);

  function traffic(t) {
    $('down').textContent = `${V.bytes(t.down)}/с`;
    $('up').textContent = `${V.bytes(t.up)}/с`;
    V.sea.speed(t.down + t.up);
  }

  // Режим и маршрут меняются из главной панели, поэтому применяются сразу.
  async function quick(patch) {
    const r = await V.call('setSettings', patch);
    if (r && r.restart) V.call(S.conn.status === 'on' && patch.mode === 'tun' && !S.admin ? 'elevate' : 'connect');
  }
  const picker = (id, key, map) => $(id).addEventListener('click', () => V.menu($(id), Object.entries(map).map(([v, o]) => ({
    label: o.label, hint: o.hint, checked: S.settings[key] === v, run: () => { if (S.settings[key] !== v) quick({ [key]: v }); },
  }))));
  picker('mode', 'mode', MODES);
  picker('route', 'route', ROUTES);
  $('power').addEventListener('click', () => V.call('toggle'));

  // ---------- вкладки и окно ----------

  let tab = 'servers';
  function show(name) {
    tab = name;
    for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === name));
    for (const id of ['servers', 'settings', 'log']) $(id).hidden = id !== name;
    if (name === 'log') logView.show();
  }
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) show(b.dataset.tab);
  });
  $('tabs').addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    const all = [...$('tabs').children];
    const next = all[(all.findIndex((b) => b.dataset.tab === tab) + d + all.length) % all.length];
    show(next.dataset.tab);
    next.focus();
  });
  $('min').addEventListener('click', () => V.call('minimize'));
  $('max').addEventListener('click', () => V.call('maximize'));
  $('close').addEventListener('click', () => V.call('close'));
  const windowState = (w) => {
    document.body.classList.toggle('max', w.maximized);
    $('max').setAttribute('aria-label', w.maximized ? 'Вернуть размер' : 'Развернуть');
    $('max').querySelector('path').setAttribute('d', w.maximized ? 'M2.5 4.5h5v5h-5zM4.5 4.5v-2h5v5h-2' : 'M2.5 2.5h7v7h-7z');
  };

  // ---------- уведомление над списком ----------

  let noticeKey = '';
  function notice() {
    let n = null;
    if (S.pendingRestart) n = ['Новые настройки заработают после переподключения', 'Переподключить', () => V.call('connect')];
    else if (U && U.status === 'ready') n = [`Версия ${U.version} скачана`, 'Перезапустить и обновить', () => V.call('updateInstall')];
    else if (U && U.status === 'available') n = [`Вышла версия ${U.version}`, 'Скачать', () => V.call('updateDownload')];
    const key = n ? n[0] : '';
    if (key === noticeKey) return;
    noticeKey = key;
    $('notice').replaceChildren(...(n ? [h('div.notice', {}, h('span', {}, n[0]), h('button.btn.small', { type: 'button', onclick: (ev) => {
      ev.currentTarget.disabled = true;
      const b = ev.currentTarget;
      Promise.resolve(n[2]()).finally(() => { b.disabled = false; });
    } }, n[1]))] : []));
  }

  // ---------- журнал ----------

  const logView = (() => {
    const lines = [];
    const box = h('ol.lines', { tabIndex: 0, 'aria-label': 'Записи журнала' });
    const time = (t) => new Date(t).toLocaleTimeString('ru-RU');
    const asText = (l) => `${time(l.t)}  ${l.source === 'core' ? 'ядро  ' : ''}${l.text}`;
    $('log').append(
      h('div.tools', {}, h('p.lead', {}, 'События программы и ядра Xray. Здесь бывают адреса сайтов и серверов: проверьте, прежде чем кому-то отправлять.'),
        h('button.btn', { type: 'button', onclick: () => V.call('copy', lines.map(asText).join('\r\n')).then(() => V.toast('Журнал скопирован')) }, icon('copy'), 'Копировать')),
      box,
    );
    const li = (l) => h(`li${l.source === 'core' ? '.core' : ''}`, {}, h('time', {}, time(l.t)), h('span', {}, l.text));
    return {
      add(l) {
        lines.push(l);
        if (lines.length > 1000) lines.splice(0, 300);
        if (tab !== 'log') return;
        const end = box.scrollHeight - box.scrollTop - box.clientHeight < 30;
        box.append(li(l));
        while (box.children.length > 1000) box.firstChild.remove();
        if (end) box.scrollTop = box.scrollHeight;
      },
      show() {
        box.replaceChildren(...lines.map(li));
        box.scrollTop = box.scrollHeight;
      },
      fill(all) {
        lines.push(...all);
      },
    };
  })();

  // ---------- запуск ----------

  function render(s) {
    S = s;
    if (s.conn.status !== 'on') traffic({ up: 0, down: 0 });
    // Сначала справочные функции списка, потом панель, которая ими пользуется.
    V.servers.render(s);
    renderSea();
    V.settings.render(s);
    notice();
  }

  window.vantage.on('state', (s) => { if (S) render(s); });
  window.vantage.on('traffic', (t) => { if (S && S.conn.status === 'on') traffic(t); });
  window.vantage.on('log', (l) => logView.add(l));
  window.vantage.on('update', (u) => {
    U = u;
    V.settings.update(u);
    if (S) notice();
  });
  window.vantage.on('window', windowState);
  window.vantage.on('toast', (t) => V.toast(t.text, t.kind));

  const first = await V.call('state');
  U = first.update;
  logView.fill(first.log);
  windowState(first.window);
  V.settings.init(first.about);
  render(first.state);
  V.settings.update(U);
  show('servers');
  V.servers.reveal();

  // Ctrl+V в любом месте добавляет ссылку из буфера.
  addEventListener('paste', (e) => {
    if (e.target.closest('input,textarea,dialog') || tab !== 'servers') return;
    const text = e.clipboardData.getData('text').trim();
    if (text) V.servers.addDialog(text);
  });
  addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
      show('servers');
      V.servers.focusSearch();
      e.preventDefault();
    }
  });
  document.body.classList.add('ready');
})();
