'use strict';

const V = {};

// h('div.cls', { onclick, title }, ...дети)
V.h = (spec, props, ...kids) => {
  const [tag, ...cls] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else if (k === 'value' || k === 'textContent') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
};

const ICONS = {
  search: '<circle cx="8.5" cy="8.5" r="5"/><path d="M12.5 12.5 17 17"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  gauge: '<path d="M3.5 14.5a7.5 7.5 0 1 1 13 0"/><path d="M10 11.5 13.2 7.6"/>',
  refresh: '<path d="M16 10a6 6 0 1 1-1.8-4.3"/><path d="M16.4 3v3.2h-3.2"/>',
  dots: '<circle cx="4.5" cy="10" r=".6"/><circle cx="10" cy="10" r=".6"/><circle cx="15.5" cy="10" r=".6"/>',
  down: '<path d="m6 8.2 4 4 4-4"/>',
  sort: '<path d="M4 6h12M4 10h8M4 14h4"/>',
  check: '<path d="m4.5 10.5 3.6 3.6 7.4-8"/>',
  copy: '<rect x="7" y="7" width="9" height="9" rx="1.5"/><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"/>',
  stop: '<rect x="5.5" y="5.5" width="9" height="9" rx="1"/>',
  globe: '<circle cx="10" cy="10" r="6.5"/><path d="M3.5 10h13M10 3.5c4 4 4 9 0 13M10 3.5c-4 4-4 9 0 13"/>',
};

V.icon = (name) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('i');
  s.innerHTML = ICONS[name];
  return s;
};

V.flag = (cc) => {
  if (!/^[A-Z]{2}$/.test(cc || '')) return V.h('span.flag.none', {}, V.icon('globe'));
  const img = V.h('img.flag', { src: `vendor/flags/${cc}.svg`, alt: '', draggable: false });
  img.addEventListener('error', () => img.replaceWith(V.h('span.flag.none', {}, V.icon('globe'))), { once: true });
  return img;
};

const regions = new Intl.DisplayNames(['ru'], { type: 'region' });
V.country = (cc) => {
  try {
    return cc ? regions.of(cc) : '';
  } catch {
    return '';
  }
};

V.plural = (n, one, few, many) => {
  const a = n % 10;
  const b = n % 100;
  if (a === 1 && b !== 11) return one;
  return a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
};

V.bytes = (n) => {
  const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let i = 0;
  let v = Math.max(0, n || 0);
  while (v >= 1000 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toLocaleString('ru-RU', { maximumFractionDigits: i > 1 && v < 100 ? 1 : 0 })}\u00a0${units[i]}`;
};

V.clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const p = (x) => String(x).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
};

V.day = (t) => new Date(t).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }).replace(/\s?г\.$/, '');

V.ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'только что';
  if (m < 60) return `${m} мин назад`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} ч назад` : V.day(t);
};

// ---------- сообщения ----------

V.toast = (text, kind = 'info') => {
  const box = document.getElementById('toasts');
  while (box.children.length > 2) box.firstChild.remove();
  const el = V.h(`div.toast.${kind}`, {}, text);
  box.append(el);
  const life = Math.min(9000, 2600 + text.length * 45);
  setTimeout(() => el.classList.add('gone'), life);
  setTimeout(() => el.remove(), life + 220);
};

// Вызов главного процесса: ошибка показывается сама, если её не просили вернуть.
V.call = async (name, ...args) => {
  const r = await window.vantage.call(name, ...args);
  if (r.ok) return r.value;
  V.toast(r.message, 'error');
  return undefined;
};
V.ask = (name, ...args) => window.vantage.call(name, ...args);

// ---------- меню ----------

let openMenu = null;
V.closeMenu = () => {
  if (!openMenu) return;
  const { el, anchor } = openMenu;
  openMenu = null;
  el.remove();
  if (anchor.setAttribute) anchor.setAttribute('aria-expanded', 'false');
};

// items: { label, hint, checked, danger, run } или null (разделитель)
V.menu = (anchor, items, at) => {
  const again = openMenu && openMenu.anchor === anchor && !at;
  V.closeMenu();
  if (again) return;
  const radio = items.some((i) => i && i.checked !== undefined);
  const el = V.h('div.menu', { role: 'menu' }, items.map((i) => (i
    ? V.h(`button${i.danger ? '.danger' : ''}`, {
      type: 'button',
      role: i.checked === undefined ? 'menuitem' : 'menuitemradio',
      'aria-checked': i.checked === undefined ? null : String(i.checked),
      onclick: () => {
        V.closeMenu();
        i.run();
      },
    }, radio && V.h('span.mark', {}, i.checked ? V.icon('check') : ''), V.h('span.txt', {}, V.h('span', {}, i.label), i.hint && V.h('small', {}, i.hint)))
    : V.h('hr'))));
  document.body.append(el);
  const r = at ? { left: at.x, right: at.x, top: at.y, bottom: at.y, width: 0 } : anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const hgt = el.offsetHeight;
  let x = r.left;
  if (!at && r.left + w > innerWidth - 8) x = r.right - w;
  let y = r.bottom + 6;
  if (y + hgt > innerHeight - 8) y = Math.max(8, r.top - hgt - 6);
  el.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`;
  el.style.top = `${y}px`;
  openMenu = { el, anchor };
  if (anchor.setAttribute) anchor.setAttribute('aria-expanded', 'true');
  const first = el.querySelector('[aria-checked=true]') || el.querySelector('button');
  first.focus({ preventScroll: true });
  el.addEventListener('keydown', (e) => {
    const all = [...el.querySelectorAll('button')];
    const i = all.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') all[(i + 1) % all.length].focus();
    else if (e.key === 'ArrowUp') all[(i - 1 + all.length) % all.length].focus();
    else if (e.key === 'Escape' || e.key === 'Tab') {
      V.closeMenu();
      if (anchor.focus) anchor.focus();
    } else return;
    e.preventDefault();
  });
};
addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.el.contains(e.target) && !(openMenu.anchor.contains && openMenu.anchor.contains(e.target))) V.closeMenu();
}, true);
addEventListener('blur', () => V.closeMenu());
addEventListener('resize', () => V.closeMenu());

// ---------- окна ----------

V.dialog = (title, body, actions) => new Promise((resolve) => {
  const el = V.h('dialog', { 'aria-label': title });
  const done = (v) => {
    el.close();
    el.remove();
    resolve(v);
  };
  const form = V.h('form', {
    onsubmit: (e) => {
      e.preventDefault();
      const main = actions.find((a) => a.main);
      if (main) main.run(done);
    },
  }, V.h('h2', {}, title), body, V.h('div.actions', {}, actions.map((a) => V.h(`button.btn${a.main ? '.main' : ''}${a.danger ? '.danger' : ''}`, {
    type: a.main ? 'submit' : 'button', onclick: a.main ? null : () => a.run(done),
  }, a.label))));
  el.append(form);
  el.addEventListener('cancel', (e) => {
    e.preventDefault();
    done(undefined);
  });
  el.addEventListener('pointerdown', (e) => { if (e.target === el) done(undefined); });
  document.body.append(el);
  el.showModal();
});

V.confirm = (title, text, label) => V.dialog(title, V.h('p', {}, text), [
  { label: 'Отмена', run: (d) => d(false) },
  { label, main: true, danger: true, run: (d) => d(true) },
]);
