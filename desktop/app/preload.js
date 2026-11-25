// Small, safe bridge for the app's own pages (setup, offline, log). TEKI web pages get nothing extra.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('tekiDesktop', {
  isDesktop: true,
  info: () => ipcRenderer.invoke('teki:info'),
  pickFolder: () => ipcRenderer.invoke('teki:pickFolder'),
  test: url => ipcRenderer.invoke('teki:test', url),
  save: cfg => ipcRenderer.invoke('teki:save', cfg),
  retry: () => ipcRenderer.invoke('teki:retry'),
  setup: () => ipcRenderer.invoke('teki:setup'),
  logs: () => ipcRenderer.invoke('teki:logs'),
  openLogFolder: () => ipcRenderer.invoke('teki:openLogFolder'),
  onLog: fn => ipcRenderer.on('log', (_e, line) => fn(line))
});
