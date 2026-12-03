'use strict';

// ============================================================================
// 静态检查：抓"调用了但没定义 / 用了但没解构"这类错误
//
// 这类 bug 有两个共同点——语法完全合法（node --check 过得去），
// 但一跑到那行就 ReferenceError。今天已经栽了三次（say、computeHealthState、
// powerMonitor），人眼靠不住，交给脚本。
// ============================================================================

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const problems = [];

// ---------------------------------------------------------------- 1. electron 解构

const ELECTRON_APIS = [
  'app',
  'BrowserWindow',
  'ipcMain',
  'ipcRenderer',
  'screen',
  'Tray',
  'Menu',
  'nativeImage',
  'powerMonitor',
  'dialog',
  'shell',
  'clipboard',
  'globalShortcut',
  'Notification',
];

const files = ['src/main.js', 'src/preload.js', 'src/store.js', 'src/health-service.js'].filter((f) =>
  fs.existsSync(path.join(ROOT, f))
);

for (const rel of files) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const m = src.match(/const\s*\{([^}]+)\}\s*=\s*require\(['"]electron['"]\)/);
  const imported = m
    ? m[1]
        .split(',')
        .map((x) => x.trim().split(':').pop().trim())
        .filter(Boolean)
    : [];
  for (const api of ELECTRON_APIS) {
    // 只在真正当对象用的时候要求导入（xxx. 或普通标识符引用）
    const usedAsValue = new RegExp(`\\b${api}\\b`).test(src) && new RegExp(`\\b${api}[.\\[]`).test(src);
    if (usedAsValue && !imported.includes(api)) {
      problems.push(`${rel}: 用了 ${api} 但没从 electron 解构出来`);
    }
  }
}

// ---------------------------------------------------------------- 2. 调用但没有声明

const GLOBALS = new Set([
  'require', 'module', 'exports', 'console', 'process', 'global', 'Buffer',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'setImmediate',
  'Promise', 'Map', 'Set', 'WeakMap', 'Date', 'Math', 'JSON', 'Object', 'Array',
  'String', 'Number', 'Boolean', 'RegExp', 'Error', 'TypeError', 'Symbol', 'Intl',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'structuredClone', 'queueMicrotask',
  'requestAnimationFrame', 'cancelAnimationFrame', 'getComputedStyle',
  'if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'function', 'await',
  'new', 'delete', 'void', 'in', 'of', 'do', 'else', 'try', 'finally', 'throw',
  'constructor', 'super', 'this', 'get', 'set', 'async',
]);

const CSS_FUNCS = /^(rgba?|hsla?|calc|var|url|translate[XYZ]?|scale[XYZ]?|rotate[XYZ]?|cubic-bezier|linear-gradient|radial-gradient|clamp|min|max)$/;

const KEYWORDS_BEFORE_PAREN = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'new', 'delete', 'void', 'in', 'of', 'do', 'else', 'try', 'finally', 'throw', 'function']);

function declaredNames(src) {
  const names = new Set();
  const add = (n) => {
    if (n) names.add(n);
  };

  for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  for (const m of src.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  // 对象里的方法简写：tick(x) { ... }
  for (const m of src.matchAll(/(^|[^\w$.])([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/g)) {
    if (!KEYWORDS_BEFORE_PAREN.has(m[2])) add(m[2]);
  }
  for (const m of src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) add(m[1]);
  // const { a, b: c } = ...
  for (const m of src.matchAll(/\b(?:const|let|var)\s*\{([^}]+)\}\s*=/g)) {
    for (const part of m[1].split(',')) {
      const piece = part.trim();
      if (!piece) continue;
      const afterColon = piece.split(':').pop().trim();
      add(afterColon.replace(/^\.\.\./, '').replace(/[=].*$/, '').trim());
    }
  }
  // 函数参数（含箭头函数）
  for (const m of src.matchAll(/function\s*[A-Za-z_$\w]*\s*\(([^)]*)\)/g)) {
    for (const p of m[1].split(',')) add(p.trim().replace(/^\.\.\./, '').replace(/[=].*$/, '').trim());
  }
  for (const m of src.matchAll(/\(([^()]*)\)\s*=>/g)) {
    for (const p of m[1].split(',')) add(p.trim().replace(/^\.\.\./, '').replace(/[=].*$/, '').trim());
  }
  for (const m of src.matchAll(/(?:^|[^\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) add(m[1]);
  return names;
}

const SOURCES = [
  'src/main.js',
  'src/menu/menu.js',
  'src/panel/panel.js',
  'src/renderer/renderer.js',
  'src/shared/voice.js',
  'src/shared/breaks.js',
  'src/health-service.js',
].filter((f) => fs.existsSync(path.join(ROOT, f)));

for (const rel of SOURCES) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const declared = declaredNames(src);

  for (const m of src.matchAll(/(^|[^\w$.])([a-z][A-Za-z0-9_$]*)\s*\(/g)) {
    const name = m[2];
    if (KEYWORDS_BEFORE_PAREN.has(name)) continue;
    if (GLOBALS.has(name)) continue;
    if (CSS_FUNCS.test(name)) continue;
    if (declared.has(name)) continue;
    // 排除注释里的中文说明等误报：只报告前面没有 . 且后面紧跟 ( 的
    problems.push(`${rel}: 调用了 ${name}() 但没有声明`);
  }
}


// ------------------------------------------------------- 共用作用域撞名
//
// 同一个 HTML 里的 <script> 共享顶层词法作用域。两个文件都写 `const LINES`
// 或 `const SLOT_LABEL`，后加载的那个直接 SyntaxError，整个 renderer 静默失效
// —— 界面什么都不报，只有宠物不画、点不动。这个坑踩过两次，交给机器看。
//
// 只看顶格声明：被 IIFE 包起来的共享模块内部缩进过，不会污染外面。
const TOP_DECL = /^(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/gm;

function listHtml(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...listHtml(full));
    else if (name.endsWith('.html')) out.push(full);
  }
  return out;
}

function checkSharedScope() {
  const problems = [];
  for (const page of listHtml(path.join(ROOT, 'src'))) {
    const html = fs.readFileSync(page, 'utf8');
    const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
    const seen = new Map();
    for (const src of srcs) {
      const file = path.resolve(path.dirname(page), src);
      if (!fs.existsSync(file)) continue;
      for (const m of fs.readFileSync(file, 'utf8').matchAll(TOP_DECL)) {
        const name = m[1];
        const prev = seen.get(name);
        if (prev) {
          problems.push(
            `${path.relative(ROOT, page)}: ${path.basename(file)} 的 ${name} 和 ${path.basename(prev)} 撞名`
          );
        } else {
          seen.set(name, file);
        }
      }
    }
  }
  return problems;
}

for (const msg of checkSharedScope()) problems.push(msg);

// ---------------------------------------------------------------- 输出

if (problems.length) {
  console.error(`静态检查未通过（${problems.length} 处）：`);
  for (const p of [...new Set(problems)]) console.error('  ✗ ' + p);
  process.exit(1);
}

console.log(`静态检查通过（${SOURCES.length} 个文件，无未定义调用）`);