'use strict';

// 布局回归测试：量真实 DOM，抓"指标被挤成一字宽""数值叠在一起"这类单测看不见的问题。
//
// 起因：面板「今天吃了什么」那张卡片里，黄字提示是 .ring-wrap 的第三个 flex 子元素，
// 它一出现就把三列指标压扁，max(0,1fr) 又允许列塌到零宽，数值直接互相压字。
// 单测永远测不到这个，只能真开窗口量 getBoundingClientRect。
//
// 用法：npm run test:ui

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ELECTRON = path.join(ROOT, 'node_modules', '.bin', 'electron');
const WIDTHS = [460, 520, 680];

const MEASURE = `(() => {
  const metrics = [...document.querySelectorAll('.ring-info .metric')];
  const boxes = metrics.map((m) => m.getBoundingClientRect());
  return {
    cardW: Math.round(document.querySelector('.ring-wrap').getBoundingClientRect().width),
    cols: boxes.map((b) => Math.round(b.width)),
    labelH: metrics.map((m) => Math.round(m.querySelector('.k').getBoundingClientRect().height)),
    overflow: metrics.map((m) => {
      const v = m.lastElementChild;
      return v.scrollWidth - v.clientWidth;
    }),
    overlap: boxes.some((b, i) => i > 0 && b.left < boxes[i - 1].right - 1),
    noteVisible: !document.querySelector('#todayIncomplete').hidden
  };
})()`;

const PROFILE = {
  sex: 'male',
  age: 30,
  heightCm: 178,
  weightKg: 78,
  activity: 'moderate',
  goal: 'keep',
  dislikes: [],
};

// 两条状态：没记录（黄字提示会出现，就是出事的那张）／有记录
const STATES = {
  空记录: { profile: PROFILE, logs: {} },
  有记录: {
    profile: PROFILE,
    logs: {
      [new Date().toISOString().slice(0, 10)]: [
        { id: 'e1', slot: 'breakfast', name: '豆浆 + 鸡蛋', kcal: 320, protein: 18, ts: Date.now() },
        { id: 'e2', slot: 'lunch', name: '鸡胸沙拉', kcal: 480, protein: 38, ts: Date.now() },
      ],
    },
  },
};

const results = [];

function seed(dir, logs) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'state.json'),
    JSON.stringify({
      profile: PROFILE,
      prefs: { sizeFollowsWeight: true, scene: '外卖', dislikes: [], breaks: true, meeting: false },
      logs,
      weights: {},
      reminders: {},
      ui: {},
      onboarded: true,
      pending: {},
    })
  );
}

function measure(width, logs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pet-layout-'));
  seed(tmp, logs);
  const shot = path.join(tmp, 'shot.png');
  const out = execFileSync(ELECTRON, ['.', '--no-sandbox', `--user-data-dir=${tmp}`], {
    cwd: ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '',
      PET_OPEN_PANEL: '1',
      PET_PANEL_W: String(width),
      PET_ZOOM: '1',
      PET_SHOT: shot,
      PET_EVAL: MEASURE,
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60000,
  });
  const line = out.split('\n').find((l) => l.startsWith('[eval] '));
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!line) throw new Error(`宽度 ${width} 没拿到测量结果`);
  return JSON.parse(line.slice('[eval] '.length));
}

let failed = 0;
function check(name, ok, detail) {
  if (ok) {
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}  ${detail || ''}`);
  }
}

for (const [stateName, state] of Object.entries(STATES)) {
  for (const width of WIDTHS) {
    const m = measure(width, state.logs);
    const tag = `${stateName}@${width}px`;
    check(`${tag} 三列都够宽`, m.cols.every((c) => c >= 60), `列宽 ${m.cols.join('/')}`);
    check(`${tag} 标签没折行`, m.labelH.every((h) => h <= 22), `标签高 ${m.labelH.join('/')}`);
    check(`${tag} 数值没被裁`, m.overflow.every((o) => o <= 0), `溢出 ${m.overflow.join('/')}`);
    check(`${tag} 三列不重叠`, !m.overlap);
    results.push({ tag, ...m });
  }
}

// 黄字提示在"没记录"时必须出现，否则这几条等于白测
check('空记录时黄字提示确实出现', results.some((r) => r.noteVisible && r.tag.startsWith('空记录')));

console.log(
  failed ? `\n${failed} 条布局检查没过` : `\n布局检查通过（${results.length} 组 × 5 项）`
);
process.exit(failed ? 1 : 0);