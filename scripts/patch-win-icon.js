'use strict';

// 开发工具：给 Windows 的 exe 补图标和版本信息。
//
// electron-builder 在 macOS 上改 exe 资源要靠 rcedit + wine，
// 这台机器没有 wine。resedit 是纯 JS 的 PE 资源编辑器，不用 wine 也能改，
// 所以流程是：先 --dir 出 unpacked，再用这个脚本改，最后用 --prepackaged 封装安装包。
//
// 用法：node scripts/patch-win-icon.js

const fs = require('node:fs');
const path = require('node:path');
const { NtExecutable, NtExecutableResource, Resource, Data } = require('resedit');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const exePath = path.join(ROOT, 'dist', 'win-unpacked', `${pkg.build.productName}.exe`);
const icoPath = path.join(ROOT, 'build', 'icon.ico');

if (!fs.existsSync(exePath)) {
  console.error('找不到', exePath, '——先跑 electron-builder --win --dir');
  process.exit(1);
}

if (!fs.existsSync(icoPath)) {
  // CI 上最容易踩的就是这个：build/icon.ico 曾经被 .gitignore 忽略，
  // 仓库里没有，electron-builder 又不会替你转（它只在图标是正方形 PNG 时转）。
  console.error(`找不到 ${path.relative(path.join(__dirname, '..'), icoPath)}，图标必须随仓库提交`);
  process.exit(1);
}

const exe = NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
const res = NtExecutableResource.from(exe);

// 1. 图标：整组替换成我们的 ico
const iconFile = Data.IconFile.from(fs.readFileSync(icoPath));
Resource.IconGroupEntry.replaceIconsForResource(
  res.entries,
  1,
  1033,
  iconFile.icons.map((i) => i.data)
);

// 2. 版本信息：资源管理器属性页里显示的名字
const [vi] = Resource.VersionInfo.fromEntries(res.entries);
const [maj, min, patch] = pkg.version.split('.').map(Number);
vi.setFileVersion(maj, min, patch, 0);
vi.setProductVersion(maj, min, patch, 0);
vi.setStringValues(
  { lang: 1033, codepage: 1200 },
  {
    ProductName: pkg.build.productName,
    FileDescription: pkg.description,
    CompanyName: pkg.author.name,
    LegalCopyright: 'Copyright © 2026 工位崽',
    OriginalFilename: `${pkg.build.productName}.exe`,
    InternalName: 'workcub',
  }
);
vi.outputToResourceEntries(res.entries);

res.outputResource(exe);
fs.writeFileSync(exePath, Buffer.from(exe.generate()));
console.log('已写入图标和版本信息:', path.relative(ROOT, exePath));