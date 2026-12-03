'use strict';

// 体重趋势数学的自检：node scripts/weight-test.js

const W = require('../src/shared/weight');

let fails = 0;
function check(label, cond, extra = '') {
  if (!cond) fails++;
  console.log(`${cond ? '  ok ' : 'FAIL '} ${label}${extra ? ' → ' + extra : ''}`);
}

function day(n) {
  // 从 2026-09-01 起第 n 天
  return W.shiftDate('2026-09-01', n);
}

function series(fn, count) {
  return Array.from({ length: count }, (_, i) => ({ date: day(i), kg: Math.round(fn(i) * 100) / 100 }));
}

console.log('--- 移动平均 ---');
const s3 = [
  { date: day(0), kg: 70 },
  { date: day(1), kg: 71 },
  { date: day(2), kg: 72 },
];
const ma3 = W.movingAverage(s3, 7);
check('均值正确', ma3[2].kg === 71, `${ma3[2].kg}`);
check('窗口内计数正确', ma3[2].n === 3);

const s10 = series((i) => 70 + i * 0.1, 10);
const ma10 = W.movingAverage(s10, 7);
check('第 7 个点开始满窗', ma10[6].n === 7 && ma10[9].n === 7);
check('满窗均值 = 连续 7 天均值', Math.abs(ma10[9].kg - (70 + 0.3 + 70 + 0.9) / 2) < 0.06, `${ma10[9].kg}`);

console.log('\n--- 斜率：理想线性 ---');
// 每天 -0.1kg，正好是每周 -0.7kg
const linear = series((i) => 80 - 0.1 * i, 21);
const stLinear = W.weightStats(linear, { days: 30, goal: 'cut' });
check('线性下降每周 ≈ -0.7', Math.abs(stLinear.perWeek + 0.7) < 0.05, `${stLinear.perWeek} kg/周`);

const flat = series(() => 70, 21);
const stFlat = W.weightStats(flat, { days: 30, goal: 'keep' });
check('完全持平每周 ≈ 0', Math.abs(stFlat.perWeek) < 0.02, `${stFlat.perWeek}`);

console.log('\n--- 噪音抑制（关键）---');
// 真实体重：每天 -0.05kg（每周 -0.35），叠加 ±1.2kg 的随机水分波动
// 手写 LCG 在 JS 里会因为 2^53 精度丢失而退化，用 mulberry32
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(42);
const noisy = series((i) => 70 - 0.05 * i + (rnd() * 2.4 - 1.2), 42);
const stNoisy = W.weightStats(noisy, { days: 42, goal: 'cut' });
check(
  '噪音下仍能还原真实趋势（每周 ≈ -0.35，容差 0.15）',
  Math.abs(stNoisy.perWeek + 0.35) < 0.15,
  `${stNoisy.perWeek} kg/周`
);

// 单个样本比不出高下，跑 30 组不同噪音，比较「回归」和「朴素首尾相减」的平均误差
let regErr = 0;
let naiveErr = 0;
const SEEDS = 30;
for (let s = 1; s <= SEEDS; s++) {
  const r = mulberry32(s * 7919);
  const ser = series((i) => 70 - 0.05 * i + (r() * 2.4 - 1.2), 42);
  const st = W.weightStats(ser, { days: 42, goal: 'cut' });
  const naive = (ser[ser.length - 1].kg - ser[0].kg) / (ser.length / 7);
  regErr += Math.abs(st.perWeek + 0.35);
  naiveErr += Math.abs(naive + 0.35);
}
regErr /= SEEDS;
naiveErr /= SEEDS;
console.log(`     ${SEEDS} 组噪音平均误差：回归 ${regErr.toFixed(3)} vs 朴素首尾 ${naiveErr.toFixed(3)} kg/周`);
check('回归估计优于朴素首尾相减', regErr < naiveErr * 0.7, `${regErr.toFixed(3)} < ${(naiveErr * 0.7).toFixed(3)}`);

console.log('\n--- 窗口截取 ---');
const long = series((i) => 75 - 0.02 * i, 120);
const w7 = W.weightStats(long, { days: 7 });
const w90 = W.weightStats(long, { days: 90 });
check('7 天窗口只取 7 个点', w7.points.length === 7, `${w7.points.length}`);
check('90 天窗口取 90 个点', w90.points.length === 90, `${w90.points.length}`);
check('当前体重是最新一条', w7.current === Math.round((75 - 0.02 * 119) * 100) / 100, `${w7.current}`);
check('全部记录数不受窗口影响', w7.totalCount === 120);

console.log('\n--- 变化量 ---');
// 用 60 天数据看 30 天窗口：窗口起点之前有历史，两端都是满窗均值，比较才无偏
const stDelta = W.weightStats(series((i) => 70 - 0.1 * i, 60), { days: 30 });
check('30 天窗口变化约 -2.9kg', Math.abs(stDelta.delta + 2.9) < 0.15, `${stDelta.delta}`);

console.log('\n--- 健康区间 ---');
const hr = W.healthyRange(170);
check('170cm 健康区间 ≈ 53.5–69.4', Math.abs(hr[0] - 53.47) < 0.05 && Math.abs(hr[1] - 69.36) < 0.05, hr.join('–'));

console.log('\n--- 结论判定 ---');
const cases = [
  ['减脂 -0.5kg/周 是好的', -0.5, 'cut', 'good'],
  ['减脂 -1.2kg/周 太快', -1.2, 'cut', 'warn'],
  ['减脂 +0.6kg/周 在涨', 0.6, 'cut', 'warn'],
  ['减脂 0kg/周 持平', 0, 'cut', 'neutral'],
  ['增肌 +0.2kg/周 合适', 0.2, 'gain', 'good'],
  ['增肌 +0.8kg/周 太快', 0.8, 'gain', 'warn'],
  ['维持 +0.1kg/周 稳定', 0.1, 'keep', 'good'],
];
for (const [label, r, goal, want] of cases) {
  const v = W.verdictFor(r, goal, true);
  check(label, v.tone === want, `${v.tone} · ${v.text}`);
}
check('数据不足时不硬给结论', W.verdictFor(-0.5, 'cut', false).tone === 'neutral');

console.log('\n--- 边界 ---');
const empty = W.weightStats([], { days: 30 });
check('空数据不报错', empty.empty === true && empty.current === null);
check('空数据给引导文案', typeof empty.verdict.text === 'string' && empty.verdict.text.length > 0);

const sparse = W.weightStats(
  [
    { date: day(0), kg: 68.0 },
    { date: day(1), kg: 67.8 },
    { date: day(2), kg: 67.4 },
  ],
  { days: 30 }
);
check('不足一周不外推周速率', sparse.perWeek === null, `${sparse.perWeek}`);
check('不足一周仍给变化量', Math.abs(sparse.delta + 0.45) < 0.2, `${sparse.delta}`);

const exactly7 = W.weightStats(series((i) => 70 - 0.1 * i, 8), { days: 30 });
check('满一周才开始给周速率', exactly7.perWeek !== null, `${exactly7.perWeek}`);

const one = W.weightStats([{ date: day(0), kg: 68 }], { days: 30 });
check('单点：无斜率', one.perWeek === null);
check('单点：当前体重正确', one.current === 68);
check('单点：变化量为空', one.delta === null);

const unsorted = [
  { date: day(2), kg: 68 },
  { date: day(0), kg: 70 },
  { date: day(1), kg: 69 },
];
const sortedStats = W.weightStats(unsorted, { days: 30 });
// 3 个点：平滑值是 [70, 69.5, 69]，首尾差 -1
check('乱序输入会被排序', sortedStats.current === 68 && sortedStats.delta === -1, `current=${sortedStats.current} delta=${sortedStats.delta}`);

console.log('\n--- toSeries ---');
const ts = W.toSeries({ '2026-09-01': 70, '2026-09-02': 69.5, '2026-09-03': 'bad' });
check('坏数据被过滤', ts.length === 2, JSON.stringify(ts));

console.log(fails === 0 ? '\n全部通过 ✅' : `\n${fails} 项未通过 ❌`);
process.exit(fails === 0 ? 0 : 1);