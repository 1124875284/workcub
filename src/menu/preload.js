'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('menuAPI', {
  onItems: (cb) => ipcRenderer.on('menu:items', (_e, items) => cb(items)),
  pick: (id) => ipcRenderer.send('menu:pick', id),
  resize: (height) => ipcRenderer.send('menu:resize', height),
  dismiss: () => ipcRenderer.send('menu:dismiss'),
});