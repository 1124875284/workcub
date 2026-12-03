/* global window */
/**
 * 体重趋势计算（纯函数）
 *
 * 为什么必须平滑：
 *   单日体重是噪音。同一顿饭前后的水分、盐分、称重时间，能让读数上下浮动 1-2kg。
 *   拿「今天 68.2 - 昨天 67.5」去判断效果，就是在读随机数。
 *   有意义的是 7 日移动平均之后的斜率，也就是「每周掉多少」。
 *
 * 这个文件同时给 Node（测试）和浏览器（面板）用，所以用 UMD 风格挂全局。
 */
(function (global) {
  'use strict';

  const MA_WINDOW = 7;
  // 估斜率用的回归窗口。这是个真实取舍：
  //   窗口越短越能反映最近变化，但日体重 ±1kg 的噪音会把斜率带偏
  //   （21 天窗口下噪音带来的误差约 ±0.17kg/周，跟要测的实际效果一个量级）
  //  35 天能把误差压到 ±0.07kg/周，代价是改方向后要滞后一两周才反映出来
  const FIT_DAYS = 35;
  const MAX_SPAN_DAYS = 3650;

  function round2(n) {
    return Math.round(n * 100) / 100;
  }

  function toDate(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function dayDiff(from, to) {
    const a = toDate(from).getTime();
    const b = toDate(to).getTime();
    return Math.round((b - a) / 86400000);
  }

  function shiftDate(str, delta) {
    const d = toDate(str);
    d.setDate(d.getDate() + delta);
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  function sortSeries(series) {
    return [...series].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /**
   * 7 日移动平均。窗口内不足 7 条时，用已有的几条平均，不补假数据。
   * @returns {{date:string, kg:number, n:number}[]}
   */
  function movingAverage(series, window = MA_WINDOW) {
    const out = [];
    for (let i = 0; i < series.length; i++) {
      const lo = Math.max(0, i - window + 1);
      const slice = series.slice(lo, i + 1);
      const kg = slice.reduce((s, p) => s + p.kg, 0) / slice.length;
      out.push({ date: series[i].date, kg: round2(kg), n: slice.length });
    }
    return out;
  }

  /** 最小二乘斜率，单位 kg/天。x 用「距首日天数」，避免大时间戳精度问题 */
  function slopePerDay(series) {
    const n = series.length;
    if (n < 3) return null;
    const xs = series.map((p) => dayDiff(series[0].date, p.date));
    const ys = series.map((p) => p.kg);
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) ** 2;
    }
    if (den === 0) return null;
    return num / den;
  }

  /** 身高对应的健康体重区间（BMI 18.5–24），用来做参考而不是评判 */
  function healthyRange(heightCm) {
    if (!heightCm || heightCm < 100) return null;
    const m = heightCm / 100;
    return [round2(18.5 * m * m), round2(24 * m * m)];
  }

  function verdictFor(perWeek, goal, hasEnoughData) {
    if (!hasEnoughData || perWeek === null) {
      return { tone: 'neutral', text: '记录满一周以上才能看出趋势' };
    }
    const r = perWeek;
    const abs = Math.abs(r).toFixed(1);

    if (goal === 'cut') {
      if (r <= -0.9) return { tone: 'warn', text: `每周 ${abs}kg 偏快，容易掉肌肉和水分` };
      if (r <= -0.2) return { tone: 'good', text: `每周 ${abs}kg，这个速度很稳` };
      if (r < 0.2) return { tone: 'neutral', text: '这两周基本持平，想减的话可以再收紧一点' };
      return { tone: 'warn', text: `这两周在往上走（${r > 0 ? '+' : ''}${r.toFixed(1)}kg/周）` };
    }

    if (goal === 'gain') {
      if (r >= 0.5) return { tone: 'warn', text: `每周 ${abs}kg 偏快，多出来的多半是脂肪` };
      if (r >= 0.1) return { tone: 'good', text: `每周 ${abs}kg，增肌节奏合适` };
      if (r > -0.2) return { tone: 'neutral', text: '这两周没长，可以再吃点' };
      return { tone: 'warn', text: `这两周在掉（${r.toFixed(1)}kg/周），可能吃不够` };
    }

    // keep
    if (Math.abs(r) < 0.3) return { tone: 'good', text: `每周波动 ${abs}kg，很稳定` };
    return {
      tone: 'neutral',
      text: r > 0 ? `这两周涨了 ${(r * 2).toFixed(1)}kg` : `这两周掉了 ${(Math.abs(r) * 2).toFixed(1)}kg`,
    };
  }

  /**
   * 生成某个时间窗口的趋势数据。
   * @param {{date:string, kg:number}[]} series 全部记录（乱序也行）
   * @param {{days?:number, goal?:string, heightCm?:number, now?:string}} opts
   */
  function weightStats(series, opts = {}) {
    const days = Math.max(1, Math.min(MAX_SPAN_DAYS, opts.days || 30));
    const goal = opts.goal || 'keep';
    const sorted = sortSeries(series || []);

    const base = {
      empty: sorted.length === 0,
      days,
      goal,
      healthy: healthyRange(opts.heightCm),
      totalCount: sorted.length,
    };

    if (!sorted.length) {
      return { ...base, points: [], ma: [], current: null, delta: null, perWeek: null, spanDays: 0, verdict: verdictFor(null, goal, false) };
    }

    const lastDate = sorted[sorted.length - 1].date;
    const cutoff = shiftDate(lastDate, -(days - 1));
    const points = sorted.filter((p) => p.date >= cutoff);
    const maAll = movingAverage(sorted, MA_WINDOW);
    const ma = maAll.filter((p) => p.date >= cutoff);

    const spanDays = points.length >= 2 ? dayDiff(points[0].date, lastDate) : 0;
    const delta = ma.length >= 2 && spanDays >= 1 ? round2(ma[ma.length - 1].kg - ma[0].kg) : null;

    // 斜率用「原始读数」做最小二乘。
    //
    // 为什么不拿移动平均去回归：重叠的滑动平均残差高度自相关，
    // 回归会低估误差、把方差放大。移动平均只负责画图，不负责估计。
    const fitFrom = shiftDate(lastDate, -(FIT_DAYS - 1));
    const fitPoints = sorted.filter((p) => p.date >= fitFrom);

    // 不足一周就别外推成"每周掉多少"。
    // 3 个点、跨 2 天，回归能算出 -2.1kg/周这种数字 —— 那是水的波动，
    // 报出去只会吓到用户，正是"假精确"该防的地方。
    const enoughForRate = spanDays >= 7 && fitPoints.length >= 4;
    const slope = enoughForRate ? slopePerDay(fitPoints) : null;
    const perWeek = slope === null ? null : round2(slope * 7);

    return {
      ...base,
      points,
      ma,
      current: round2(sorted[sorted.length - 1].kg),
      firstEver: round2(sorted[0].kg),
      delta,
      perWeek,
      spanDays,
      windowCount: points.length,
      verdict: verdictFor(perWeek, goal, enoughForRate),
    };
  }

  /** { 'YYYY-MM-DD': 68.2 } → [{date, kg}] */
  function toSeries(weightsObj) {
    return Object.entries(weightsObj || {})
      .map(([date, kg]) => ({ date, kg: Number(kg) }))
      .filter((p) => Number.isFinite(p.kg));
  }

  const api = {
    movingAverage,
    weightStats,
    healthyRange,
    slopePerDay,
    verdictFor,
    sortSeries,
    toSeries,
    dayDiff,
    shiftDate,
    MA_WINDOW,
    FIT_DAYS,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.WeightMath = api;
})(typeof window !== 'undefined' ? window : globalThis);