'use strict';

const { COMBOS, TRAPS } = require('./foods');

// ============================================================================
// 推荐引擎
//
// 三个约束互相打架：热量要贴合预算、蛋白质要够、还要别天天吃同一样。
// 做法是打分 + 每日轮换，不是随机抽 —— 随机抽的结果是"今天火锅明天火锅"。
// ============================================================================

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * 单条组合的得分。
 * @returns {number} 越高越好，负数代表基本不该出现
 */
function scoreCombo(combo, { targetKcal, goal, recentIds = [] }) {
  const target = Math.max(200, targetKcal || 600);

  // 1. 热量贴合度：差得越远扣得越多
  const diff = Math.abs(combo.kcal - target) / target;
  let score = 1 - diff;

  // 2. 明显超标直接压下去（减脂期尤其明显）
  if (combo.kcal > target * 1.3) score -= 0.8;

  // 3. 蛋白质：按"蛋白质供能占比"算，而不是绝对克数。
  //    这样不会把 850kcal 的烤肉排在 450kcal 的鸡胸前面
  const proteinShare = (combo.protein * 4) / combo.kcal;
  if (goal === 'cut') score += proteinShare * 2.2;
  else if (goal === 'gain') score += proteinShare * 1.6;
  else score += proteinShare * 0.8;

  // 4. 最近吃过的降权，避免推荐重复
  if (recentIds.includes(combo.id)) score -= 0.55;

  return score;
}

/**
 * @param {Object} opts
 * @param {string} opts.slot       lunch / dinner / breakfast / snack
 * @param {number} opts.targetKcal 这一顿的预算
 * @param {string} [opts.scene]    场景，不传或 'all' 表示不限
 * @param {string[]} [opts.dislikes] 忌口标签
 * @param {string} [opts.goal]     cut / keep / gain
 * @param {string[]} [opts.recentIds] 最近吃过的 id
 * @param {string} [opts.seed]     轮换种子，通常传日期
 * @param {number} [opts.count]
 */
function rank(list, { targetKcal, goal, recentIds }) {
  const scored = list
    .map((c) => ({ combo: c, score: scoreCombo(c, { targetKcal, goal, recentIds }) }))
    .sort((a, b) => b.score - a.score);

  // 刚吃过的一律排到最后，而不是扣点分。
  // 只扣分的话，两个候选分数挨得近时它照样能被轮换选中 ——
  // 中午刚吃完、晚上又推给你，那"防重复"等于没做。
  const fresh = scored.filter((x) => !recentIds.includes(x.combo.id));
  const stale = scored.filter((x) => recentIds.includes(x.combo.id));
  return fresh.concat(stale).map((x) => x.combo);
}

/**
 * 从前几名里按种子轮换：同一天刷新结果不变，隔天会换。
 *
 * batch 是「换一批」的步进。只有 hash 的话，候选池小时会把相邻两批转到同一个位置
 * （5 个轮换位 → 20% 概率点"换一批"没反应）。加上步进，连续两批必定不同。
 */
function rotate(list, key, count, batch = 0) {
  if (!list.length || count <= 0) return [];
  const head = list.slice(0, Math.max(count + 2, 5));
  const off = (hash(key) + batch) % head.length;
  return head.slice(off).concat(head.slice(0, off)).slice(0, count);
}

function recommend(opts) {
  const {
    slot,
    targetKcal,
    scene,
    dislikes = [],
    goal = 'keep',
    recentIds = [],
    seed = '',
    batch = 0,
    count = 3,
  } = opts;

  const clean = (c) => !(dislikes.length && c.tags.some((t) => dislikes.includes(t)));
  const sameSlot = COMBOS.filter((c) => c.slots.includes(slot));

  const inScene = sameSlot.filter((c) => {
    if (scene && scene !== 'all' && !c.scenes.includes(scene)) return false;
    return clean(c);
  });

  const rankedInScene = rank(inScene, { targetKcal, goal, recentIds });
  let cards = rotate(rankedInScene, `${seed}|${slot}|${scene || 'all'}`, count, batch);

  // 场景筛完不够 3 张，用同餐次的其他场景补上。
  // 用户选了「带饭」不代表只能看带饭的东西 —— 空着比给个别的选择更糟。
  if (cards.length < count) {
    const rest = sameSlot.filter((c) => clean(c) && !inScene.includes(c));
    const rankedRest = rank(rest, { targetKcal, goal, recentIds });
    const more = rotate(rankedRest, `${seed}|${slot}|${scene || 'all'}|fill`, count - cards.length, batch);
    cards = cards.concat(more);
  }

  if (!cards.length) {
    return { cards: [], traps: [], empty: true };
  }

  return {
    cards: cards.map((combo) => ({
      id: combo.id,
      name: combo.name,
      kcal: combo.kcal,
      protein: combo.protein,
      tip: combo.tip,
      scenes: combo.scenes,
      // 不在用户所选场景里，UI 要标出来，不能假装是同一类
      fallback: !!(scene && scene !== 'all' && !combo.scenes.includes(scene)),
    })),
    traps: pickTraps(seed, slot, scene),
    empty: false,
  };
}

function pickTraps(seed, slot, scene) {
  if (slot === 'snack' && scene === 'all') {
    return TRAPS.filter((t) => /奶茶|果汁/.test(t.name)).slice(0, 1);
  }
  const h = hash(`${seed}|trap|${slot}`);
  const a = TRAPS[h % TRAPS.length];
  const b = TRAPS[(h + 3) % TRAPS.length];
  return a === b ? [a] : [a, b];
}

module.exports = { recommend, scoreCombo, hash };