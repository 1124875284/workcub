'use strict';

const H = require('./shared/health');
const { recommend } = require('./shared/recommend');
const { COMBO_BY_ID } = require('./shared/foods');

// ============================================================================
// 健康服务层：会话状态 + 打卡，全部基于一个 store。
// 故意不碰 Electron API，这样可以用纯 Node 跑集成测试（scripts/e2e.js）。
// ============================================================================

function createHealthService(store) {
  function state() {
    const st = store.get();
    const p = st.profile;
    const valid = H.isValidProfile(p);
    const key = H.todayKey();
    const entries = st.logs[key] || [];
    const kcal = entries.reduce((s, e) => s + (e.kcal || 0), 0);
    const protein = entries.reduce((s, e) => s + (e.protein || 0), 0);
    const budget = valid ? H.dailyBudget(p) : null;
    const plump = valid && st.prefs.sizeFollowsWeight ? H.plumpness(p) : 0.55;

    return {
      hasProfile: valid,
      profile: p,
      prefs: st.prefs,
      date: key,
      entries,
      kcal,
      protein,
      proteinTarget: valid ? H.proteinTarget(p) : null,
      budget,
      remaining: budget === null ? null : Math.max(0, budget - kcal),
      over: budget !== null && kcal > budget,
      meals: budget === null ? null : H.mealTargets(budget),
      plump: Math.round(plump * 1000) / 1000,
      shape: H.describeShape(plump),
      bmi: valid ? Math.round(H.bmi(p) * 10) / 10 : null,
      bmr: valid ? H.bmr(p) : null,
      tdee: valid ? H.tdee(p) : null,
      goalLabel: valid ? H.GOAL_LABEL[p.goal] : null,
      activityLabel: valid ? H.ACTIVITY_LABEL[p.activity] : null,
      weights: st.weights || {},
      pending: st.pending[H.todayKey()] || [],
      onboarded: !!st.onboarded,
      slot: H.currentSlot(),
    };
  }

  /** 最近几天吃过的东西，用于避免推荐重复 */
  function recentComboIds(limit = 6) {
    const st = store.get();
    const days = Object.keys(st.logs).sort().reverse().slice(0, 3);
    const ids = [];
    for (const d of days) {
      for (const e of st.logs[d]) {
        if (e.comboId && !ids.includes(e.comboId)) ids.push(e.comboId);
      }
    }
    return ids.slice(0, limit);
  }

  function recommendFor(slot, scene, seed) {
    const s = state();
    const target = s.meals ? s.meals[slot] : 600;
    // 「换一批」的种子形如 `2026-12-03#2`：把序号取出来当轮换步进。
    // 只靠 hash 的话候选池小的时候相邻两批会撞到同一组，用户点了像没反应。
    const m = seed ? /#(\d+)$/.exec(seed) : null;
    const batch = m ? Number(m[1]) : 0;
    const seedKey = seed ? seed.replace(/#\d+$/, '') : s.date;
    const res = recommend({
      slot,
      targetKcal: target,
      scene,
      dislikes: s.prefs.dislikes || [],
      goal: (s.profile && s.profile.goal) || 'keep',
      recentIds: recentComboIds(),
      // 默认用日期做种：当天结果稳定。点「换一批」时传新种子重掷。
      seed: seedKey,
      batch,
      count: 3,
    });
    return {
      ...res,
      slot,
      slotLabel: H.SLOT_LABEL[slot] || '一餐',
      targetKcal: target,
      remaining: s.remaining,
    };
  }

  function saveProfile(profile) {
    if (!H.isValidProfile(profile)) {
      return { ok: false, error: '身高、体重、年龄填得不太对，检查一下' };
    }
    const kg = Math.round(Number(profile.weightKg) * 10) / 10;
    const patch = {
      profile: { ...profile, weightKg: kg },
      // 改档案时顺手记一条今天的体重，用户不用再单独记一次
      weights: { [H.todayKey()]: kg },
    };
    // 忌口在档案里填，但推荐引擎读的是偏好。两处各存一份迟早会打架，
    // 这里把档案里的忌口同步过去，保证「填了忌口就真的不推」。
    if (Array.isArray(profile.dislikes)) {
      patch.prefs = { ...store.get().prefs, dislikes: profile.dislikes.slice() };
    }
    store.set(patch);
    return { ok: true, state: state() };
  }

  /** 单独记体重：同时更新档案里的当前体重，保证体型和曲线不会打架 */
  function logWeight(kg) {
    const n = Math.round(Number(kg) * 10) / 10;
    if (!Number.isFinite(n) || n < 30 || n > 250) {
      return { ok: false, error: '体重填得不太对，检查一下' };
    }
    const st = store.get();
    const patch = { weights: { [H.todayKey()]: n } };
    if (st.profile) patch.profile = { ...st.profile, weightKg: n };
    store.set(patch);
    return { ok: true, state: state() };
  }

  function savePrefs(prefs) {
    store.set({ prefs: { ...prefs } });
    return state();
  }

  function log({ comboId, slot, custom }) {
    let combo;
    if (custom) {
      // 库外食物：用户只知道"大概多少"，所以这里只做粗校验，
      // 蛋白质按 20% 供能估算（4kcal/g），标成估算值而不是假精确
      const kcal = Math.round(Number(custom.kcal));
      if (!Number.isFinite(kcal) || kcal < 30 || kcal > 3000) {
        return { ok: false, error: '热量填得不太对，30–3000 之间' };
      }
      combo = {
        id: 'custom',
        name: String(custom.name || '').trim().slice(0, 24) || '别的',
        kcal,
        protein: Math.round(kcal * 0.05),
        estimated: true,
      };
    } else {
      combo = COMBO_BY_ID.get(comboId);
      if (!combo) return { ok: false, error: '找不到这个食物' };
    }

    const key = H.todayKey();
    const list = store.get().logs[key] || [];
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      comboId: combo.id || 'custom',
      name: combo.name,
      kcal: combo.kcal,
      protein: combo.protein || 0,
      slot: slot || H.currentSlot().slot,
      estimated: !!combo.estimated,
      at: new Date().toISOString(),
    };
    store.set({ logs: { [key]: [...list, entry] } });
    return { ok: true, entry, state: state() };
  }

  function unlog(id) {
    const key = H.todayKey();
    const list = (store.get().logs[key] || []).filter((e) => e.id !== id);
    store.set({ logs: { [key]: list } });
    return state();
  }

  /** 记一条未读提醒。气泡会消失，但这条不会 —— 用户离开工位回来还能看见。 */
  function pushReminder(slot) {
    const key = H.todayKey();
    const list = store.get().pending[key] || [];
    if (list.some((p) => p.slot === slot)) return list;
    const next = [...list, { slot, at: new Date().toISOString() }];
    // 只留当天，别让 pending 无限长
    store.set({ pending: { [key]: next } });
    return next;
  }

  function pending() {
    return store.get().pending[H.todayKey()] || [];
  }

  /** 用户打开面板就算"看到了"，清掉未读 */
  function clearPending() {
    const key = H.todayKey();
    if ((store.get().pending[key] || []).length) store.set({ pending: { [key]: [] } });
    return state();
  }

  function markOnboarded() {
    if (!store.get().onboarded) store.set({ onboarded: true });
    return state();
  }

  /** 提醒去重：同一个餐次一天只提醒一次 */
  function shouldRemind(slot) {
    const key = H.todayKey();
    return !(store.get().reminders[key] || []).includes(slot);
  }

  function markReminded(slot) {
    const key = H.todayKey();
    const done = store.get().reminders[key] || [];
    if (!done.includes(slot)) store.set({ reminders: { [key]: [...done, slot] } });
  }

  return {
    state,
    recommendFor,
    saveProfile,
    savePrefs,
    log,
    unlog,
    logWeight,
    pushReminder,
    pending,
    clearPending,
    markOnboarded,
    shouldRemind,
    markReminded,
    recentComboIds,
  };
}

module.exports = { createHealthService };