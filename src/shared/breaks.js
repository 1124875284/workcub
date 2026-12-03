'use strict';

// ============================================================================
// 起身 / 喝水提醒的计时逻辑
//
// 全部是纯函数，因为这里最容易出"看起来很合理但其实错了"的 bug：
// 开会时在计时、锁屏了还在计时、午休被打断。
// ============================================================================

const MIN = 60 * 1000;

/** 静默时段：午休和下班后不打扰（分钟数，左闭右开） */
const DEFAULT_QUIET = [
  { from: 12 * 60, to: 13 * 60 + 30 },
  { from: 19 * 60, to: 24 * 60 },
];

/** 空闲超过这么久，就当人不在工位，不计入"坐着" */
const IDLE_RESET_SEC = 120;

/** 两条提醒会落在这么近的窗口里，就合成一条发，别连着响两次 */
const MERGE_WINDOW_MS = 8 * MIN;

function minutesOfDay(d) {
  return d.getHours() * 60 + d.getMinutes();
}

function inQuiet(d, quiet = DEFAULT_QUIET) {
  const m = minutesOfDay(d);
  return quiet.some((r) => m >= r.from && m < r.to);
}

/**
 * 连续几次没理，就把间隔拉长。
 * 提醒最常见的死法不是被关掉，是被无视 —— 那还不如自己先退一步。
 */
function scaledLimit(baseMs, ignoredStreak) {
  const k = Math.max(0, Math.min(ignoredStreak, 4));
  return Math.round(baseMs * (1 + 0.25 * k));
}

function dayKeyOf(d) {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function createBreakTracker(opts = {}) {
  const standLimit = opts.standLimitMs ?? 50 * MIN;
  const waterLimit = opts.waterLimitMs ?? 90 * MIN;
  const maxStand = opts.maxStandPerDay ?? 6;
  const maxWater = opts.maxWaterPerDay ?? 4;
  const quiet = opts.quiet ?? DEFAULT_QUIET;

  let standMs = 0;
  let waterMs = 0;
  let standCount = 0;
  let waterCount = 0;
  let ignored = 0;
  let day = '';

  return {
    /**
     * @param {number} deltaMs 距离上次 tick 的真实时长
     * @param {Date} at 当前时间
     * @param {number} idleSec 系统空闲秒数（powerMonitor.getSystemIdleTime）
     * @returns {{kinds: string[], merged: boolean}|null} 该提醒就返回，否则 null
     */
    tick(deltaMs, at, idleSec) {
      const k = dayKeyOf(at);
      if (k !== day) {
        day = k;
        standMs = waterMs = 0;
        standCount = waterCount = 0;
        ignored = 0;
      }

      // 午休 / 下班后：完全不累计，回来也不会立刻炸一条
      if (inQuiet(at, quiet)) return null;
      // 人不在（开会、走开、锁屏）：不计时
      if (idleSec >= IDLE_RESET_SEC) return null;

      standMs += deltaMs;
      waterMs += deltaMs;

      const standCap = standCount < maxStand;
      const waterCap = waterCount < maxWater;
      const standLimitNow = scaledLimit(standLimit, ignored);
      const waterLimitNow = scaledLimit(waterLimit, ignored);
      const standDue = standCap && standMs >= standLimitNow;
      const waterDue = waterCap && waterMs >= waterLimitNow;
      if (!standDue && !waterDue) return null;

      // 反正要发一条了，把 8 分钟内也会到点的那个并进来，
      // 免得站起来之后 5 分钟又提醒你喝水。
      const kinds = [];
      if (standDue || (standCap && standMs + MERGE_WINDOW_MS >= standLimitNow)) {
        kinds.push('stand');
        standCount += 1;
        standMs = 0;
      }
      if (waterDue || (waterCap && waterMs + MERGE_WINDOW_MS >= waterLimitNow)) {
        kinds.push('water');
        waterCount += 1;
        waterMs = 0;
      }

      if (!kinds.length) return null;
      return { kinds, merged: kinds.length > 1 };
    },

    /** 用户有反应了（打开面板、摸头），清零"没理"计数 */
    acknowledge() {
      ignored = 0;
    },

    /** 提醒发出去了但用户没动静，累计一次 */
    ignore() {
      ignored += 1;
    },

    stats() {
      return { standMs, waterMs, standCount, waterCount, ignored, day };
    },
  };
}

module.exports = {
  createBreakTracker,
  inQuiet,
  scaledLimit,
  minutesOfDay,
  DEFAULT_QUIET,
  IDLE_RESET_SEC,
  MERGE_WINDOW_MS,
  MIN,
};