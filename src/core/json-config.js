'use strict';

// Подписки в формате JSON (готовые конфиги Xray). Многие панели до сих пор
// отдают старую схему, которую ядро 26.x уже не принимает, поэтому приводим
// её к текущей.

const { mkcpMask, hash, LinkError } = require('./links');
const { splitName } = require('./names');

const clone = (o) => JSON.parse(JSON.stringify(o));
const lower = (s) => String(s || '').toLowerCase();

const SERVICE = new Set(['freedom', 'direct', 'blackhole', 'block', 'dns', 'loopback']);

function flattenSettings(o) {
  const s = o.settings;
  if (!s) return;
  if (Array.isArray(s.vnext) && s.vnext.length) {
    const v = s.vnext[0];
    const user = (v.users && v.users[0]) || {};
    const { vnext, ...rest } = s;
    o.settings = { ...rest, address: v.address, port: v.port, ...user };
    delete o.settings.alterId;
  } else if (Array.isArray(s.servers) && s.servers.length) {
    const v = s.servers[0];
    const { servers, ...rest } = s;
    const { users, ...flat } = v;
    const user = (users && users[0]) || {};
    o.settings = { ...rest, ...flat, ...user };
    if (lower(o.protocol) === 'trojan') delete o.settings.flow;
  }
}

function fixStream(o) {
  const st = o.streamSettings;
  let insecure = false;
  if (o.proxySettings) {
    if (o.proxySettings.tag) {
      o.streamSettings = o.streamSettings || {};
      o.streamSettings.sockopt = { ...o.streamSettings.sockopt, dialerProxy: o.proxySettings.tag };
    }
    delete o.proxySettings;
  }
  if (!st) return insecure;
  if (st.tlsSettings && 'allowInsecure' in st.tlsSettings) {
    insecure = !!st.tlsSettings.allowInsecure && !st.tlsSettings.pinnedPeerCertSha256;
    delete st.tlsSettings.allowInsecure;
  }
  const kcp = st.kcpSettings;
  if (kcp && (kcp.header || kcp.seed !== undefined)) {
    const mask = mkcpMask(kcp.header && kcp.header.type, kcp.seed);
    st.finalmask = { ...st.finalmask, udp: (st.finalmask && st.finalmask.udp) || mask };
    delete kcp.header;
    delete kcp.seed;
  } else if (['kcp', 'mkcp'].includes(lower(st.network)) && !st.finalmask) {
    st.finalmask = { udp: mkcpMask() };
  }
  const hy = st.hysteriaSettings;
  if (hy) {
    if (hy.up || hy.down || hy.congestion) {
      const quic = {};
      if (hy.congestion) quic.congestion = hy.congestion;
      if (hy.up) quic.brutalUp = hy.up;
      if (hy.down) quic.brutalDown = hy.down;
      st.finalmask = { ...st.finalmask, quicParams: { ...quic, ...(st.finalmask && st.finalmask.quicParams) } };
      delete hy.congestion;
      delete hy.up;
      delete hy.down;
    }
    if (hy.udphop && hy.udphop.port) {
      const udp = (st.finalmask && st.finalmask.udp) || [];
      st.finalmask = {
        ...st.finalmask,
        udp: [...udp, { type: 'udphop', settings: { mode: 'intervalRemote', remotePorts: String(hy.udphop.port) } }],
      };
    }
    delete hy.udphop;
  }
  return insecure;
}

function modernize(source) {
  const cfg = clone(source);
  let insecure = false;
  for (const o of cfg.outbounds || []) {
    flattenSettings(o);
    insecure = fixStream(o) || insecure;
    delete o.mux;
  }
  // Свои входящие, журнал и статистику задаёт клиент.
  for (const k of ['transport', 'reverse', 'api', 'log', 'stats', 'metrics', 'policy', 'env', 'version', 'geodata']) {
    delete cfg[k];
  }
  return { cfg, insecure };
}

function isXrayConfig(o) {
  return !!o && Array.isArray(o.outbounds) && o.outbounds.some((x) => x && typeof x.protocol === 'string');
}

function parseJsonProfile(source, index) {
  const { cfg, insecure } = modernize(source);
  const main = (cfg.outbounds || []).find((o) => !SERVICE.has(lower(o.protocol)));
  if (!main) throw new LinkError('В JSON-конфиге нет ни одного сервера');
  const s = main.settings || {};
  const st = main.streamSettings || {};
  const peer = s.peers && s.peers[0] && String(s.peers[0].endpoint || '');
  const { country, name } = splitName(source.remarks || source.remark || source.ps || main.tag || `Сервер ${index + 1}`);
  delete cfg.remarks;
  delete cfg.remark;
  delete cfg.ps;
  const net = lower(st.network || st.method) || 'raw';
  return {
    id: hash(JSON.stringify(cfg)),
    kind: 'json',
    name,
    country,
    link: JSON.stringify(source),
    protocol: lower(main.protocol) === 'hysteria' ? 'hysteria2' : lower(main.protocol),
    address: s.address || (peer ? peer.replace(/:\d+$/, '') : ''),
    port: Number(s.port) || (peer ? Number(peer.split(':').pop()) : 0),
    udp: ['kcp', 'mkcp', 'hysteria'].includes(net) || lower(main.protocol) === 'wireguard',
    insecure,
    outbound: { protocol: main.protocol, settings: s, streamSettings: st },
    config: cfg,
  };
}

module.exports = { parseJsonProfile, isXrayConfig, modernize, SERVICE };
