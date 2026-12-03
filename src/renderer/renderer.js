'use strict';

// ============================================================================
// 宠物渲染层
// - 美术在 shared/pet-art.js，体型由 plump 参数控制（体重 → 体型）
// - 每 100ms 把画面 alpha 掩码推给主进程，由主进程做"能不能点"的判定
// - 空闲时降到 12fps，交互时 60fps
// ============================================================================

const canvas = document.getElementById('pet');
const ctx = canvas.getContext('2d', { alpha: true });

const MASK_RES = 64;
const maskCanvas = document.createElement('canvas');
maskCanvas.width = maskCanvas.height = MASK_RES;
const maskCtx = maskCanvas.getContext('2d', { willReadFrequently: true });

let W = 340;
let H = 400;
let dpr = 1;

let hover = false;
let dragging = false;
let squish = 0; // 0..1，按下时的挤压量，指数衰减
let sleeping = false;
let gaze = { x: 0, y: 0 };
let blinkStart = -1;
let nextBlinkAt = 1500;
let speech = null;
// 角标：未读提醒（数字）/ 新手引导（点我）。二选一，提醒优先。
let badge = { onboard: false, pending: 0, meeting: false };
let petName = ''; // 小帅 / 小美，没档案时为空

let plump = 0.55; // 当前绘制用的体型
let plumpTarget = 0.55; // 从主进程收到的目标体型，平滑过去
let hasProfile = false;
let remaining = null;
let overBudget = false;
// 悬停状态卡用的
let budget = null;
let kcal = null;
let protein = null;
let proteinTarget = null;
let lastLogAt = null;
let hoverStart = 0;
let hoverCardDrawn = false;

// 表情优先级：临时情绪 > 睡觉 > 超支 > 待机
let moodOverride = null; // { mood, until }

function currentMood(now) {
  if (moodOverride && now < moodOverride.until) return moodOverride.mood;
  moodOverride = null;
  if (sleeping) return 'sleep';
  if (overBudget) return 'stuffed';
  return 'idle';
}

function setMood(mood, ms) {
  moodOverride = { mood, until: performance.now() + ms };
}

// 台词在 shared/voice.js（规则和测试都在那边）
const { LINES, LINES_OVER, LINES_GOOD, LINES_PAT, pickLine } = window.Voice;
let lastLine = '';

// ---------------------------------------------------------------- 尺寸

function resize() {
  dpr = window.devicePixelRatio || 1;
  W = canvas.clientWidth || 340;
  H = canvas.clientHeight || 400;
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
}

window.addEventListener('resize', resize);

// ---------------------------------------------------------------- 眨眼

// 眨眼必须按时间算，不能按帧累加：
// 空闲时只有 12fps，按帧累加的话一次眨眼会被拉成 0.9 秒，看起来像在打瞌睡
const BLINK_MS = 170;

function blinkFactor(ts) {
  if (blinkStart < 0) {
    if (ts < nextBlinkAt) return 1;
    blinkStart = ts;
  }
  const p = (ts - blinkStart) / BLINK_MS;
  if (p >= 1) {
    blinkStart = -1;
    nextBlinkAt = ts + 2200 + Math.random() * 3800;
    return 1;
  }
  return Math.max(0.08, 1 - Math.sin(p * Math.PI));
}

// ---------------------------------------------------------------- 气泡

/**
 * 宠物头上的角标。
 *
 * 提醒气泡 6 秒就消失，人不在工位就会整个错过 —— 所以气泡之外还要一个
 * 不会自己消失的标记，等用户真正打开面板再清掉。
 */
// ---------------------------------------------------------------- 状态卡
//
// 最高频的问题是「我今天还能吃多少」，而这个答案原来锁在一个 520×740 的
// 面板里。悬停 600ms 就能看到，零点击。

const HOVER_DELAY_MS = 600;
const UI_FONT = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';

function timeAgo(iso) {
  if (!iso) return null;
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!isFinite(mins) || mins < 0) return null;
  if (mins < 1) return '刚刚';
  if (mins < 60) return `${mins} 分钟前`;
  const h = Math.round(mins / 60);
  return h < 24 ? `${h} 小时前` : '更早';
}

function drawStatusCard(ts) {
  hoverCardDrawn = false;
  if (!hoverStart || dragging || sleeping || speech) return;
  const age = ts - hoverStart;
  if (age < HOVER_DELAY_MS) return;

  const cw = 244;
  const ch = hasProfile ? 88 : 56;
  const cx = W / 2 - cw / 2;
  const cy = 6;
  const k = Math.min(1, (age - HOVER_DELAY_MS) / 160); // 出场淡入

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = k;
  ctx.translate(0, (1 - k) * -6);

  // 和右键菜单用同一套视觉：白底、14 圆角、淡淡的紫色投影
  ctx.shadowColor = 'rgba(52,34,100,0.16)';
  ctx.shadowBlur = 16;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = 'rgba(255,255,255,0.99)';
  ctx.strokeStyle = overBudget ? 'rgba(196,88,68,0.34)' : 'rgba(120,100,180,0.20)';
  ctx.lineWidth = 1.5;
  roundRect(cx, cy, cw, ch, 14);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.stroke();

  const left = cx + 14;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  if (!hasProfile) {
    ctx.fillStyle = '#4A3A6E';
    ctx.font = `600 13px ${UI_FONT}`;
    ctx.fillText('填个档案，就能开始记账', left, cy + ch / 2);
    ctx.restore();
    hoverCardDrawn = true;
    return;
  }

  ctx.fillStyle = '#3A3050';
  ctx.font = `700 13px ${UI_FONT}`;
  ctx.fillText(`今日 ${kcal} / ${budget} kcal`, left, cy + 24);

  ctx.textAlign = 'right';
  ctx.fillStyle = overBudget ? '#C05A48' : '#8B84A0';
  ctx.font = `600 11.5px ${UI_FONT}`;
  ctx.fillText(overBudget ? `超了 ${Math.abs(remaining)}` : `还剩 ${remaining}`, cx + cw - 14, cy + 24);

  // 进度条：面板里是圆环，小卡里用横条，同一个信息两种尺寸
  const bw = cw - 28;
  const ratio = budget ? Math.min(1, kcal / budget) : 0;
  ctx.fillStyle = 'rgba(140,124,190,0.16)';
  roundRect(left, cy + 37, bw, 5, 2.5);
  ctx.fill();
  if (ratio > 0) {
    ctx.fillStyle = overBudget ? '#D0654F' : '#8B6FE8';
    roundRect(left, cy + 37, Math.max(5, bw * ratio), 5, 2.5);
    ctx.fill();
  }

  ctx.textAlign = 'left';
  ctx.fillStyle = '#6C6480';
  ctx.font = `500 11.5px ${UI_FONT}`;
  ctx.fillText(proteinTarget ? `蛋白 ${protein} / ${proteinTarget} g` : `蛋白 ${protein} g`, left, cy + 58);

  const ago = timeAgo(lastLogAt);
  ctx.fillStyle = '#9A94AB';
  ctx.font = `500 11px ${UI_FONT}`;
  ctx.fillText(ago ? `上次记录 ${ago}` : '今天还没记', left, cy + 76);

  ctx.restore();
  hoverCardDrawn = true;
}

function drawBadge(ts) {
  // 会议模式：左边挂一个"静音中"的标，右边照常显示未读
  if (badge.meeting) {
    const mx = W / 2 - 78;
    const my = H * 0.245;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = `600 12px ${UI_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const label = '会议';
    const bw = ctx.measureText(label).width + 22;
    const bh = 28;
    ctx.shadowColor = 'rgba(52,34,100,0.18)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = 'rgba(255,255,255,0.98)';
    ctx.strokeStyle = 'rgba(120,100,180,0.24)';
    ctx.lineWidth = 1.5;
    roundRect(mx - bw / 2, my - bh / 2, bw, bh, 14);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.stroke();
    ctx.fillStyle = '#71707E';
    ctx.fillText(label, mx, my + 1);
    ctx.restore();
  }

  if (!badge.onboard && badge.pending <= 0) return;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 位置在耳朵右上方：压住耳尖看起来像"贴在耳朵上"，抬高一点才像通知角标
  const cx = W / 2 + 78;
  const cy = H * 0.245;

  if (badge.pending > 0) {
    // 呼吸光圈：吸引注意但不闪，一直闪会让人想关掉它
    const pulse = (Math.sin(ts / 620) + 1) / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 12 + pulse * 6, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(240,134,60,${0.2 * (1 - pulse)})`;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, 12, 0, Math.PI * 2);
    ctx.fillStyle = '#F0863C';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#fff';
    ctx.font = '700 12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.min(9, badge.pending)), cx, cy + 0.5);
  } else if (badge.onboard && !badge.meeting) {
    const bob = Math.sin(ts / 420) * 3;
    ctx.font = '600 13px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const label = '点我';
    const bw = ctx.measureText(label).width + 24;
    const bh = 30;
    const bx = cx - bw / 2;
    const by = cy - bh / 2 + bob;

    ctx.shadowColor = 'rgba(52,34,100,0.18)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = 'rgba(255,255,255,0.98)';
    ctx.strokeStyle = 'rgba(139,111,232,0.55)';
    ctx.lineWidth = 1.5;
    roundRect(bx, by, bw, bh, 15);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.stroke();

    ctx.fillStyle = '#6b4fd0';
    ctx.fillText(label, cx, by + bh / 2 + 1);
  }

  ctx.restore();
}

function drawBubble(ts) {
  if (!speech) return;
  if (ts > speech.until) {
    speech = null;
    return;
  }
  const alpha = Math.min(1, (speech.until - ts) / 260);
  // 句子里已经带了名字（"小帅盯着你的水杯呢"），就不再顶一个名字标签，
  // 否则同一句话说两遍名字，像复读。
  const named = !!petName && !speech.text.includes(petName);

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.globalAlpha = alpha;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  ctx.font = `600 13.5px ${UI_FONT}`;
  const maxW = W - 24;
  const tw = Math.min(maxW - 26, ctx.measureText(speech.text).width);

  // 名字占一行，气泡就得长高一点；没有名字时保持单行
  const lineH = 19;
  const bh = named ? 54 : 38;
  const bw = Math.max(tw + 28, named ? ctx.measureText(petName).width + 46 : 0);
  const bx = W / 2 - bw / 2;
  const by = H * 0.055;

  ctx.shadowColor = 'rgba(52,34,100,0.16)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 4;

  // 尾巴先画，和圆角矩形连成一体，免得接缝处露出底下的描边
  ctx.beginPath();
  ctx.moveTo(W / 2 - 7, by + bh - 1);
  ctx.lineTo(W / 2, by + bh + 9);
  ctx.lineTo(W / 2 + 7, by + bh - 1);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,0.99)';
  ctx.fill();

  ctx.fillStyle = 'rgba(255,255,255,0.99)';
  ctx.strokeStyle = 'rgba(120,100,180,0.20)';
  ctx.lineWidth = 1.5;
  roundRect(bx, by, bw, bh, 14);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;
  ctx.stroke();

  // 只描尾巴两侧，横边不描（否则会在气泡底部划一道线）
  ctx.beginPath();
  ctx.moveTo(W / 2 - 7, by + bh - 1.5);
  ctx.lineTo(W / 2, by + bh + 9);
  ctx.lineTo(W / 2 + 7, by + bh - 1.5);
  ctx.strokeStyle = 'rgba(120,100,180,0.20)';
  ctx.stroke();

  if (named) {
    ctx.textAlign = 'left';
    ctx.fillStyle = '#7B5FDC';
    ctx.font = `700 10.5px ${UI_FONT}`;
    ctx.fillText(petName, bx + 14, by + 15);
    ctx.textAlign = 'center';
  }

  ctx.fillStyle = overBudget ? '#B4402F' : '#4A3A6E';
  ctx.font = `600 13.5px ${UI_FONT}`;
  ctx.fillText(speech.text, W / 2, by + (named ? 35 : bh / 2 + 1));
  ctx.restore();
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ---------------------------------------------------------------- alpha 掩码

let lastMaskPush = 0;
function pushMask(ts, force) {
  if (!force && ts - lastMaskPush < 100) return;
  lastMaskPush = ts;
  maskCtx.clearRect(0, 0, MASK_RES, MASK_RES);
  maskCtx.drawImage(canvas, 0, 0, MASK_RES, MASK_RES);
  const data = maskCtx.getImageData(0, 0, MASK_RES, MASK_RES).data;
  const out = new Uint8Array(MASK_RES * MASK_RES);
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3];
  window.pet.sendMask(out);
}

// ---------------------------------------------------------------- 主循环

let lastDraw = 0;
function loop(ts) {
  requestAnimationFrame(loop);

  // 体型平滑过渡：体重一改，宠物会"长"一点而不是瞬移
  if (Math.abs(plumpTarget - plump) > 0.001) {
    plump += (plumpTarget - plump) * 0.08;
  } else {
    plump = plumpTarget;
  }

  squish *= 0.88;
  if (squish < 0.002) squish = 0;

  const busy = hover || dragging || squish > 0.002 || speech !== null || blinkStart >= 0 || moodOverride;
  const interval = busy ? 1000 / 60 : 1000 / 12;
  if (ts - lastDraw < interval) return;
  lastDraw = ts;

  PetArt.draw(ctx, {
    w: W,
    h: H,
    dpr,
    t: ts,
    plump,
    squish,
    mood: currentMood(ts),
    gaze,
    blink: blinkFactor(ts),
  });
  drawStatusCard(ts);
  drawBadge(ts);
  drawBubble(ts);
  pushMask(ts, false);
}

// ---------------------------------------------------------------- 交互

window.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  dragging = true;
  hoverStart = 0; // 按下去就把状态卡收起来
  squish = 1;
  document.body.classList.add('grabbing');
  window.pet.dragStart();

  if (Math.random() < 0.4) {
    let pool = LINES;
    if (hasProfile && overBudget) pool = LINES_OVER;
    else if (hasProfile && remaining !== null && remaining > 400) pool = LINES_GOOD;
    let text = pickLine(pool, lastLine);
    if (hasProfile && remaining !== null && Math.random() < 0.35) {
      text = overBudget ? `今天超了 ${Math.abs(remaining)} kcal` : `今天还剩 ${remaining} kcal`;
    }
    lastLine = text;
    speech = { text, until: performance.now() + 2400 };
    setMood(overBudget ? 'stuffed' : 'happy', 1000);
  }
});

window.addEventListener('pointerup', () => {
  if (!dragging) return;
  dragging = false;
  document.body.classList.remove('grabbing');
  window.pet.dragEnd();
});

// 单击/双击由主进程判定（见 main.js handlePetClick），这里只负责响应
window.pet.onBadge((b) => {
  badge = { onboard: !!b.onboard, pending: Math.max(0, b.pending | 0), meeting: !!b.meeting };
});

// 按住不动 500ms（判定在主进程，那里知道是不是在拖动）
window.pet.onPat(() => {
  if (sleeping) return;
  setMood('happy', 1400);
  lastLine = pickLine(LINES_PAT, lastLine);
  speech = { text: lastLine, until: performance.now() + 1800 };
});

window.pet.onSleepToggle(() => {
  sleeping = !sleeping;
  speech = { text: sleeping ? '我先睡了…' : '醒啦！', until: performance.now() + 1800 };
});

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.pet.openMenu();
});

window.addEventListener('pointerenter', () => {
  hover = true;
  if (!hoverStart) hoverStart = performance.now();
});
window.addEventListener('pointerleave', () => {
  hover = false;
  hoverStart = 0;
});

window.pet.onCursor((pos) => {
  if (!pos.inside) {
    gaze.x = gaze.y = 0;
    hover = false;
    hoverStart = 0;
    return;
  }
  // 窗口有 340×400，但大半是透明的。光标飘在空白角落不该算"在看它"
  const near = Math.abs(pos.x - W / 2) < 108 && pos.y > 62 && pos.y < H - 4;
  // 状态卡弹出后，光标移到卡上要能留住它，否则会被判成"离开宠物"而闪烁
  const keep = hoverCardDrawn && Math.abs(pos.x - W / 2) < 114;
  if (near && !hoverStart) hoverStart = performance.now();
  if (!near && !keep) hoverStart = 0;
  hover = near || keep;
  gaze.x = (pos.x - W / 2) / (W / 2);
  gaze.y = (pos.y - H * 0.62) / (H * 0.4);
});

// 主进程推送健康状态：体型跟着体重走
window.pet.onHealth((s) => {
  hasProfile = !!s.hasProfile;
  plumpTarget = typeof s.plump === 'number' ? s.plump : 0.55;
  remaining = s.remaining;
  overBudget = !!s.over;
  budget = s.budget;
  kcal = s.kcal;
  protein = s.protein;
  proteinTarget = s.proteinTarget;
  lastLogAt = s.lastLogAt;
  petName = s.name || '';
});

window.pet.onBubble(({ text, ms }) => {
  speech = { text, until: performance.now() + (ms || 2600) };
  setMood('shock', 1600); // 被提醒了就一惊
});

// 测试探针：只有带 ?probe=1 加载时才暴露内部状态，生产环境不存在
if (new URLSearchParams(location.search).has('probe')) {
  window.__petState = () => ({
    sleeping,
    speech: speech ? speech.text : null,
    badge,
    hoverCard: hoverCardDrawn,
    mood: currentMood(performance.now()),
    name: petName,
  });
}

// ---------------------------------------------------------------- 启动

resize();
requestAnimationFrame(loop);

// 首次渲染 + 立刻推一次掩码，避免刚启动的 100ms 内整窗都是可点区域
setTimeout(async () => {
  try {
    const s = await window.pet.getState();
    hasProfile = !!s.hasProfile;
    plumpTarget = s.plump;
    plump = s.plump;
    remaining = s.remaining;
    overBudget = !!s.over;
  } catch {
    /* 拿不到就用默认体型 */
  }
  PetArt.draw(ctx, { w: W, h: H, dpr, t: performance.now(), plump, squish: 0, mood: 'idle', gaze, blink: 1 });
  pushMask(performance.now(), true);
}, 30);