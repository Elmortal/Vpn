'use strict';

// Распаковка zip без сторонних зависимостей. fs передаётся снаружи: внутри
// Electron обычный fs принимает файлы .asar за папки, нужен original-fs.

const path = require('path');
const zlib = require('zlib');
const { pipeline } = require('stream/promises');

// Крупные куски: на Windows каждая запись на диск проходит через антивирус.
const CHUNK = 1 << 20;

const EOCD = 0x06054b50;
const CDIR = 0x02014b50;
const LOCAL = 0x04034b50;

async function readAt(fh, pos, len) {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fh.read(b, 0, len, pos);
  if (bytesRead !== len) throw new Error('Архив обрывается');
  return b;
}

async function unzip(file, target, fs) {
  const fh = await fs.promises.open(file, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65557);
    const tail = await readAt(fh, size - tailLen, tailLen);
    let e = tail.length - 22;
    while (e >= 0 && tail.readUInt32LE(e) !== EOCD) e--;
    if (e < 0) throw new Error('Это не zip-архив');
    const count = tail.readUInt16LE(e + 10);
    const cd = await readAt(fh, tail.readUInt32LE(e + 16), tail.readUInt32LE(e + 12));

    const root = path.resolve(target);
    let p = 0;
    const files = [];
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(p) !== CDIR) throw new Error('Оглавление архива повреждено');
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const csize = cd.readUInt32LE(p + 20);
      const usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const offset = cd.readUInt32LE(p + 42);
      const name = cd.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/');
      p += 46 + nameLen + extraLen + commentLen;

      const dest = path.resolve(root, name);
      if (dest !== root && !dest.startsWith(root + path.sep)) throw new Error('В архиве недопустимый путь');
      if (name.endsWith('/')) {
        await fs.promises.mkdir(dest, { recursive: true });
        continue;
      }
      await fs.promises.mkdir(path.dirname(dest), { recursive: true });
      const local = await readAt(fh, offset, 30);
      if (local.readUInt32LE(0) !== LOCAL) throw new Error('Запись архива повреждена');
      const start = offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      if (method !== 0 && method !== 8) throw new Error('Неизвестный способ сжатия');
      if (csize) {
        const src = fs.createReadStream(file, { start, end: start + csize - 1, highWaterMark: CHUNK });
        const steps = method === 8 ? [src, zlib.createInflateRaw({ chunkSize: CHUNK })] : [src];
        await pipeline(...steps, fs.createWriteStream(dest, { highWaterMark: CHUNK }));
      } else {
        await fs.promises.writeFile(dest, Buffer.alloc(0));
      }
      const st = await fs.promises.stat(dest);
      if (st.size !== usize) throw new Error(`Файл ${name} распакован не полностью`);
      files.push({ name, crc });
    }
    return files.map((f) => f.name);
  } finally {
    await fh.close();
  }
}

module.exports = { unzip };
