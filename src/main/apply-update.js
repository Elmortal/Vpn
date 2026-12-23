'use strict';

// Запуск новой портативной версии из временной папки: она ставит себя на
// место старой и открывает уже обновлённую программу.

const { app, BrowserWindow, dialog } = require('electron');
const { spawn } = require('child_process');
const ofs = require('original-fs');
const os = require('os');
const path = require('path');
const { apply } = require('../core/portable-update');

module.exports = async function applyUpdate(target, pid) {
  app.setPath('userData', path.join(os.tmpdir(), 'vantage-update-profile'));
  app.on('window-all-closed', () => {});
  await app.whenReady();
  const win = new BrowserWindow({
    width: 340, height: 120, frame: false, resizable: false, show: false, backgroundColor: '#0f2a33',
    title: 'Vantage', webPreferences: { sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'updating.html'));

  const logFile = path.join(target, 'data', 'update.log');
  const log = (t) => {
    try {
      ofs.appendFileSync(logFile, `${new Date().toISOString()} ${t}\n`);
    } catch { /* журнал не обязателен */ }
  };
  const flags = ['--updated'];
  try {
    await apply({ from: path.dirname(process.execPath), target, pid, fs: ofs, log });
  } catch (e) {
    log(e.stack || e.message);
    flags[0] = '--update-failed';
  }
  const exe = path.join(target, path.basename(process.execPath));
  if (ofs.existsSync(exe)) spawn(exe, flags, { cwd: target, detached: true, stdio: 'ignore' }).unref();
  else dialog.showErrorBox('Vantage', 'Не удалось обновить программу. Скачайте портативную версию заново: папка data с вашими серверами сохранилась.');
  app.exit(0);
};
