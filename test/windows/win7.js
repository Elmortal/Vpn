'use strict';

// Windows 7 на раннерах нет, поэтому проверяем сами файлы: версия подсистемы
// не выше 6.1 и среди обязательных импортов нет функций из Windows 8 и новее.
//   node test/windows/win7.js <папка с распакованной программой>

const fs = require('fs');
const path = require('path');

const NEW_DLL = /^(api-ms-win-(?!crt-)|ext-ms-|bcryptprimitives|dxgi1_|d3d12|dcomp|coremessaging|combase|shcore|wldp|dsreg|kernelbase)/i;
const NEW_FN = /^(GetSystemTimePreciseAsFileTime|WaitOnAddress|WakeByAddress(Single|All)|CreateFile2|CopyFile2|PrefetchVirtualMemory|GetProcessMitigationPolicy|SetProcessMitigationPolicy|GetCurrentThreadStackLimits|GetPackageFamilyName|GetCurrentPackage\w+|SetThreadDescription|GetThreadDescription|GetDpiFor\w+|SetProcessDpiAwarenessContext|SetThreadDpiAwarenessContext|AdjustWindowRectExForDpi|GetSystemMetricsForDpi|SystemParametersInfoForDpi|EnableNonClientDpiScaling|GetPointer\w+|EnableMouseInPointer|IsWow64Process2|DiscardVirtualMemory|OfferVirtualMemory|ReclaimVirtualMemory|VirtualAlloc2|MapViewOfFile3|CreatePseudoConsole|ProcessPrng|GetFirmwareType|RoInitialize|RoGetActivationFactory|SetFileInformationByHandleEx|GetHostNameW|InitializeContext2|SetProcessInformation|GetProcessInformation|SetThreadInformation|CreateAppContainerProfile|DeriveAppContainerSidFromAppContainerName)$/;

function readPe(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = b.readUInt32LE(0x3c);
  if (b.readUInt32LE(pe) !== 0x4550) return null;
  const sections = b.readUInt16LE(pe + 6);
  const opt = pe + 24;
  const x64 = b.readUInt16LE(opt) === 0x20b;
  const table = opt + b.readUInt16LE(pe + 20);
  const toOffset = (rva) => {
    for (let i = 0; i < sections; i++) {
      const s = table + i * 40;
      const va = b.readUInt32LE(s + 12);
      if (rva >= va && rva < va + Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16))) return rva - va + b.readUInt32LE(s + 20);
    }
    return -1;
  };
  const str = (o) => b.toString('latin1', o, b.indexOf(0, o));
  const imports = [];
  const dir = b.readUInt32LE(opt + (x64 ? 112 : 96) + 8);
  for (let d = dir ? toOffset(dir) : -1; d >= 0 && b.readUInt32LE(d + 12); d += 20) {
    const dll = str(toOffset(b.readUInt32LE(d + 12)));
    const step = x64 ? 8 : 4;
    for (let t = toOffset(b.readUInt32LE(d) || b.readUInt32LE(d + 16)); ; t += step) {
      const lo = b.readUInt32LE(t);
      const hi = x64 ? b.readUInt32LE(t + 4) : lo;
      if (!lo && !hi) break;
      imports.push([dll, hi & 0x80000000 ? `#${lo & 0xffff}` : str(toOffset(lo) + 2)]);
    }
  }
  return { x64, os: [b.readUInt16LE(opt + 40), b.readUInt16LE(opt + 42)], sub: [b.readUInt16LE(opt + 48), b.readUInt16LE(opt + 50)], imports };
}

const files = fs.readdirSync(process.argv[2], { recursive: true }).filter((f) => /\.(exe|dll)$/i.test(f)).sort();
const own = new Set(files.map((f) => path.basename(f).toLowerCase()));
let bad = 0;
for (const f of files) {
  const pe = readPe(path.join(process.argv[2], f));
  const no = [];
  if (!pe) no.push('не PE');
  else {
    if (pe.sub[0] > 6 || (pe.sub[0] === 6 && pe.sub[1] > 1)) no.push(`подсистема ${pe.sub.join('.')}`);
    for (const [dll, fn] of pe.imports) {
      if (own.has(dll.toLowerCase())) continue;
      if (NEW_DLL.test(dll) || NEW_FN.test(fn)) no.push(`${dll}!${fn}`);
    }
  }
  if (no.length) bad++;
  console.log(`${no.length ? 'НЕТ' : 'да '}  ${f}  ${pe ? `${pe.x64 ? 'x64' : 'x86'}, подсистема ${pe.sub.join('.')}, импортов ${pe.imports.length}` : ''}${no.length ? `: ${no.slice(0, 12).join(', ')}` : ''}`);
}
console.log(bad ? `Не подходят для Windows 7: ${bad}` : `Все ${files.length} файлов подходят для Windows 7`);
process.exit(bad || !files.length ? 1 : 0);
