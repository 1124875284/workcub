'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pet', {
  // ---- 宠物窗口 ----
  /** 推送 alpha 掩码，让主进程知道哪些像素可以接收鼠标 */
  sendMask: (uint8) => ipcRenderer.send('pet:mask', uint8),
  dragStart: () => ipcRenderer.send('pet:drag-start'),
  dragEnd: () => ipcRenderer.send('pet:drag-end'),
  openMenu: () => ipcRenderer.send('pet:menu'),
  onCursor: (cb) => ipcRenderer.on('pet:cursor', (_e, pos) => cb(pos)),
  onHealth: (cb) => ipcRenderer.on('pet:health', (_e, s) => cb(s)),
  onBubble: (cb) => ipcRenderer.on('pet:bubble', (_e, b) => cb(b)),
  onSleepToggle: (cb) => ipcRenderer.on('pet:sleep-toggle', () => cb()),
  onBadge: (cb) => ipcRenderer.on('pet:badge', (_e, b) => cb(b)),
  onPat: (cb) => ipcRenderer.on('pet:pat', () => cb()),

  // ---- 健康面板 ----
  openPanel: () => ipcRenderer.send('panel:open'),
  getState: () => ipcRenderer.invoke('health:state'),
  recommend: (args) => ipcRenderer.invoke('health:recommend', args),
  saveProfile: (profile) => ipcRenderer.invoke('health:saveProfile', profile),
  savePrefs: (prefs) => ipcRenderer.invoke('health:savePrefs', prefs),
  logMeal: (args) => ipcRenderer.invoke('health:log', args),
  logWeight: (kg) => ipcRenderer.invoke('health:logWeight', kg),
  unlog: (id) => ipcRenderer.invoke('health:unlog', id),
  onState: (cb) => ipcRenderer.on('panel:state', (_e, s) => cb(s)),

  platform: process.platform,
});