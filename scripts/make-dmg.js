'use strict';

// 开发工具：把打包好的 .app 做成 DMG（拖进「应用程序」那种安装盘）
//
// 为什么不用 electron-builder 自带的 dmg target：
//   它走 `hdiutil create`，而 create 需要挂载一块可写的虚拟盘。
//   在受限环境里 create 会直接报 "操作不被允许"，但 makehybrid / convert
//   不需要那块可写盘——它们直接往文件里写文件系统、再压缩。所以这里绕开 create：
//
//   ditto 拷 app（保住符号链接） → makehybrid 灌进 HFS+ 映像
//   → convert 压成 UDZO → 得到标准 DMG
//
// 用法：node scripts/make-dmg.js

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const APP_NAME = `${pkg.build.productName}.app`;
// 与 electron-builder 的 artifactName 保持一致，产物名一律 ASCII
const OUT = path.join(ROOT, 'dist', `WorkCub-${pkg.version}-${process.arch}.dmg`);

function run(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts }).toString();
}

function findApp() {
  const candidates = ['dist/mac-arm64', 'dist/mac', 'dist/mac-x64', 'dist/mac-universal'].map((d) =>
    path.join(ROOT, d, APP_NAME)
  );
  for (const p of candidates) if (fs.existsSync(p)) return p;
  console.error(`找不到 ${APP_NAME}，先跑 electron-builder --mac`);
  process.exit(1);
}

if (process.platform !== 'darwin') {
  console.error('DMG 只能在 macOS 上做');
  process.exit(1);
}

const appPath = findApp();
const stage = path.join(ROOT, 'dist', '.dmg-stage');
const raw = path.join(ROOT, 'dist', '.dmg-raw.dmg');
const volName = `${pkg.build.productName} ${pkg.version}`;

fs.rmSync(stage, { recursive: true, force: true });
fs.mkdirSync(stage, { recursive: true });
for (const f of [raw, OUT]) fs.rmSync(f, { force: true });

// ditto 是 macOS 上唯一能连符号链接一起原样拷贝的，cp -R 会把 framework 里的
// Versions/Current 之类follow 成实体目录，app 直接跑不起来
run('ditto', [appPath, path.join(stage, APP_NAME)]);
fs.symlinkSync('/Applications', path.join(stage, 'Applications'));

run('hdiutil', ['makehybrid', '-hfs', '-hfs-volume-name', volName, '-o', raw, stage]);
run('hdiutil', ['convert', raw, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-o', OUT]);

fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(raw, { force: true });

const mb = (fs.statSync(OUT).size / 1024 / 1024).toFixed(0);
console.log(`DMG 完成：${path.relative(ROOT, OUT)}（${mb} MB，卷名「${volName}」）`);
void os;