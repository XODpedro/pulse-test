'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const f = (_e, p) => cb(p);
  ipcRenderer.on(channel, f);
  return () => ipcRenderer.removeListener(channel, f);
};

contextBridge.exposeInMainWorld('pulse', {
  meta: () => ipcRenderer.invoke('app:meta'),
  sysinfo: () => ipcRenderer.invoke('sys:info'),
  runNet: () => ipcRenderer.invoke('net:run'),
  runBench: () => ipcRenderer.invoke('bench:run'),
  runTrace: (target) => ipcRenderer.invoke('trace:run', target),
  onTrace: listen('trace:progress'),
  onNet: listen('net:progress'),
  onBench: listen('bench:progress'),
  copy: (text) => ipcRenderer.invoke('clip:write', text),
  open: (url) => ipcRenderer.invoke('open:url', url),
});
