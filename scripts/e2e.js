'use strict';

// 服务层集成测试：跑真实的 store + 健康服务，不依赖 Electron 和 UI
// 用法：node scripts/e2e.js

const fs = require('node:fs');
const path = require('node:path');

const { createStore } = require('../src/store');
const { createHealthService } = require('../src/health-service');

let fails = 0;
function check(label, cond, extra = '') {
  if (!cond) fails++;
  console.log(`${cond ? '  ok ' : 'FAIL '} ${label}${extra ? ' → ' + extra : ''}`);
}

const dir = fs.mkdtempSync(path.join(__dirname, '..', '.tmp-e2e-'));

function freshService() {
  const store = createStore(dir);
  return { store, svc: createHealthService(store) };
}

(async () => {
  let { store, svc } = freshService();

  console.log('--- 首次使用 ---');
  let s = svc.state();
  check('没有档案时 hasProfile=false', s.hasProfile === false);
  check('没有档案时没有预算', s.budget === null);
  check('没有档案时体型取默认值', s.plump === 0.55, `plump=${s.plump}`);

  console.log('\n--- 档案校验 ---');
  const bad = svc.saveProfile({ sex: 'male', age: 5, heightCm: 999, weightKg: 10, activity: 'sedentary', goal: 'keep' });
  check('非法档案被拒绝', bad.ok === false);
  check('拒绝后状态没被污染', svc.state().hasProfile === false);

  console.log('\n--- 保存档案 ---');
  const profile = {
    sex: 'female',
    age: 28,
    heightCm: 170,
    weightKg: 62,
    activity: 'sedentary',
    goal: 'cut',
    dislikes: ['辣'],
  };
  const saved = svc.saveProfile(profile);
  check('保存成功', saved.ok === true);
  s = svc.state();
  check('hasProfile=true', s.hasProfile);
  check('BMI 计算正确', s.bmi === 21.5, `bmi=${s.bmi}`);
  check('有每日预算', typeof s.budget === 'number' && s.budget > 1000, `budget=${s.budget}`);
  check('餐次预算合计≈总预算', Math.abs(Object.values(s.meals).reduce((a, b) => a + b, 0) - s.budget) <= 4);
  const plump62 = s.plump;

  console.log('\n--- 体重变化 → 体型变化 ---');
  svc.saveProfile({ ...profile, weightKg: 52 });
  const plump52 = svc.state().plump;
  svc.saveProfile({ ...profile, weightKg: 88 });
  const plump88 = svc.state().plump;
  check('更轻 → 更瘦', plump52 < plump62, `${plump52} < ${plump62}`);
  check('更重 → 更胖', plump88 > plump62, `${plump88} > ${plump62}`);
  check('体型被夹在 0..1', plump52 >= 0 && plump88 <= 1);

  console.log('\n--- 关闭体型映射 ---');
  svc.savePrefs({ ...svc.state().prefs, sizeFollowsWeight: false });
  check('关闭后体型固定', svc.state().plump === 0.55);
  svc.savePrefs({ ...svc.state().prefs, sizeFollowsWeight: true });

  console.log('\n--- 推荐 ---');
  svc.saveProfile({ ...profile, weightKg: 62 });
  const rec = svc.recommendFor('lunch', '外卖');
  check('给出 3 个候选', rec.cards.length === 3, `got ${rec.cards.length}`);
  check('候选都属于外卖场景', rec.cards.every((c) => c.scenes.includes('外卖')));
  check('忌口生效：不出现辣味', !rec.cards.some((c) => /麻辣|酸菜鱼/.test(c.name)));
  check('带避雷提示', rec.traps.length > 0);

  console.log('\n--- 换一批 ---');
  const ids = (r) => r.cards.map((c) => c.id).join(',');
  const r0 = ids(svc.recommendFor('dinner', '外卖'));
  const r1 = ids(svc.recommendFor('dinner', '外卖', `${svc.state().date}#1`));
  const r2 = ids(svc.recommendFor('dinner', '外卖', `${svc.state().date}#2`));
  const r1again = ids(svc.recommendFor('dinner', '外卖', `${svc.state().date}#1`));
  check('换一批能换出不同结果', r0 !== r1, `${r0} → ${r1}`);
  check('再换一批又不同', r1 !== r2, `${r1} → ${r2}`);
  check('同一种子结果可复现', r1 === r1again);

  console.log('\n--- 打卡 → 预算扣减 ---');
  const first = rec.cards[0];
  const before = svc.state();
  const logged = svc.log({ comboId: first.id, slot: 'lunch' });
  check('打卡成功', logged.ok === true);
  s = svc.state();
  check('已摄入等于该餐热量', s.kcal === first.kcal, `${s.kcal} vs ${first.kcal}`);
  check('剩余 = 预算 - 已摄入', s.remaining === before.budget - first.kcal);
  check('记录了餐次', s.entries[0].slot === 'lunch');

  console.log('\n--- 冷门场景兜底 ---');
  const fb = svc.recommendFor('breakfast', '聚餐');
  check('早饭×聚餐也能给出 3 张', fb.cards.length === 3 && !fb.empty, `${fb.cards.length} 张`);
  check('兜底卡全部带标记', fb.cards.every((c) => c.fallback === true));
  const rich = svc.recommendFor('lunch', '食堂');
  check('候选充足时没有兜底标记', rich.cards.every((c) => c.fallback === false));

  console.log('\n--- 推荐避开刚吃过的 ---');
  const rec2 = svc.recommendFor('dinner', '外卖');
  const ids2 = rec2.cards.map((c) => c.id);
  check('不重复推荐刚才那道', !ids2.includes(first.id) || rec2.cards.length < 3, ids2.join(','));

  console.log('\n--- 库外食物（自定义）---');
  const kcalBefore = svc.state().kcal;
  const c1 = svc.log({ custom: { name: '  同事带的酱鸭 ', kcal: 620 }, slot: 'lunch' });
  check('自定义记录成功', c1.ok === true);
  check('名字去除首尾空格', c1.entry.name === '同事带的酱鸭', c1.entry.name);
  check('标成估算', c1.entry.estimated === true);
  check('蛋白质按 20% 供能估算', c1.entry.protein === 31, `${c1.entry.protein}`);
  check('计入当天总量', svc.state().kcal === kcalBefore + 620, `${svc.state().kcal}`);

  const c2 = svc.log({ custom: { kcal: 400 }, slot: 'snack' });
  check('不填名字用默认值', c2.entry.name === '别的', c2.entry.name);
  check('热量过低被拒', svc.log({ custom: { kcal: 5 } }).ok === false);
  check('热量过高被拒', svc.log({ custom: { kcal: 9999 } }).ok === false);
  const c3 = svc.log({ comboId: 'jj-01', slot: 'dinner' });
  check('库里食物不被标成估算', c3.entry.estimated === false);
  check('库里食物保留原始 id', c3.entry.comboId === 'jj-01', c3.entry.comboId);

  // 全部撤掉，免得污染后面的用例
  for (const e of [c1, c2, c3]) svc.unlog(e.entry.id);

  console.log('\n--- 撤销 ---');
  const unlogged = svc.unlog(s.entries[0].id);
  check('撤销后归零', unlogged.kcal === 0);
  check('撤销后列表为空', unlogged.entries.length === 0);

  console.log('\n--- 超预算判定 ---');
  svc.log({ comboId: 'jj-02', slot: 'lunch' }); // 烤肉 850
  svc.log({ comboId: 'jj-02', slot: 'dinner' });
  s = svc.state();
  check('两顿烤肉超过预算', s.kcal > s.budget);
  check('over 标记为 true', s.over === true, `${s.kcal}/${s.budget}`);

  console.log('\n--- 体重记录 ---');
  const badW = svc.logWeight(5);
  check('离谱体重被拒绝', badW.ok === false);
  const w1 = svc.logWeight(70.4);
  check('记录体重成功', w1.ok === true);
  check('档案里的当前体重被同步', w1.state.profile.weightKg === 70.4, `${w1.state.profile.weightKg}`);
  check('体重写进了历史', w1.state.weights[svc.state().date] === 70.4);
  check('体型跟着当前体重变', w1.state.plump !== s.plump, `${s.plump} → ${w1.state.plump}`);

  // 同一天再记一次应该覆盖而不是追加
  const w2 = svc.logWeight(69.8);
  check('同一天只保留一条', Object.keys(w2.state.weights).length === 1, `${Object.keys(w2.state.weights).length}`);

  console.log('\n--- 未读提醒 ---');
  svc.clearPending();
  check('初始没有未读', svc.state().pending.length === 0);
  svc.pushReminder('lunch');
  svc.pushReminder('lunch');
  check('同一餐次不重复堆叠', svc.state().pending.length === 1, `${svc.state().pending.length}`);
  svc.pushReminder('dinner');
  check('不同餐次各记一条', svc.state().pending.length === 2);
  const cleared = svc.clearPending();
  check('打开面板后清空', cleared.pending.length === 0);

  console.log('\n--- 提醒开关 ---');
  const beforePrefs = svc.state().prefs;
  const meet = svc.savePrefs({ ...beforePrefs, meeting: true, breaks: false });
  check('会议模式能存进去', meet.prefs.meeting === true);
  check('起身提醒能关掉', meet.prefs.breaks === false);
  check('改开关不会丢掉其他偏好', meet.prefs.scene === beforePrefs.scene && meet.prefs.sizeFollowsWeight === beforePrefs.sizeFollowsWeight);
  svc.savePrefs({ ...beforePrefs, meeting: false, breaks: true });
  check('能恢复', svc.state().prefs.meeting === false && svc.state().prefs.breaks === true);

  console.log('\n--- 新手引导 ---');
  check('初始未引导', svc.state().onboarded === false);
  const afterMark = svc.markOnboarded();
  check('标记后已引导', afterMark.onboarded === true);
  check('重复标记不报错', svc.markOnboarded().onboarded === true);

  console.log('\n--- 提醒去重 ---');
  check('第一次该提醒', svc.shouldRemind('lunch') === true);
  svc.markReminded('lunch');
  check('记录后不再提醒', svc.shouldRemind('lunch') === false);
  check('别的餐次不受影响', svc.shouldRemind('dinner') === true);

  console.log('\n--- 持久化 ---');
  const reloaded = createHealthService(createStore(dir));
  const s2 = reloaded.state();
  check('重新加载后档案还在', s2.hasProfile === true);
  check('重新加载后记录还在', s2.kcal === s.kcal, `${s2.kcal} vs ${s.kcal}`);
  check('重新加载后提醒状态还在', reloaded.shouldRemind('lunch') === false);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails === 0 ? '\n全部通过 ✅' : `\n${fails} 项未通过 ❌`);
  process.exit(fails === 0 ? 0 : 1);
})().catch((err) => {
  console.error(err);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
  process.exit(1);
});