'use strict';

const {
  app, BrowserWindow, Tray, Menu, clipboard, dialog, ipcMain, nativeImage, nativeTheme, powerMonitor, screen, shell,
} = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const ofs = require('original-fs');
const os = require('os');
const path = require('path');

const { Helper, NullHelper } = require('../core/helper');
const { Service } = require('../core/service');
const { JsonFile } = require('../core/store');
const { Updater } = require('../core/updater');
const { stage } = require('../core/portable-update');
const { delay } = require('../core/core-process');
const { unwrapDeepLink } = require('../core/subscription');
const { parseArgs, quote } = require('./args');
const pkg = require('../../package.json');

const FEED = process.env.VANTAGE_FEED || `https://github.com/${pkg.vantage.repo}/releases/latest/download/latest.json`;
const APP_ID = 'app.vantage.client';
const win32 = process.platform === 'win32';
const exeDir = path.dirname(process.execPath);
const root = path.join(__dirname, '..', '..');
const asset = (...p) => path.join(root, 'assets', ...p);

// Ждёт настоящего запуска: антивирус может его запретить, и тогда закрываться
// нельзя, иначе человек останется без программы.
function launchDetached(file, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore' });
    child.once('error', (e) => reject(new Error(`Windows не дала запустить обновление (${e.code || e.message}). Проверьте антивирус`)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

function writable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.w${process.pid}`);
    fs.writeFileSync(probe, '');
    fs.rmSync(probe);
    return true;
  } catch {
    return false;
  }
}

module.exports = async function start(args) {
  const portable = app.isPackaged && fs.existsSync(path.join(exeDir, 'portable.txt'));
  const home = path.join(app.getPath('appData'), 'Vantage');
  let dataDir = args.values['vantage-data'] || (portable ? path.join(exeDir, 'data') : home);
  const readOnly = !writable(dataDir);
  if (readOnly) dataDir = home;
  // Кэш Chromium хранится рядом, чтобы портативная версия не оставляла следов.
  app.setPath('userData', path.join(dataDir, 'browser'));
  app.setAppUserModelId(APP_ID);

  // После перезапуска с правами администратора прежний экземпляр ещё
  // закрывается, поэтому ждём его.
  let locked = app.requestSingleInstanceLock();
  for (let i = 0; !locked && (args.flags.has('elevated') || args.flags.has('updated')) && i < 40; i++) {
    await delay(250);
    locked = app.requestSingleInstanceLock();
  }
  // «--quit» нужен установщику: работающая программа закроется сама и вернёт
  // настройки сети, а если она не запущена, делать нечего.
  if (!locked || args.flags.has('quit')) {
    app.exit(0);
    return;
  }

  const coreDir = app.isPackaged ? path.join(process.resourcesPath, 'core') : path.join(root, 'resources', 'core', process.arch);
  const helperExe = path.join(coreDir, 'vantage-helper.exe');
  const helper = win32 && fs.existsSync(helperExe) ? new Helper(helperExe) : new NullHelper();
  let helperError = '';
  try {
    await helper.start();
  } catch (e) {
    helperError = e.message;
  }

  const svc = new Service({
    dataDir, version: pkg.version, helper, coreExe: path.join(coreDir, win32 ? 'xray.exe' : 'xray'),
  });
  const windowFile = new JsonFile(path.join(dataDir, 'window.json'));
  const resumeFile = new JsonFile(path.join(dataDir, 'resume.json'));
  // Портативная версия распаковывается заранее, чтобы кнопка «Обновить»
  // срабатывала сразу.
  let staged = '';
  const updater = new Updater({
    feed: FEED,
    version: pkg.version,
    kind: portable ? 'portable' : 'setup',
    arch: process.arch === 'ia32' ? 'ia32' : 'x64',
    dir: path.join(dataDir, 'update'),
    proxy: () => (svc.conn.status === 'on' ? { host: '127.0.0.1', port: svc.livePort } : null),
    prepare: portable ? async (file) => { staged = await stage(file, path.join(dataDir, 'update'), ofs); } : null,
  });

  let win = null;
  let tray = null;
  let quitting = false;
  let toldAboutTray = false;

  const send = (event, data) => {
    if (win && !win.isDestroyed()) win.webContents.send(event, data);
  };
  const toast = (text, kind = 'info') => send('toast', { text, kind });

  svc.on('state', (s) => {
    send('state', s);
    refreshTray(s);
  });
  svc.on('traffic', (t) => {
    if (win && win.isVisible()) send('traffic', t);
  });
  svc.on('log', (l) => send('log', l));
  updater.on('state', (s) => send('update', s));
  if (helperError) svc.note(`Помощник не запустился: ${helperError}. Системный прокси включить не получится`);
  if (readOnly) svc.note('В папку программы нельзя записывать, данные хранятся в профиле пользователя');

  // ---------- окно ----------

  function bounds() {
    const b = windowFile.read(null);
    const size = { width: 980, height: 660 };
    if (!b || !(b.width > 0)) return size;
    const seen = screen.getAllDisplays().some(({ workArea: a }) => b.x + b.width > a.x + 80 && b.x < a.x + a.width - 80 && b.y >= a.y - 10 && b.y < a.y + a.height - 60);
    return seen ? b : { width: b.width, height: b.height };
  }

  function createWindow(visible) {
    win = new BrowserWindow({
      ...bounds(),
      minWidth: 800,
      minHeight: 540,
      frame: false,
      show: false,
      title: 'Vantage',
      icon: asset('icon.ico'),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#10191e' : '#f1f5f5',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false,
      },
    });
    const saved = windowFile.read(null);
    win.once('ready-to-show', () => {
      if (!visible) return;
      if (saved && saved.maximized) win.maximize();
      win.show();
    });
    win.loadFile(path.join(root, 'src', 'renderer', 'index.html'));
    win.webContents.on('before-input-event', (ev, i) => {
      if (app.isPackaged && (i.key === 'F5' || ((i.control || i.meta) && /^[rк]$/i.test(i.key)))) ev.preventDefault();
    });
    const tell = () => send('window', { maximized: win.isMaximized() });
    win.on('maximize', tell);
    win.on('unmaximize', tell);
    win.on('close', (ev) => {
      if (!win.isMinimized()) windowFile.write({ ...win.getNormalBounds(), maximized: win.isMaximized() });
      if (quitting) return;
      ev.preventDefault();
      if (!svc.settings.closeToTray) {
        quit();
        return;
      }
      win.hide();
      if (!toldAboutTray && svc.isActive() && tray && win32) {
        toldAboutTray = true;
        tray.displayBalloon({ title: 'Vantage работает', content: 'Подключение не прервано. Значок остался возле часов.', iconType: 'info' });
      }
    });
    // Windows завершает работу: ждать ответа некогда, поэтому только команда.
    win.on('session-end', () => {
      helper.clearProxy().catch(() => {});
    });
  }

  function showWindow() {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  // ---------- значок возле часов ----------

  const icons = {};
  function trayIcon(state) {
    icons[state] = icons[state] || nativeImage.createFromPath(asset(`tray-${state}.ico`));
    return icons[state];
  }

  let trayKey = '';
  function refreshTray(s = svc.snapshot()) {
    if (!tray || quitting) return;
    const cur = svc.current();
    const key = [s.conn.status, s.selected, cur && cur.name, s.groups.length, svc.all().length].join('|');
    if (key === trayKey) return;
    trayKey = key;
    const on = s.conn.status === 'on';
    tray.setImage(trayIcon(on ? 'on' : 'off'));
    tray.setToolTip(on ? `Vantage: ${cur ? cur.name : 'подключено'}`.slice(0, 120) : 'Vantage: отключено');
    const servers = svc.all().slice(0, 25).map((p) => ({
      label: p.name.replace(/&/g, '&&').slice(0, 60), type: 'radio', checked: !!cur && p.id === cur.id, click: () => svc.select(p.id).catch(report),
    }));
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Открыть Vantage', click: showWindow },
      { type: 'separator' },
      { label: svc.isActive() ? 'Отключить' : 'Подключить', enabled: !!cur, click: () => toggle().catch(report) },
      ...(servers.length > 1 ? [{ label: 'Сервер', submenu: servers }] : []),
      { type: 'separator' },
      { label: 'Выйти', click: () => quit() },
    ]));
  }

  function report(e) {
    showWindow();
    if (e.code === 'NEED_ADMIN') askElevate();
    else toast(e.message, 'error');
  }

  // ---------- права администратора ----------

  async function elevate(connect = true) {
    await svc.disconnect();
    app.releaseSingleInstanceLock();
    const line = ['--elevated', `--vantage-data=${dataDir}`, ...(connect ? ['--connect'] : [])];
    const own = app.isPackaged ? line : [root, ...line];
    try {
      await helper.runElevated(process.execPath, own.map(quote).join(' '), exeDir);
    } catch (e) {
      app.requestSingleInstanceLock();
      if (e.code === 1223) return { cancelled: true };
      throw new Error(`Не удалось получить права администратора: ${e.message}`);
    }
    quit(true);
    return { cancelled: false };
  }

  async function askElevate() {
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Vantage',
      message: 'Режиму TUN нужны права администратора',
      detail: 'Vantage перезапустится и покажет запрос Windows. Режим «Системный прокси» работает без прав администратора.',
      buttons: ['Перезапустить', 'Отмена'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (r.response !== 0) return;
    await elevate().catch((e) => toast(e.message, 'error'));
  }

  async function toggle() {
    try {
      await svc.toggle();
    } catch (e) {
      if (e.code !== 'NEED_ADMIN') throw e;
      await askElevate();
    }
  }

  // ---------- настройки, которые живут в Windows ----------

  function syncSystem(before, after) {
    if (!win32 || !app.isPackaged) return;
    if (!before || before.autostart !== after.autostart) {
      if (after.autostart || before) {
        app.setLoginItemSettings({ openAtLogin: after.autostart, name: 'Vantage', path: process.execPath, args: ['--autostart'] });
      }
    }
    if (!before && !portable) app.setAsDefaultProtocolClient('vantage');
    if (before && before.happLinks !== after.happLinks) {
      if (after.happLinks) app.setAsDefaultProtocolClient('happ');
      else app.removeAsDefaultProtocolClient('happ');
    }
  }

  // ---------- обновление ----------

  async function installUpdate() {
    if (updater.state.status !== 'ready') return;
    const active = svc.isActive();
    if (active) resumeFile.write({ connect: true });
    const { file } = updater;
    const flags = ['/S', '--updated', '--force-run'];
    try {
      await svc.disconnect();
      if (portable) {
        await launchDetached(path.join(staged, path.basename(process.execPath)), [`--apply-update=${exeDir}`, `--wait=${process.pid}`], staged);
      } else if (writable(exeDir)) {
        await launchDetached(file, flags);
      } else {
        // Программа стоит в Program Files: нужен запрос прав.
        await helper.runElevated(file, flags.join(' '), path.dirname(file));
      }
    } catch (e) {
      // Остаёмся на прежней версии и возвращаем подключение.
      resumeFile.remove();
      if (active) svc.connect().catch(() => {});
      if (e.code === 1223) return; // отказ в запросе прав
      throw e;
    }
    quit(true);
  }

  async function autoUpdate() {
    if (!svc.settings.autoUpdate || !app.isPackaged) return;
    const s = await updater.check();
    if (s.status === 'available') await updater.download();
    else if (s.status === 'none') updater.cleanup();
  }

  // ---------- вызовы из окна ----------

  const api = {
    state: () => ({
      state: svc.snapshot(),
      traffic: svc.traffic,
      update: updater.state,
      log: svc.log.slice(-600),
      window: { maximized: !!win && win.isMaximized() },
      about: { version: pkg.version, repo: pkg.vantage.repo, portable, dataDir, arch: process.arch, windows: win32 },
    }),
    add: (text) => svc.add(text),
    addClipboard: () => svc.add(clipboard.readText()),
    readClipboard: () => clipboard.readText().slice(0, 200000),
    copy: (text) => clipboard.writeText(String(text).slice(0, 2000000)),
    copyLink: (id) => {
      const link = svc.linkOf(id);
      if (link) clipboard.writeText(link);
      return !!link;
    },
    select: (id) => svc.select(id),
    toggle: () => toggle(),
    connect: () => svc.connect(),
    recheck: () => svc.recheck(),
    ping: (ids) => svc.ping(ids),
    updateGroup: (id) => svc.updateGroup(id),
    updateAll: () => svc.updateAll(),
    renameGroup: (id, title) => svc.renameGroup(id, title),
    removeGroup: (id) => svc.removeGroup(id),
    removeServer: (id) => svc.removeServer(id),
    setSettings: async (patch) => {
      const before = { ...svc.settings };
      const r = await svc.setSettings(patch);
      nativeTheme.themeSource = svc.settings.theme;
      syncSystem(before, svc.settings);
      return r;
    },
    elevate: () => elevate(svc.settings.mode === 'tun'),
    updateCheck: () => updater.check(),
    updateDownload: () => updater.download(),
    updateInstall: () => installUpdate(),
    openData: () => shell.openPath(dataDir),
    openUrl: (url) => {
      if (/^(https?|tg|mailto):/i.test(url)) shell.openExternal(url);
    },
    minimize: () => win.minimize(),
    maximize: () => (win.isMaximized() ? win.unmaximize() : win.maximize()),
    close: () => win.close(),
  };

  ipcMain.handle('call', async (ev, name, params) => {
    if (!win || ev.sender !== win.webContents || !Object.prototype.hasOwnProperty.call(api, name)) return { ok: false, message: 'Недоступно' };
    try {
      return { ok: true, value: await api[name](...(params || [])) };
    } catch (e) {
      if (!e.user && e.name !== 'LinkError') svc.note(`${name}: ${e.stack || e.message}`);
      return { ok: false, message: e.message, code: e.code };
    }
  });

  // ---------- жизненный цикл ----------

  async function openLink(text) {
    showWindow();
    let shown = text;
    try {
      shown = unwrapDeepLink(text);
    } catch { /* причину назовёт add() */ }
    // Ссылку мог открыть любой сайт, поэтому добавляем только с согласия.
    const r = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'Vantage',
      message: 'Добавить подписку или сервер?',
      detail: shown.length > 300 ? `${shown.slice(0, 300)}…` : shown,
      buttons: ['Добавить', 'Отмена'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (r.response !== 0) return;
    try {
      const a = await svc.add(text);
      toast(a.title ? `Добавлено: ${a.title}` : 'Сервер добавлен');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function quit(now = false) {
    if (quitting) return;
    quitting = true;
    if (!now) await Promise.race([svc.shutdown(), delay(9000)]);
    helper.stop();
    // Служба ещё может прислать последние события.
    svc.removeAllListeners();
    updater.removeAllListeners();
    if (tray) tray.destroy();
    tray = null;
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(0);
  }

  app.on('second-instance', (_e, argv) => {
    if (quitting) return;
    const a = parseArgs(argv);
    if (a.flags.has('quit')) {
      quit();
      return;
    }
    if (a.links.length) openLink(a.links[0]);
    else showWindow();
  });
  app.on('window-all-closed', () => {});
  app.on('before-quit', (ev) => {
    if (quitting) return;
    ev.preventDefault();
    quit();
  });

  await app.whenReady();
  nativeTheme.themeSource = svc.settings.theme;
  Menu.setApplicationMenu(null);
  const hidden = args.flags.has('hidden') || (args.flags.has('autostart') && svc.settings.startHidden);
  createWindow(!hidden);
  tray = new Tray(trayIcon('off'));
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  refreshTray();
  await svc.init();
  syncSystem(null, svc.settings);

  powerMonitor.on('resume', () => svc.onResume());

  if (args.flags.has('update-failed')) {
    win.webContents.once('did-finish-load', () => toast('Обновить программу не удалось, осталась прежняя версия. Подробности в data\\update.log', 'error'));
  }
  if (args.flags.has('updated')) win.webContents.once('did-finish-load', () => toast(`Vantage обновлён до ${pkg.version}`));

  const resume = resumeFile.read(null);
  resumeFile.remove();
  if (args.flags.has('connect') || svc.settings.autoConnect || (resume && resume.connect)) {
    if (svc.current()) {
      svc.connect().catch((e) => {
        if (e.code !== 'NEED_ADMIN') return;
        elevate().then((r) => { if (r.cancelled) showWindow(); }, () => {});
      });
    }
  }
  if (args.links.length) openLink(args.links[0]);

  // Временные файлы прошлого обновления ещё может держать закрывающийся процесс.
  setTimeout(() => {
    if (args.flags.has('updated') && !['downloading', 'preparing', 'ready'].includes(updater.state.status)) {
      try {
        updater.cleanup();
      } catch { /* уберём в следующий раз */ }
    }
    fs.rm(path.join(os.tmpdir(), 'vantage-update-profile'), { recursive: true, force: true }, () => {});
  }, 8000);
  setTimeout(() => autoUpdate().catch(() => {}), 15000);
  setInterval(() => autoUpdate().catch(() => {}), 6 * 3600e3);
};
