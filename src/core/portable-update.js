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

async function list(dir, fs, rel = '') {
  const out = [];
  for (const e of await fs.promises.readdir(path.join(dir, rel), { withFileTypes: true })) {
    const name = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...await list(dir, fs, name));
    else out.push(name);
  }
  return out;
}

async function apply({ from, target, pid, fs, log = () => {} }) {
  for (let i = 0; i < 240 && pid && alive(pid); i++) await delay(250);
  if (pid && alive(pid)) throw new Error('Прежняя версия не закрылась');

  const backup = path.join(target, 'data', 'update', 'backup');
  await fs.promises.rm(backup, { recursive: true, force: true, maxRetries: 5 });
  await fs.promises.mkdir(backup, { recursive: true });

  // Заменяются только файлы, которые есть в новой версии. Рядом может лежать
  // что угодно: архив иногда распаковывают прямо в «Загрузки».
  const files = (await list(from, fs)).filter((f) => !KEEP.has(f.split(path.sep)[0]));
  const moved = [];
  const placed = [];
  const made = [];
  try {
    for (const f of files) {
      await fs.promises.mkdir(path.dirname(path.join(backup, f)), { recursive: true });
      try {
        await retry(() => fs.promises.rename(path.join(target, f), path.join(backup, f)));
        moved.push(f);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e; // в прежней версии такого файла не было
      }
    }
    for (const f of files) {
      const dir = await fs.promises.mkdir(path.dirname(path.join(target, f)), { recursive: true });
      if (dir) made.push(dir);
      placed.push(f);
      await retry(() => fs.promises.copyFile(path.join(from, f), path.join(target, f)));
    }
    log('Файлы обновлены');
  } catch (e) {
    log(`Ошибка обновления: ${e.message}. Возвращаю прежнюю версию`);
    for (const f of placed) await fs.promises.rm(path.join(target, f), { force: true, maxRetries: 5 });
    for (const dir of made) await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5 });
    for (const f of moved) await retry(() => fs.promises.rename(path.join(backup, f), path.join(target, f)));
    throw e;
  }
}

module.exports = { stage, apply };
