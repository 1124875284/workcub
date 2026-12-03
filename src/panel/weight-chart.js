/* global window, WeightMath */
/**
 * 体重折线图（浏览器端）
 * 输出纯 SVG：点 = 每天实际称的，线 = 7 日移动平均。
 * 刻度用自适应小数位，因为体重区间往往只有 1-2kg，固定刻度会全挤在一条线上。
 */
(function (global) {
  'use strict';

  const ACCENT = '#8b6fe8';
  const GRID = '#eee8fa';
  const MUTED = '#9a91ad';

  const W = 460;
  const H = 190;
  const PAD = { l: 38, r: 14, t: 14, b: 24 };

  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function fmtDate(date) {
    const [, m, d] = date.split('-');
    return `${Number(m)}/${Number(d)}`;
  }

  function emptyState(count) {
    const div = document.createElement('div');
    div.className = 'empty';
    div.textContent = count
      ? '已记 1 次。再称一次就能看出变化了。'
      : '还没有体重记录。称一次，从这里开始记。';
    return div;
  }

  function build(stats) {
    const pts = stats.points;
    const ma = stats.ma && stats.ma.length ? stats.ma : pts;

    const plotW = W - PAD.l - PAD.r;
    const plotH = H - PAD.t - PAD.b;

    // ---- X：按天数映射，不是按索引。有记录空档时该留白，不能假装连续
    const lastDate = pts[pts.length - 1].date;
    const firstDate = pts[0].date;
    const spanDays = Math.max(0, WeightMath.dayDiff(firstDate, lastDate));
    const x = (date) => {
      if (spanDays === 0) return PAD.l + plotW / 2;
      return PAD.l + (WeightMath.dayDiff(firstDate, date) / spanDays) * plotW;
    };

    // ---- Y：数值区间常常只有 1-2kg，所以最少撑开 2kg，避免把噪音放大成山
    const values = pts.concat(ma).map((p) => p.kg);
    let vMin = Math.min(...values);
    let vMax = Math.max(...values);
    const rawSpan = vMax - vMin;
    if (rawSpan < 2) {
      const mid = (vMin + vMax) / 2;
      vMin = mid - 1;
      vMax = mid + 1;
    } else {
      const p = rawSpan * 0.18;
      vMin -= p;
      vMax += p;
    }
    const decimals = vMax - vMin < 3 ? 1 : 0;
    const y = (v) => PAD.t + ((vMax - v) / (vMax - vMin)) * plotH;

    // ---- 网格
    const ticks = [vMax, (vMax + vMin) / 2, vMin];
    const grid = ticks
      .map(
        (v) => `
      <line x1="${PAD.l}" y1="${y(v).toFixed(1)}" x2="${W - PAD.r}" y2="${y(v).toFixed(1)}"
            stroke="${GRID}" stroke-width="1" />
      <text x="${PAD.l - 8}" y="${(y(v) + 3.5).toFixed(1)}" text-anchor="end"
            font-size="10" fill="${MUTED}">${v.toFixed(decimals)}</text>`
      )
      .join('');

    // ---- 趋势线：只有一条线是不存在的，单点时不画
    let trend = '';
    let area = '';
    if (ma.length >= 2) {
      const d = ma.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.date).toFixed(1)},${y(p.kg).toFixed(1)}`).join(' ');
      area = `<path d="${d} L${x(ma[ma.length - 1].date).toFixed(1)},${(PAD.t + plotH).toFixed(1)} L${x(
        ma[0].date
      ).toFixed(1)},${(PAD.t + plotH).toFixed(1)} Z" fill="url(#wg)" />`;
      trend = `<path d="${d}" fill="none" stroke="${ACCENT}" stroke-width="2.4"
                     stroke-linecap="round" stroke-linejoin="round" />`;
    }

    // ---- 每天的真实读数
    const dots = pts
      .map(
        (p) =>
          `<circle cx="${x(p.date).toFixed(1)}" cy="${y(p.kg).toFixed(1)}" r="${pts.length > 60 ? 1.8 : 2.7}"
                   fill="${ACCENT}" fill-opacity="0.42" />`
      )
      .join('');

    // ---- 最新一个点高亮
    const last = pts[pts.length - 1];
    const lastDot = `
      <circle cx="${x(last.date).toFixed(1)}" cy="${y(last.kg).toFixed(1)}" r="5" fill="#fff" />
      <circle cx="${x(last.date).toFixed(1)}" cy="${y(last.kg).toFixed(1)}" r="3.4" fill="${ACCENT}" />`;

    // ---- X 轴标签
    const xs = [firstDate, pts[Math.floor((pts.length - 1) / 2)].date, lastDate];
    const xLabels = [...new Set(xs)]
      .map(
        (dt, i, arr) =>
          `<text x="${x(dt).toFixed(1)}" y="${H - 6}" text-anchor="${
            arr.length === 1 ? 'middle' : i === 0 ? 'start' : i === arr.length - 1 ? 'end' : 'middle'
          }" font-size="10" fill="${MUTED}">${fmtDate(dt)}</text>`
      )
      .join('');

    return `<svg viewBox="0 0 ${W} ${H}" class="wchart" role="img"
      aria-label="体重折线图，${pts.length} 个记录点">
      <defs>
        <linearGradient id="wg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${ACCENT}" stop-opacity="0.18" />
          <stop offset="100%" stop-color="${ACCENT}" stop-opacity="0" />
        </linearGradient>
      </defs>
      ${grid}
      ${area}
      ${trend}
      ${dots}
      ${lastDot}
      ${xLabels}
    </svg>`;
  }

  function render(host, stats) {
    if (!host) return;
    const n = stats && stats.points ? stats.points.length : 0;
    // 一个点画不出趋势，与其画条空网格不如把话说明白
    if (!stats || stats.empty || n < 2) {
      host.innerHTML = '';
      host.appendChild(emptyState(n));
      return;
    }
    host.innerHTML = build(stats);
  }

  global.WeightChart = { render };
})(typeof window !== 'undefined' ? window : globalThis);