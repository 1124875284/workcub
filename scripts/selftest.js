'use strict';

// 纯计算模块的自检脚本（不动 UI）：node scripts/selftest.js

const H = require('../src/shared/health');
const { clampToArea, isVisibleEnough, VISIBLE_MARGIN } = require('../src/shared/screen');
const V = require('../src/shared/voice');
const B = require('../src/shared/breaks');
const N = require('../src/shared/name');
const { recommend } = require('../src/shared/recommend');
const { COMBOS, SCENES, COMBO_BY_ID } = require('../src/shared/foods');

let failures = 0;
function check(label, cond, extra = '') {
  const ok = !!cond;
  if (!ok) failures++;
  console.log(`${ok ? '  ok ' : 'FAIL '} ${label}${extra ? ' → ' + extra : ''}`);
}

console.log('--- 公式 ---');
const base = { sex: 'female', age: 28, heightCm: 163, weightKg: 56, activity: 'sedentary', goal: 'keep' };
console.log('  女性 163/56/28 久坐:', {
  bmi: H.bmi(base).toFixed(1),
  bmr: H.bmr(base),
  tdee: H.tdee(base),
  budget: H.dailyBudget(base),
});

const male = { sex: 'male', age: 32, heightCm: 176, weightKg: 82, activity: 'light', goal: 'cut' };
console.log('  男性 176/82/32 轻运动 减脂:', {
  bmi: H.bmi(male).toFixed(1),
  bmr: H.bmr(male),
  tdee: H.tdee(male),
  budget: H.dailyBudget(male),
});

check('减脂预算不低于基础代谢 ×1.1', H.dailyBudget(male) >= H.bmr(male) * 1.1,
  `budget=${H.dailyBudget(male)} bmr=${H.bmr(male)}`);

console.log('\n--- 体重 → 体型 ---');
for (const w of [45, 50, 56, 62, 68, 75, 90]) {
  const p = { ...base, weightKg: w };
  console.log(`  ${w}kg  BMI ${H.bmi(p).toFixed(1)}  plump ${H.plumpness(p).toFixed(2)}  ${H.describeShape(H.plumpness(p))}`);
}
check('体型随体重单调不降', H.plumpness({ ...base, weightKg: 70 }) >= H.plumpness({ ...base, weightKg: 55 }));
check('体型范围锁在 0..1', H.plumpness({ ...base, weightKg: 200 }) === 1 && H.plumpness({ ...base, weightKg: 35 }) === 0);

console.log('\n--- 餐次分配 ---');
const meals = H.mealTargets(2000);
console.log('  ', meals);
check('餐次合计接近预算', Math.abs(Object.values(meals).reduce((a, b) => a + b, 0) - 2000) <= 4);

console.log('\n--- 时间 → 该吃哪顿 ---');
for (const [h, m] of [[8, 0], [11, 30], [13, 59], [15, 0], [18, 30], [23, 0], [3, 0]]) {
  const d = new Date(2026, 11, 2, h, m);
  const s = H.currentSlot(d);
  console.log(`  ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} → ${s.slot} (${s.label})`);
}

console.log('\n--- 推荐 ---');
for (const slot of ['lunch', 'dinner']) {
  for (const scene of SCENES) {
    const seed = '2026-12-02';
    const r1 = recommend({ slot, targetKcal: meals[slot], scene, goal: 'keep', seed, dislikes: [] });
    const r2 = recommend({ slot, targetKcal: meals[slot], scene, goal: 'keep', seed, dislikes: [] });
    const same = JSON.stringify(r1.cards.map((c) => c.id)) === JSON.stringify(r2.cards.map((c) => c.id));
    const names = r1.cards.map((c) => `${c.name}(${c.kcal})`).join(' | ');
    console.log(`  ${slot}/${scene}: ${names || '(空)'}`);
    check(`  ${slot}/${scene} 同日结果稳定`, same);
    check(`  ${slot}/${scene} 不重复`, new Set(r1.cards.map((c) => c.id)).size === r1.cards.length);
  }
}

const tomorrow = recommend({ slot: 'lunch', targetKcal: meals.lunch, scene: '外卖', goal: 'cut', seed: '2026-12-03' });
console.log('\n  换一天会不会换口味:', tomorrow.cards.map((c) => c.name).join(' | '));

console.log('\n--- 忌口过滤 ---');
const noSpicy = recommend({ slot: 'lunch', targetKcal: 700, scene: 'all', dislikes: ['辣'], goal: 'keep', seed: 'x' });
const hasSpicy = COMBOS.some((c) => noSpicy.cards.some((x) => x.id === c.id) && c.tags.includes('辣'));
check('忌辣后不出现辣味', !hasSpicy);

console.log('\n--- 减脂期蛋白优先 ---');
const cut = recommend({ slot: 'lunch', targetKcal: 700, scene: 'all', goal: 'cut', seed: 'x' });
const keep = recommend({ slot: 'lunch', targetKcal: 700, scene: 'all', goal: 'keep', seed: 'x' });
const avgProtein = (r) => r.cards.reduce((a, c) => a + c.protein, 0) / Math.max(1, r.cards.length);
console.log(`  减脂平均蛋白 ${avgProtein(cut).toFixed(1)}g vs 维持 ${avgProtein(keep).toFixed(1)}g`);

console.log('\n--- 食物库完整性 ---');
check('每条组合都有必填字段', COMBOS.every((c) => c.id && c.name && c.slots.length && c.scenes.length && c.kcal > 0 && c.tip));
check('id 唯一', new Set(COMBOS.map((c) => c.id)).size === COMBOS.length);
console.log(`  共 ${COMBOS.length} 条组合`);

console.log('\n--- 蛋白质目标 ---');
const baseP = { sex: 'female', age: 28, heightCm: 170, weightKg: 67.6, activity: 'sedentary', goal: 'cut' };
check('减脂按 1.6g/kg', H.proteinTarget(baseP) === 108, `${H.proteinTarget(baseP)}`);
check('维持按 1.2g/kg', H.proteinTarget({ ...baseP, goal: 'keep' }) === 81, `${H.proteinTarget({ ...baseP, goal: 'keep' })}`);
check('增肌按 1.8g/kg', H.proteinTarget({ ...baseP, goal: 'gain' }) === 122, `${H.proteinTarget({ ...baseP, goal: 'gain' })}`);
check('减脂目标高于维持', H.proteinTarget(baseP) > H.proteinTarget({ ...baseP, goal: 'keep' }));
check('无效档案返回 null', H.proteinTarget(null) === null);

console.log('\n--- 屏幕边界 ---');
const area = { x: 0, y: 0, width: 1440, height: 900 };
const winSize = { width: 340, height: 400 };
const tl = clampToArea({ x: -9999, y: -9999 }, winSize, area);
check('左上角外被夹住', tl.x + winSize.width === VISIBLE_MARGIN && tl.y + winSize.height === VISIBLE_MARGIN, JSON.stringify(tl));
const br = clampToArea({ x: 9999, y: 9999 }, winSize, area);
check('右下角外被夹住', br.x === 1440 - VISIBLE_MARGIN && br.y === 900 - VISIBLE_MARGIN, JSON.stringify(br));
const mid = clampToArea({ x: 300, y: 200 }, winSize, area);
check('正常位置不变', mid.x === 300 && mid.y === 200);
check('屏内算可见', isVisibleEnough({ x: 300, y: 200, ...winSize }, winSize, area) === true);
check('屏外算不可见', isVisibleEnough({ x: -4000, y: -4000, ...winSize }, winSize, area) === false);
check('只露一条缝算不可见', isVisibleEnough({ x: -300, y: 200, ...winSize }, winSize, area) === false);

console.log('\n--- 台词 ---');
check('三组台词都有内容', V.LINES.length > 0 && V.LINES_OVER.length > 0 && V.LINES_GOOD.length > 0);
let repeat = 0;
let prev = '';
const seq = [];
for (let i = 0; i < 4000; i++) {
  const line = V.pickLine(V.LINES, prev);
  if (line === prev) repeat++;
  seq.push(line);
  prev = line;
}
check('连续两次不重复', repeat === 0, `重复 ${repeat} 次`);
check('单元素池不会死循环', V.pickLine(['只此一句'], '只此一句') === '只此一句');
check('空池返回空串', V.pickLine([], 'x') === '');

// 吐槽的是行为，不是身体
const bodyShame = ['你胖', '你肥', '你丑', '你好胖', '减肥失败', '管不住嘴', '自暴自弃'];
const offenders = V.ALL.filter((line) => bodyShame.some((w) => line.includes(w)));
check('没有一句在羞辱用户身体', offenders.length === 0, offenders.join(' / '));
check('台词都足够短（气泡放得下）', V.ALL.every((l) => l.length <= 24), V.ALL.filter((l) => l.length > 24).join(' / '));

console.log('\n--- 食物库覆盖 ---');
const SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
const SLOT_LABEL = { breakfast: '早饭', lunch: '午饭', dinner: '晚饭', snack: '加餐' };
const holes = [];
for (const slot of SLOTS) {
  for (const scene of SCENES) {
    const r = recommend({ slot, scene, targetKcal: 600, seed: 'coverage' });
    if (r.cards.length < 3) holes.push(`${SLOT_LABEL[slot]}×${scene}=${r.cards.length}`);
  }
}
check('每个餐次×场景都能出满 3 张', holes.length === 0, holes.join(' '));

const fb = recommend({ slot: 'breakfast', scene: '聚餐', targetKcal: 600, seed: 'x' });
check('冷门格子靠兜底补齐', fb.cards.length === 3 && fb.empty === false);
check('兜底卡被标记出来', fb.cards.every((c) => c.fallback === true), JSON.stringify(fb.cards.map((c) => c.fallback)));

const rich = recommend({ slot: 'lunch', scene: '外卖', targetKcal: 600, seed: 'x' });
check('候选充足时不混入其他场景', rich.cards.every((c) => c.fallback === false));

const fbNoSpicy = recommend({ slot: 'breakfast', scene: '聚餐', targetKcal: 600, dislikes: ['辣'], seed: 'x' });
const fbSpicy = fbNoSpicy.cards.filter((c) => COMBO_BY_ID.get(c.id).tags.includes('辣'));
check('兜底时忌口依然生效', fbSpicy.length === 0, fbSpicy.map((c) => c.name).join(','));

const fbNoEgg = recommend({ slot: 'breakfast', scene: '带饭', targetKcal: 600, dislikes: ['蛋'], seed: 'x' });
check('带饭早饭避开鸡蛋后仍有选择', fbNoEgg.cards.length === 3 && fbNoEgg.cards.every((c) => !COMBO_BY_ID.get(c.id).tags.includes('蛋')));

const libraryTags = new Set(['辣', '海鲜', '牛', '猪', '鸡', '蛋', '奶', '面食', '米', '坚果', '素', '清淡', '鱼', '豆']);
const unknownTags = [];
for (const c of COMBOS) for (const t of c.tags) if (!libraryTags.has(t)) unknownTags.push(`${c.id}:${t}`);
check('食材标签都在词表内（否则忌口会漏）', unknownTags.length === 0, unknownTags.join(' '));

const ids = COMBOS.map((c) => c.id);
check('组合 id 不重复', new Set(ids).size === ids.length);
const thin = COMBOS.filter((c) => !c.name || !c.slots.length || !c.scenes.length || !c.kcal || c.protein === undefined || !c.tip);
check('每条组合字段完整', thin.length === 0, thin.map((c) => c.id).join(','));

const diet = COMBOS.filter((c) => c.kcal <= 430 && c.protein >= 30);
check('有足够的减脂向选择（≤430kcal 且蛋白≥30g）', diet.length >= 6, `${diet.length} 条`);

console.log('\n--- 起身 / 喝水 ---');
const MIN = 60 * 1000;
const workday = (h, m = 0) => new Date(2026, 11, 2, h, m, 0);
// 连续推进 N 分钟，返回期间出现过的第一条提醒
const tickMany = (tracker, minutes, at, idleSec = 0) => {
  let first = null;
  for (let i = 0; i < minutes; i++) {
    const r = tracker.tick(MIN, at, idleSec);
    if (r && !first) first = r;
  }
  return first;
};

{
  const t = B.createBreakTracker();
  const at = workday(9);
  const early = tickMany(t, 45, at);
  check('坐 45 分钟还不提醒', early === null, JSON.stringify(early));
  const half = tickMany(t, 6, at);
  check('坐满 50 分钟提醒起身', half && half.kinds.includes('stand'), JSON.stringify(half));
}

{
  const t = B.createBreakTracker();
  const res = tickMany(t, 60, workday(9), 600); // 空闲 600 秒
  check('人不在工位就不计时', res === null);
}

{
  const t = B.createBreakTracker();
  const res = tickMany(t, 120, workday(12, 30));
  check('午休时段不提醒', res === null);
}

{
  // 静默结束后不该"攒着"一次性炸出来
  const t = B.createBreakTracker();
  tickMany(t, 200, workday(11, 55));
  const after = B.createBreakTracker();
  tickMany(after, 200, workday(12, 30)); // 一直在午休
  const first = after.tick(MIN, workday(13, 31), 0);
  check('出午休不会立刻补一条', first === null, JSON.stringify(first));
}

{
  const t = B.createBreakTracker();
  let fired = 0;
  for (let i = 0; i < 12 * 60; i++) {
    // 9 点到 21 点，每 5 分钟一个 tick
    const at = new Date(workday(9).getTime() + i * MIN);
    const r = t.tick(MIN, at, 0);
    if (r) fired += r.kinds.length;
  }
  check('一天最多 6 次起身 + 4 次喝水', fired <= 10, `${fired} 次`);
}

{
  const base = 50 * MIN;
  check('没被理睬时保持基础间隔', B.scaledLimit(base, 0) === base);
  check('连续无视后间隔拉长', B.scaledLimit(base, 2) === Math.round(base * 1.5));
  check('拉长有上限', B.scaledLimit(base, 99) === Math.round(base * 2));
}

{
  // 起身 50 分钟、喝水 55 分钟：起身到点时喝水只差 5 分钟，应当合并
  const t = B.createBreakTracker({ standLimitMs: 50 * MIN, waterLimitMs: 55 * MIN });
  const r = tickMany(t, 50, workday(9));
  check('两条提醒离得近就合并', r && r.merged && r.kinds.length === 2, JSON.stringify(r));

  // 离得远就不该合并
  const far = B.createBreakTracker({ standLimitMs: 50 * MIN, waterLimitMs: 200 * MIN });
  const r2 = tickMany(far, 50, workday(9));
  check('隔得远就不合并', r2 && !r2.merged && r2.kinds[0] === 'stand', JSON.stringify(r2));
}

{
  const t = B.createBreakTracker();
  tickMany(t, 50, workday(9)); // 9:50 起身
  const next = tickMany(t, 45, workday(9));
  check('起身后重新计时，45 分钟内不再提醒起身', !next || !next.kinds.includes('stand'), JSON.stringify(next));
}

{
  const t = B.createBreakTracker();
  tickMany(t, 50, workday(18, 50));
  const late = tickMany(t, 120, workday(19, 30));
  check('下班后不再提醒', late === null);
}

check('静默时段定义正确', B.inQuiet(workday(12, 45)) && !B.inQuiet(workday(10, 0)) && B.inQuiet(workday(20, 0)));

console.log('\n--- 名字 ---');
check('男的叫小帅', N.petName({ sex: 'male' }) === '小帅');
check('女的叫小美', N.petName({ sex: 'female' }) === '小美');
check('没档案就没名字', N.petName(null) === '' && N.petName({}) === '');
check('未知性别不瞎猜', N.petName({ sex: 'unknown' }) === '');

check('台词能换成名字', N.fill('{n}盯着你的水杯呢', '小美') === '小美盯着你的水杯呢');
check('没名字时退回第一人称', N.fill('{n}盯着你的水杯呢', '') === '我盯着你的水杯呢');
check('不含占位符的台词原样返回', N.fill('喝口水', '小帅') === '喝口水');

{
  const named = ['LINES', 'LINES_STAND', 'LINES_WATER', 'LINES_BOTH'].flatMap((k) => V[k]).filter((t) => t.includes('{n}'));
  check('真的有用到名字的台词', named.length >= 3, `${named.length} 句`);
  check('每句名字台词都能填空', named.every((t) => N.fill(t, '小美').includes('小美')));
  check('每句名字台词去掉名字也通顺', named.every((t) => !N.fill(t, '').includes('{n}') && N.fill(t, '').length > 2));
}

console.log(failures === 0 ? '\n全部通过 ✅' : `\n${failures} 项未通过 ❌`);
process.exit(failures === 0 ? 0 : 1);