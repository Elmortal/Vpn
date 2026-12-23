'use strict';

const { isLink } = require('../core/links');

const SCHEMES = /^(vantage|happ):\/\//i;

function parseArgs(argv) {
  const out = { flags: new Set(), values: {}, links: [] };
  for (const a of argv.slice(1)) {
    const m = a.match(/^--([a-z-]+)(?:=(.*))?$/s);
    if (m) {
      if (m[2] === undefined) out.flags.add(m[1]);
      else out.values[m[1]] = m[2];
    } else if (SCHEMES.test(a) || isLink(a)) {
      out.links.push(a);
    }
  }
  return out;
}

// Кавычки по правилам CommandLineToArgvW.
function quote(a) {
  if (a && !/[\s"]/.test(a)) return a;
  return `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}

module.exports = { parseArgs, quote };
