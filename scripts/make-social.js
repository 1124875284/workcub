'use strict';

// 开发工具：生成 GitHub 仓库的社交预览图（Settings → Social preview，要求 1280×630）
// 用法：electron scripts/make-social.js

const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const W = 1280;
const H = 630;

app.disableHardwareAcceleration();
// 固定 1x 缩放，否则 Retina 上截出来是 2560×1260，还得再缩一次
app.commandLine.appendSwitch('force-device-scale-factor', '1');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: W,
    height: H,
    show: false,
    frame: false,
    useContentSize: true,
    webPreferences: { offscreen: true },
  });

  await win.loadFile(path.join(__dirname, 'social.html'));
  // 等字体和图片解码
  await new Promise((r) => setTimeout(r, 900));

  const shot = await win.webContents.capturePage();
  // Retina 上 capturePage 是 2x，缩回 GitHub 要求的 1280×630
  const image = shot.getSize().width === W ? shot : shot.resize({ width: W, height: H, quality: 'best' });
  const out = path.join(__dirname, '..', 'docs', 'social.png');
  fs.writeFileSync(out, image.toPNG());
  console.log('written', out, image.getSize());
  app.quit();
});