'use strict';

// Вода в левой панели. Высота волны следует за настоящей скоростью
// соединения, уровень и цвет показывают состояние, кнопка держится на волне.
V.sea = (() => {
  const pane = document.getElementById('sea');
  const canvas = document.getElementById('water');
  const deep = document.getElementById('deep');
  const power = document.getElementById('power');
  const g = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const dark = matchMedia('(prefers-color-scheme: dark)');

  const LOOK = {
    off: { lift: 66, amp: 2.5, speed: 0.5 },
    connecting: { lift: 92, amp: 9, speed: 2.6 },
    stopping: { lift: 72, amp: 5, speed: 1.4 },
    on: { lift: 128, amp: 5, speed: 1.1 },
    bad: { lift: 92, amp: 3, speed: 0.6 },
  };
  const COLORS = {
    light: { off: [[201, 217, 220], [178, 200, 204]], on: [[14, 124, 120], [8, 86, 90]], bad: [[226, 211, 178], [208, 188, 148]] },
    dark: { off: [[32, 50, 59], [24, 39, 47]], on: [[14, 112, 108], [7, 68, 74]], bad: [[74, 62, 40], [56, 47, 32]] },
  };

  let state = 'off';
  let boost = 0;
  let w = 0;
  let h = 0;
  let base = 0;
  let phase = 0;
  let last = 0;
  let timer = 0;
  const cur = { lift: LOOK.off.lift, amp: LOOK.off.amp, speed: LOOK.off.speed, top: null, low: null };

  const palette = () => {
    const p = COLORS[dark.matches ? 'dark' : 'light'];
    if (state === 'on' || state === 'connecting') return p.on;
    return state === 'bad' ? p.bad : p.off;
  };
  const wave = (x, k, shift) => Math.sin(x * 0.0165 * k + phase + shift) * 0.68 + Math.sin(x * 0.031 * k - phase * 1.35 + shift * 2) * 0.32;
  const css = (c, a = 1) => `rgba(${c.map(Math.round).join(',')},${a})`;
  const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

  function resize() {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    w = pane.clientWidth;
    h = pane.clientHeight;
    base = deep.offsetTop;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
    wake();
  }

  function layer(level, amp, k, shift, fill) {
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w + 6; x += 6) g.lineTo(x, level + wave(x, k, shift) * amp);
    g.lineTo(w, h);
    g.closePath();
    g.fillStyle = fill;
    g.fill();
  }

  function draw() {
    if (!cur.top) [cur.top, cur.low] = palette();
    const level = base - cur.lift;
    g.clearRect(0, 0, w, h);
    layer(level - 9, cur.amp * 1.25, 0.8, 1.7, css(cur.top, 0.28));
    layer(level - 3, cur.amp * 1.1, 1.15, 3.9, css(cur.top, 0.45));
    const fill = g.createLinearGradient(0, level, 0, h);
    fill.addColorStop(0, css(cur.top));
    fill.addColorStop(1, css(cur.low));
    layer(level + 4, cur.amp, 1, 0, fill);

    const mid = w / 2;
    const y = level + 4 + wave(mid, 1, 0) * cur.amp;
    const slope = (wave(mid + 40, 1, 0) - wave(mid - 40, 1, 0)) * cur.amp;
    power.style.transform = `translate(-50%, -50%) translateY(${y.toFixed(2)}px) rotate(${(slope * 0.35).toFixed(2)}deg)`;
  }

  function step(now) {
    timer = 0;
    const dt = Math.min(0.06, (now - last) / 1000 || 0.016);
    last = now;
    const want = LOOK[state];
    const amp = want.amp + (state === 'on' ? boost * 13 : 0);
    const t = 1 - Math.exp(-dt * 3.2);
    const [top, low] = palette();
    cur.lift += (want.lift - cur.lift) * t;
    cur.amp += (amp - cur.amp) * t;
    cur.speed += (want.speed + (state === 'on' ? boost * 1.6 : 0) - cur.speed) * t;
    cur.top = mix(cur.top, top, t);
    cur.low = mix(cur.low, low, t);
    phase += cur.speed * dt;
    draw();
    const moving = Math.abs(want.lift - cur.lift) > 0.3 || Math.abs(top[0] - cur.top[0]) > 0.6 || Math.abs(top[1] - cur.top[1]) > 0.6;
    // В покое анимация не нужна: старые компьютеры скажут спасибо.
    if (moving || (state !== 'off' && state !== 'bad')) wake();
  }

  let skip = false;
  function wake() {
    if (timer || document.hidden) return;
    if (calm.matches) {
      const want = LOOK[state];
      Object.assign(cur, { lift: want.lift, amp: want.amp });
      [cur.top, cur.low] = palette();
      draw();
      return;
    }
    // 30 кадров в секунду достаточно для волны и вдвое дешевле.
    timer = requestAnimationFrame(function tick(now) {
      skip = !skip;
      if (skip) timer = requestAnimationFrame(tick);
      else step(now);
    });
  }

  new ResizeObserver(resize).observe(pane);
  new ResizeObserver(resize).observe(deep);
  document.addEventListener('visibilitychange', wake);
  dark.addEventListener('change', wake);
  document.fonts.ready.then(resize);

  return {
    set(next) {
      if (next === state) return;
      state = next;
      if (state !== 'on') boost = 0;
      wake();
    },
    // 10 КБ/с едва заметны, 10 МБ/с дают полную волну.
    speed(bytes) {
      boost = Math.max(0, Math.min(1, Math.log10(Math.max(1, bytes) / 1e4) / 3));
      wake();
    },
  };
})();
