'use strict';

// 开发工具：把美术对照表渲染成 PNG
// 用法：electron scripts/shot-sheet.js out.png

const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const out = process.argv[2] || 'sheet.png';

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 980,
    height: 1400,
    show: false,
    webPreferences: { offscreen: true },
  });

  await win.loadFile(path.join(__dirname, 'sheet.html'));
  await new Promise((r) => setTimeout(r, 700));

  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.resolve(out), image.toPNG());
  console.log('written', path.resolve(out));
  app.quit();
});