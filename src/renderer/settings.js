'use strict';

V.settings = (() => {
  const { h } = V;
  const root = document.getElementById('settings');
  let S = null;
  let about = null;
  let U = null;
  const controls = [];

  const save = async (patch) => {
    const r = await V.ask('setSettings', patch);
    if (!r.ok) V.toast(r.message, 'error');
    return r;
  };

  let n = 0;
  function row(label, hint, control, wide) {
    const id = `f${++n}`;
    const field = control.matches('input,select,textarea') ? control : control.querySelector('input,select,textarea');
    if (field) field.id = id;
    const note = hint ? h('small', { id: `${id}h` }, hint) : null;
    if (field && note) field.setAttribute('aria-describedby', `${id}h`);
    return h(`div.set${wide ? '.wide' : ''}`, {}, h('label', { for: id }, h('span', {}, label), note), control);
  }

  function toggle(key, label, hint) {
    const box = h('input', { type: 'checkbox', role: 'switch', onchange: () => save({ [key]: box.checked }).then((r) => { if (!r.ok) box.checked = S.settings[key]; }) });
    controls.push(() => { box.checked = S.settings[key]; });
    return row(label, hint, h('span.switch', {}, box, h('i')));
  }

  function select(key, label, hint, options) {
    const el = h('select', { onchange: () => save({ [key]: typeof S.settings[key] === 'number' ? Number(el.value) : el.value }) },
      options.map(([v, t]) => h('option', { value: String(v) }, t)));
    controls.push(() => { el.value = String(S.settings[key]); });
    return row(label, hint, el);
  }

  function text(key, label, hint, props = {}) {
    const number = typeof props.number === 'boolean';
    const el = h(props.rows ? 'textarea' : 'input', { type: props.rows ? undefined : 'text', placeholder: props.placeholder, rows: props.rows, spellcheck: false, inputmode: number ? 'numeric' : undefined });
    const err = h('p.err', { role: 'alert', hidden: true });
    el.addEventListener('change', async () => {
      const r = await V.ask('setSettings', { [key]: number ? Number(el.value) : el.value });
      err.hidden = r.ok;
      if (!r.ok) err.textContent = r.message;
      el.classList.toggle('bad', !r.ok);
    });
    if (!props.rows) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
    controls.push(() => {
      if (document.activeElement !== el && !el.classList.contains('bad')) el.value = S.settings[key];
    });
    const r = row(label, hint, el, !!props.rows);
    r.append(err);
    return r;
  }

  const section = (title, ...rows) => h('section', {}, h('h2', {}, title), rows);

  const updateBox = h('div.update');
  function renderUpdate() {
    if (!U || !about) return;
    const say = {
      idle: 'Обновления проверяются сами',
      checking: 'Проверяю…',
      none: 'Установлена последняя версия',
      available: `Вышла версия ${U.version}`,
      downloading: `Скачиваю ${U.version}: ${U.percent}%`,
      preparing: `Готовлю ${U.version} к установке`,
      ready: `Версия ${U.version} скачана`,
      error: U.error,
    }[U.status];
    const act = {
      available: ['Скачать', () => V.call('updateDownload')],
      ready: ['Перезапустить и обновить', () => V.call('updateInstall')],
      idle: ['Проверить', () => V.call('updateCheck')],
      none: ['Проверить', () => V.call('updateCheck')],
      error: ['Повторить', () => V.call('updateCheck')],
    }[U.status];
    updateBox.replaceChildren(
      h('div', {}, h('b', {}, `Vantage ${about.version}${about.portable ? ', портативная' : ''}`), h('p', { class: U.status === 'error' ? 'err' : '' }, say)),
      act ? h(`button.btn${U.status === 'ready' ? '.main' : ''}`, { type: 'button', onclick: act[1] }, act[0]) : '',
    );
    if (U.notes && ['available', 'downloading', 'preparing', 'ready'].includes(U.status)) updateBox.append(h('p.notes', {}, U.notes));
  }

  function build() {
    root.append(h('div.sets', {},
      section('Подключение',
        select('mode', 'Режим', 'TUN ведёт через VPN все программы, прокси только те, что учитывают настройки Windows.', [['proxy', 'Системный прокси'], ['tun', 'TUN']]),
        toggle('autoConnect', 'Подключаться при запуске'),
        toggle('fragment', 'Дробить начало TLS', 'Помогает, если провайдер блокирует сервер. Немного замедляет подключение.'),
        text('dns', 'DNS-сервер', 'Пусто: 1.1.1.1 через DNS-over-HTTPS.', { placeholder: 'https://1.1.1.1/dns-query' }),
        toggle('ipv6', 'IPv6', 'Включайте, только если сервер его поддерживает.'),
        text('port', 'Локальный порт', 'HTTP и SOCKS5 на 127.0.0.1.', { number: true }),
        toggle('allowLan', 'Доступ из локальной сети', 'Другие устройства смогут ходить через этот компьютер. Пароля нет.')),
      section('Маршруты',
        select('route', 'Что идёт через VPN', null, [['all', 'Все сайты'], ['ru', 'Все, кроме российских'], ['blocked', 'Только заблокированные в России']]),
        toggle('blockAds', 'Блокировать рекламу', 'По списку известных рекламных адресов.'),
        text('rulesProxy', 'Всегда через VPN', 'Сайт, IP или подсеть, по одному в строке. Эти списки важнее общего правила.', { rows: 3, placeholder: 'example.com' }),
        text('rulesDirect', 'Всегда напрямую', null, { rows: 3, placeholder: 'bank.example' }),
        text('rulesBlock', 'Не открывать', null, { rows: 3, placeholder: 'ads.example' })),
      section('Серверы',
        select('subHours', 'Обновлять подписки', 'Если провайдер задал свой срок, действует он.', [[0, 'Вручную'], [3, 'Каждые 3 часа'], [6, 'Каждые 6 часов'], [12, 'Каждые 12 часов'], [24, 'Раз в сутки']]),
        select('pingMethod', 'Как проверять серверы', 'Запрос через сервер показывает, что он действительно работает.', [['proxy', 'Запрос через сервер'], ['tcp', 'Только соединение']]),
        toggle('sendHwid', 'Сообщать код устройства', 'Провайдеры с лимитом устройств без него не отдают подписку. Передаются обезличенный код и версия Windows.'),
        text('userAgent', 'User-Agent для подписок', 'Пусто: Vantage. Некоторые провайдеры отдают разный список разным программам.', { placeholder: `Vantage/${about.version}` })),
      section('Программа',
        select('theme', 'Оформление', null, [['system', 'Как в Windows'], ['light', 'Светлое'], ['dark', 'Тёмное']]),
        toggle('autostart', 'Запускать вместе с Windows'),
        toggle('startHidden', 'Запускать свёрнутой', 'При запуске вместе с Windows окно не появится, только значок возле часов.'),
        toggle('closeToTray', 'Сворачивать при закрытии', 'Крестик прячет окно, подключение остаётся.'),
        toggle('happLinks', 'Открывать ссылки happ://', 'Кнопки «Добавить в Happ» на сайтах провайдеров будут открывать Vantage.')),
      section('Обновления',
        updateBox,
        toggle('autoUpdate', 'Скачивать обновления сами', 'Установка только по вашей кнопке.')),
      h('p.links', {},
        h('button.link', { type: 'button', onclick: () => V.call('openData') }, 'Папка с данными'),
        h('button.link', { type: 'button', onclick: () => V.call('openUrl', `https://github.com/${about.repo}`) }, 'Страница на GitHub'))));
  }

  return {
    init(a) {
      about = a;
      build();
    },
    render(state) {
      S = state;
      for (const c of controls) c();
    },
    update(u) {
      U = u;
      renderUpdate();
    },
  };
})();
