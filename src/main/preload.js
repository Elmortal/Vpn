'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = ['state', 'traffic', 'log', 'update', 'window', 'toast'];

contextBridge.exposeInMainWorld('vantage', {
  call: (name, ...args) => ipcRenderer.invoke('call', name, args),
  on: (event, fn) => {
    if (!EVENTS.includes(event)) return;
    ipcRenderer.on(event, (_e, data) => fn(data));
  },
});
