'use strict';

// ============================================================================
// 健康计算（纯函数，无 IO，方便单独验证）
//
// 公式：
//   BMR  = Mifflin-St Jeor（职场人场景最常用的估算式）
//   TDEE = BMR × 活动系数
//   预算 = TDEE × 目标系数，但下限锁死在 BMR×1.1
//          —— 减脂最容易出的问题是把预算压到低于基础代谢，
//             那是在掉肌肉不是掉脂肪，这里直接兜住
// ============================================================================

// 健康区间。注意：这不是"审美区间"，是 WHO 的正常 BMI 范围
(function (global) {
  const HEALTHY_BMI = [18.5, 24];

  // 体型映射的输入区间。比健康区间两侧各放宽一点，
  // 这样 45kg 到 90kg 的人都能落在 0..1 之间有区分度，而不是一头撞死在端点
  const PLUMP_RANGE = [17.5, 26];

  const ACTIVITY_FACTOR = {
    sedentary: 1.2, // 久坐办公室，基本不运动
    light: 1.375, // 每周 1-3 次轻运动
    moderate: 1.55, // 每周 3-5 次
    active: 1.725, // 每周 6-7 次
  };

  const ACTIVITY_LABEL = {
    sedentary: '久坐不动',
    light: '每周动 1-3 次',
    moderate: '每周动 3-5 次',
    active: '几乎天天练',
  };

  const GOAL_FACTOR = { cut: 0.85, keep: 1, gain: 1.1 };

  // 每公斤体重的蛋白质目标（g）。减脂期要更高：热量缺口下蛋白质是保住肌肉的关键。
  // 区间 1.2–2.0 是运动营养学的常见建议，这里取各目标的中间值。
  const PROTEIN_PER_KG = { cut: 1.6, keep: 1.2, gain: 1.8 };
  const GOAL_LABEL = { cut: '减脂', keep: '维持', gain: '增肌' };

  const SLOT_RATIO = { breakfast: 0.25, lunch: 0.4, dinner: 0.3, snack: 0.05 };
  const SLOT_LABEL = { breakfast: '早饭', lunch: '午饭', dinner: '晚饭', snack: '加餐' };

  const SLOT_WINDOWS = [
    { slot: 'breakfast', start: 6.5, end: 10.5 },
    { slot: 'lunch', start: 10.5, end: 14 },
    { slot: 'snack', start: 14, end: 17 },
    { slot: 'dinner', start: 17, end: 22.5 },
  ];

  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function isValidProfile(p) {
    if (!p) return false;
    return (
      Number(p.heightCm) >= 120 &&
      Number(p.heightCm) <= 230 &&
      Number(p.weightKg) >= 30 &&
      Number(p.weightKg) <= 250 &&
      Number(p.age) >= 14 &&
      Number(p.age) <= 90 &&
      (p.sex === 'male' || p.sex === 'female')
    );
  }

  /**
   * 首次使用要填的必填项，缺什么就告诉用户缺什么。
   * 只做"填了没 / 填得对不对"，不做人性化建议——那是推荐引擎的事。
   */
  const REQUIRED = [
    { key: 'sex', label: '性别', ok: (p) => p.sex === 'male' || p.sex === 'female' },
    { key: 'age', label: '年龄', ok: (p) => Number(p.age) >= 14 && Number(p.age) <= 90 },
    { key: 'heightCm', label: '身高', ok: (p) => Number(p.heightCm) >= 120 && Number(p.heightCm) <= 230 },
    { key: 'weightKg', label: '体重', ok: (p) => Number(p.weightKg) >= 30 && Number(p.weightKg) <= 250 },
  ];

  /** 返回还没填好的项，全部填好返回空数组 */
  function missingFields(p) {
    if (!p) return REQUIRED.map((r) => r.label);
    return REQUIRED.filter((r) => !r.ok(p)).map((r) => r.label);
  }

  function bmi(p) {
    if (!p || !p.heightCm || !p.weightKg) return null;
    const m = Number(p.heightCm) / 100;
    return Number(p.weightKg) / (m * m);
  }

  function bmr(p) {
    if (!isValidProfile(p)) return null;
    const base = 10 * p.weightKg + 6.25 * p.heightCm - 5 * p.age;
    return Math.round(base + (p.sex === 'male' ? 5 : -161));
  }

  function tdee(p) {
    const b = bmr(p);
    if (b === null) return null;
    return Math.round(b * (ACTIVITY_FACTOR[p.activity] || 1.2));
  }

  function dailyBudget(p) {
    const t = tdee(p);
    if (t === null) return null;
    const floor = Math.round(bmr(p) * 1.1);
    const target = t * (GOAL_FACTOR[p.goal] || 1);
    return Math.max(floor, Math.round(target));
  }

  /**
   * 体重 → 宠物体型。
   *
   * 只在 PLUMP_RANGE 内部做线性映射，超出就夹住。
   * 不做「越重越胖」的无限放大 —— 那既画不出来也没意义。
   * 具体放大成什么幅度交给美术层（pet-art.js）决定。
   */
  function plumpness(p) {
    const b = bmi(p);
    if (b === null) return 0.55;
    const [lo, hi] = PLUMP_RANGE;
    return clamp((b - lo) / (hi - lo), 0, 1);
  }

  function describeShape(plump) {
    if (plump < 0.25) return '干瘪';
    if (plump < 0.45) return '偏瘦';
    if (plump < 0.7) return '匀称';
    if (plump < 0.88) return '圆润';
    return '膨胀';
  }

  /**
   * 蛋白质目标。只给数字不给目标的话，「48 g」对用户没有任何意义。
   */
  function proteinTarget(p) {
    if (!isValidProfile(p)) return null;
    const per = PROTEIN_PER_KG[p.goal] || 1.2;
    return Math.round(p.weightKg * per);
  }

  function mealTargets(budget) {
    if (budget === null || budget === undefined) return null;
    const out = {};
    for (const [slot, ratio] of Object.entries(SLOT_RATIO)) {
      out[slot] = Math.round(budget * ratio);
    }
    return out;
  }

  function currentSlot(now = new Date()) {
    const h = now.getHours() + now.getMinutes() / 60;
    for (const w of SLOT_WINDOWS) {
      if (h >= w.start && h < w.end) {
        return { slot: w.slot, label: SLOT_LABEL[w.slot], start: w.start, end: w.end };
      }
    }
    // 22:30 之后还在干活的人，仍然需要"今晚吃点什么"的答案，只是要清淡
    if (h >= 22.5 || h < 6.5) {
      return { slot: 'dinner', label: '夜宵', start: 22.5, end: 30, late: true };
    }
    return { slot: 'off', label: '休息', start: 0, end: 24 };
  }

  function todayKey(d = new Date()) {
    // sv-SE 的日期格式刚好是 YYYY-MM-DD，且用本地时区
    return d.toLocaleDateString('sv-SE');
  }

  const api = {
    HEALTHY_BMI,
    PLUMP_RANGE,
    ACTIVITY_FACTOR,
    ACTIVITY_LABEL,
    GOAL_FACTOR,
    GOAL_LABEL,
    PROTEIN_PER_KG,
    SLOT_RATIO,
    SLOT_LABEL,
    SLOT_WINDOWS,
    clamp,
    isValidProfile,
    REQUIRED,
    missingFields,
    bmi,
    bmr,
    tdee,
    dailyBudget,
    plumpness,
    describeShape,
    proteinTarget,
    mealTargets,
    currentSlot,
    todayKey,
  };


  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Health = api;
})(typeof window !== 'undefined' ? window : globalThis);
