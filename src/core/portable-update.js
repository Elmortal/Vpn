'use strict';

// Замена файлов портативной версии. Работающий exe перезаписать нельзя,
// поэтому новая версия распаковывается рядом, запускается оттуда с ключом
// --apply-update, ждёт закрытия старой и ставит файлы на место. Если что-то
// пошло не так, прежние файлы возвращаются.

const path = require('path');
const { unzip } = require('./unzip');
const { delay } = require('./core-process');

// Всё это принадлежит пользователю и не трогается.
const KEEP = new Set(['data', 'portable.txt']);

async function stage(zip, dir, fs) {
  const target = path.join(dir, 'app');
  await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 5 });
  await unzip(zip, target, fs);
  // Архив содержит одну папку верхнего уровня.
  const top = await fs.promises.readdir(target, { withFileTypes: true });
  return top.length === 1 && top[0].isDirectory() ? path.join(target, top[0].name) : target;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

async function retry(fn, times = 40) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      // Антивирус или проводник могут на секунду придержать файл.
      if (i >= times || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(e.code)) throw e;
      await delay(250);
    }
  }
}

async function copyTree(from, to, fs) {
  const st = await fs.promises.stat(from);
  if (st.isDirectory()) {
    await fs.promises.mkdir(to, { recursive: true });
    for (const name of await fs.promises.readdir(from)) await copyTree(path.join(from, name), path.join(to, name), fs);
  } else {
    await retry(() => fs.promises.copyFile(from, to));
  }
}

async function apply({ from, target, pid, fs, log = () => {} }) {
  for (let i = 0; i < 240 && pid && alive(pid); i++) await delay(250);
  if (pid && alive(pid)) throw new Error('Прежняя версия не закрылась');

  const backup = path.join(target, 'data', 'update', 'backup');
  await fs.promises.rm(backup, { recursive: true, force: true, maxRetries: 5 });
  await fs.promises.mkdir(backup, { recursive: true });

  const old = (await fs.promises.readdir(target)).filter((n) => !KEEP.has(n));
  const moved = [];
  const placed = [];
  try {
    for (const name of old) {
      await retry(() => fs.promises.rename(path.join(target, name), path.join(backup, name)));
      moved.push(name);
    }
    for (const name of await fs.promises.readdir(from)) {
      if (KEEP.has(name)) continue;
      placed.push(name);
      await copyTree(path.join(from, name), path.join(target, name), fs);
    }
    log('Файлы обновлены');
  } catch (e) {
    log(`Ошибка обновления: ${e.message}. Возвращаю прежнюю версию`);
    for (const name of placed) await fs.promises.rm(path.join(target, name), { recursive: true, force: true, maxRetries: 5 });
    for (const name of moved) await retry(() => fs.promises.rename(path.join(backup, name), path.join(target, name)));
    throw e;
  }
}

module.exports = { stage, apply };
