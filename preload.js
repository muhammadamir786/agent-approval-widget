const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('widget', {
  onView: (fn) => { ipcRenderer.on('view', (_e, v) => fn(v)); ipcRenderer.send('ready'); },
  decide: (id, decision) => ipcRenderer.send('decide', id, decision),
  dismiss: (id) => ipcRenderer.send('dismiss', id),
  height: (h) => ipcRenderer.send('height', h),
  connect: () => ipcRenderer.send('connect'),
  pair: (ok) => ipcRenderer.send('pair', ok === true),
  network: () => ipcRenderer.send('network'),
  menu: () => ipcRenderer.send('menu'),
});
