// Exposes a small, safe API to the dashboard page as window.desktop
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  getPrinters: () => ipcRenderer.invoke('get-printers'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  setSettings: (patch) => ipcRenderer.invoke('set-settings', patch),
  printJob: (job) => ipcRenderer.invoke('print-job', job),
  printTestPage: (printer) => ipcRenderer.invoke('print-test-page', printer),
  notify: (title, body) => ipcRenderer.invoke('notify', title, body),
  retry: () => ipcRenderer.invoke('retry'),
});
