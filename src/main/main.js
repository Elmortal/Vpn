'use strict';

const { app } = require('electron');
const { parseArgs } = require('./args');

const args = parseArgs(process.argv);

if (args.values['apply-update']) {
  require('./apply-update')(args.values['apply-update'], Number(args.values.wait) || 0);
} else {
  require('./app')(args);
}

// Необработанная ошибка не должна показывать окно с английским стеком.
process.on('unhandledRejection', (e) => {
  console.error(e);
});
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (ev) => ev.preventDefault());
  wc.session.setPermissionRequestHandler((_w, _p, done) => done(false));
});
