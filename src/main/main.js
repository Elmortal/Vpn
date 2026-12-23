'use strict';

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('./args');

const args = parseArgs(process.argv);

// Окно Electron с английским стеком держит процесс и не даёт ни выйти, ни
// обновиться, поэтому ошибки уходят в файл рядом с данными программы.
function crash(e) {
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), '..', 'error.log'), `${new Date().toISOString()} ${(e && e.stack) || e}\n`);
  } catch { /* некуда писать */ }
}
process.on('uncaughtException', crash);
process.on('unhandledRejection', crash);
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev) => ev.preventDefault());
  wc.session.setPermissionRequestHandler((_w, _p, done) => done(false));
});

if (args.values['apply-update']) {
  require('./apply-update')(args.values['apply-update'], Number(args.values.wait) || 0);
} else {
  require('./app')(args);
}
