'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const SLOT_LABEL = { breakfast: '早饭', lunch: '午饭', dinner: '晚饭', snack: '加餐' };
const H = window.Health;
const SLOT_OPTIONS = [
  { v: '', label: '按现在时间' },
  { v: 'breakfast', label: '早饭' },
  { v: 'lunch', label: '午饭' },
  { v: 'snack', label: '加餐' },
  { v: 'dinner', label: '晚饭' },
];
const SCENE_OPTIONS = ['外卖', '食堂', '带饭', '聚餐', '便利店', '不限'];

// 标签 → 用户看得懂的文案
const DISLIKE_TAGS = [
  ['辣', '辣'],
  ['海鲜', '海鲜'],
  ['牛', '牛肉'],
  ['猪', '猪肉'],
  ['鸡', '鸡肉'],
  ['蛋', '鸡蛋'],
  ['奶', '奶制品'],
  ['面食', '面食'],
  ['米', '米饭'],
  ['坚果', '坚果'],
];

let state = null;
let slotPick = '';
let scenePick = '外卖';
let currentRec = null;
let dislikeSet = new Set();
let rangeDays = 30;
let formOpen = false; // 用户手动展开档案表单
let reroll = 0; // 「换一批」计数，参与推荐种子

// ---------------------------------------------------------------- 宠物预览

const previewCanvas = $('#petPreview');
const pctx = previewCanvas.getContext('2d');
const offCanvas = document.createElement('canvas');
offCanvas.width = 340;
offCanvas.height = 400;
const offCtx = offCanvas.getContext('2d');

// ---------------------------------------------------------------- 宠物预览
//
// 面板里这只和桌面上那只必须是同一个角色。原来只在数据变化时画一帧，
// 看上去像张截图 —— 现在给它同样的呼吸和眨眼。

const PREVIEW_W = 340;
const PREVIEW_H = 400;
const PREVIEW_BLINK_MS = 170;

let previewPlump = 0.55;
let previewTarget = 0.55;
let previewBlinkStart = -1;
let previewNextBlink = 1200;
let previewLoop = null;
let previewLastDraw = 0;

function previewBlink(ts) {
  if (previewBlinkStart < 0) {
    if (ts < previewNextBlink) return 1;
    previewBlinkStart = ts;
  }
  const p = (ts - previewBlinkStart) / PREVIEW_BLINK_MS;
  if (p >= 1) {
    previewBlinkStart = -1;
    previewNextBlink = ts + 2200 + Math.random() * 3800;
    return 1;
  }
  return Math.abs(Math.cos(p * Math.PI));
}

function drawPreviewFrame(ts) {
  previewLoop = requestAnimationFrame(drawPreviewFrame);

  // 30fps 足够，面板开着的时候不该抢桌面那只的帧
  if (ts - previewLastDraw < 33) return;
  previewLastDraw = ts;

  // 体型变化要过渡，不然保存档案时是"啪"的一下变形
  previewPlump += (previewTarget - previewPlump) * 0.14;

  PetArt.draw(offCtx, {
    w: PREVIEW_W,
    h: PREVIEW_H,
    dpr: 1,
    t: ts,
    plump: previewPlump,
    squish: 0,
    // 视线缓慢漂移，静态的瞳孔看着像标本
    gaze: { x: Math.sin(ts / 2200) * 0.22, y: Math.sin(ts / 3100) * 0.08 },
    sleeping: false,
    blink: previewBlink(ts),
  });

  const pw = previewCanvas.width;
  const ph = previewCanvas.height;
  pctx.clearRect(0, 0, pw, ph);
  const scale = Math.min(pw / PREVIEW_W, ph / PREVIEW_H);
  const dw = PREVIEW_W * scale;
  const dh = PREVIEW_H * scale;
  pctx.drawImage(offCanvas, (pw - dw) / 2, (ph - dh) / 2, dw, dh);
}

/** 设置目标体型；动画循环只启动一次 */
function drawPreview(plump) {
  previewTarget = Math.max(0, Math.min(1, plump || 0));
  if (!previewLoop) {
    previewPlump = previewTarget;
    previewLoop = requestAnimationFrame(drawPreviewFrame);
  }
}

// ---------------------------------------------------------------- 控件

function buildChips() {
  const box = $('#dislikeChips');
  box.innerHTML = '';
  for (const [tag, label] of DISLIKE_TAGS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.dataset.tag = tag;
    b.textContent = label;
    b.addEventListener('click', () => {
      if (dislikeSet.has(tag)) dislikeSet.delete(tag);
      else dislikeSet.add(tag);
      b.classList.toggle('on', dislikeSet.has(tag));
    });
    box.appendChild(b);
  }
}

function renderChips() {
  for (const b of $$('#dislikeChips .chip')) {
    b.classList.toggle('on', dislikeSet.has(b.dataset.tag));
  }
}

function buildPills() {
  const slotBox = $('#slotPills');
  slotBox.innerHTML = '';
  for (const o of SLOT_OPTIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = o.label;
    b.dataset.v = o.v;
    b.addEventListener('click', () => {
      slotPick = o.v;
      reroll = 0; // 换餐次重新按当天种子算
      renderPillState();
      loadRecs();
    });
    slotBox.appendChild(b);
  }

  const sceneBox = $('#scenePills');
  sceneBox.innerHTML = '';
  for (const s of SCENE_OPTIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = s;
    b.dataset.v = s;
    b.addEventListener('click', () => {
      scenePick = s;
      reroll = 0;
      renderPillState();
      window.pet.savePrefs({ ...state.prefs, scene: s });
      loadRecs();
    });
    sceneBox.appendChild(b);
  }
  renderPillState();
}

function renderPillState() {
  for (const b of $$('#slotPills button')) b.classList.toggle('on', b.dataset.v === slotPick);
  for (const b of $$('#scenePills button')) b.classList.toggle('on', b.dataset.v === scenePick);
}

function setSeg(id, value) {
  for (const b of $$(`#${id} button`)) b.classList.toggle('on', b.dataset.v === value);
}

function getSeg(id) {
  const on = $(`#${id} button.on`);
  return on ? on.dataset.v : null;
}

function bindSeg(id) {
  for (const b of $$(`#${id} button`)) {
    b.addEventListener('click', () => setSeg(id, b.dataset.v));
  }
}

// ---------------------------------------------------------------- 渲染

function isEditing() {
  const el = document.activeElement;
  return el && (el.tagName === 'INPUT' || el.tagName === 'SELECT') && el.closest('section');
}

function applyState(s) {
  state = s;

  // 宠物名字：小帅 / 小美
  const name = s.profile && s.profile.sex ? (s.profile.sex === 'male' ? '小帅' : '小美') : '';
  const titleEl = $('#profileTitle');
  if (titleEl) titleEl.textContent = name ? `${name}的档案` : '我的档案';

  // 档案指标
  $('#bmiVal').textContent = s.bmi === null ? '—' : s.bmi.toFixed(1);
  $('#budgetVal').textContent = s.budget === null ? '—' : `${s.budget} kcal`;
  $('#shapeVal').textContent = s.hasProfile ? s.shape : '—';
  $('#shapeHint').textContent = s.hasProfile
    ? `${s.goalLabel} · 基础代谢 ${s.bmr} / 日常消耗 ${s.tdee}`
    : '填完档案，宠物会跟着你的体重变化';

  document.body.classList.toggle('has-profile', !!s.hasProfile);

  // 首次使用：顶部挂一条"先填档案"的说明，指标区先藏在后面
  const welcome = $('#welcome');
  if (welcome) welcome.hidden = !!s.hasProfile;
  const hero = $('#profileHero');
  if (hero) hero.hidden = !s.hasProfile;

  // 没有档案就不给推荐：预算是从身高体重算出来的，
  // 不知道你是谁就推荐"还剩多少 kcal"，那是编的。
  const recCard = $('#cardRec');
  if (recCard) recCard.hidden = !s.hasProfile;
  if (!isEditing()) fillForm(s);
  syncProfileForm(s);
  drawPreview(s.plump);
  renderWeight();
  renderToday(s);
  refreshFormGates();
}

/**
 * 档案卡的展开/收起。
 * 没填过 → 一直展开（这是唯一要填的东西）；填过 → 收起来，把屏幕让给推荐。
 */
function syncProfileForm(s) {
  const form = $('#profileForm');
  const btn = $('#editProfile');
  const open = !s.hasProfile || formOpen;
  form.hidden = !open;
  btn.hidden = open;
}

// ---------------------------------------------------------------- 体重趋势

function weightStats() {
  const series = WeightMath.toSeries(state && state.weights);
  return WeightMath.weightStats(series, {
    days: rangeDays,
    goal: (state.profile && state.profile.goal) || 'keep',
    heightCm: state.profile && state.profile.heightCm,
  });
}

function renderWeight() {
  if (!state) return;
  const st = weightStats();

  $('#wCurrent').textContent = st.current === null ? '—' : st.current.toFixed(1);

  let deltaText = '还没有记录';
  if (st.current !== null && st.delta !== null) {
    const sign = st.delta > 0 ? '+' : '';
    deltaText = `近 ${st.spanDays} 天 ${sign}${st.delta.toFixed(1)} kg（按趋势线）`;
  } else if (st.windowCount === 1) {
    deltaText = '只有一条记录，多记几天才看得出趋势';
  } else if (st.current !== null) {
    deltaText = `已记 ${st.totalCount} 条`;
  }
  $('#wDelta').textContent = deltaText;

  $('#wRate').textContent =
    st.perWeek === null ? '—' : `${st.perWeek > 0 ? '+' : ''}${st.perWeek.toFixed(1)} kg/周`;
  $('#wHealthy').textContent = st.healthy
    ? `${st.healthy[0].toFixed(1)}–${st.healthy[1].toFixed(1)} kg`
    : '—';

  const verdict = $('#wVerdict');
  verdict.textContent = st.verdict.text;
  verdict.className = `note verdict-${st.verdict.tone}`;

  $('#wHint').textContent = st.current === null ? '' : `上次 ${st.current.toFixed(1)} · 共 ${st.totalCount} 条`;
  $('#wInput').placeholder = '今天的体重';

  WeightChart.render($('#chart'), st);
}

async function saveWeight() {
  const v = Number($('#wInput').value);
  if (!v) {
    toast('先填个体重');
    return;
  }
  const res = await window.pet.logWeight(v);
  if (!res.ok) {
    toast(res.error || '记录失败');
    return;
  }
  $('#wInput').value = '';
  applyState(res.state);
  toast('记下了 ✓');
}

function fillForm(s) {
  const p = s.profile || {};
  setSeg('sexSeg', p.sex || 'male');
  $('#age').value = p.age ?? '';
  $('#heightCm').value = p.heightCm ?? '';
  $('#weightKg').value = p.weightKg ?? '';
  $('#activity').value = p.activity || 'sedentary';
  setSeg('goalSeg', p.goal || 'keep');
  dislikeSet = new Set(p.dislikes || []);
  renderChips();
  $('#sizeFollows').checked = !!(s.prefs && s.prefs.sizeFollowsWeight);
  $('#breaksOn').checked = !(s.prefs && s.prefs.breaks === false); // 默认开
}

function renderToday(s) {
  const kcal = s.kcal || 0;
  const budget = s.budget;

  $('#ringKcal').textContent = kcal;
  $('#todayBudget').textContent = budget === null ? '—' : `${budget} kcal`;
  $('#todayRemain').textContent = s.remaining === null ? '—' : `${s.remaining} kcal`;
  const got = Math.round(s.protein || 0);
  $('#todayProtein').textContent = s.proteinTarget ? `${got} / ${s.proteinTarget} g` : `${got} g`;
  $('#todayHint').textContent = s.hasProfile ? `${s.date} · 已记 ${s.entries.length} 顿` : '先填档案';

  const ring = $('#ring');
  const pct = budget ? Math.min(1, kcal / budget) : 0;
  ring.style.setProperty('--p', `${pct * 360}deg`);
  ring.classList.toggle('over', !!s.over);

  // 只记了一部分就让数字露出破绽，总比让用户以为算准了强
  const hour = new Date().getHours();
  const expected = hour < 10 ? 0 : hour < 15 ? 1 : 2;
  const mainMeals = s.entries.filter(
    (e) => e.slot === 'breakfast' || e.slot === 'lunch' || e.slot === 'dinner'
  ).length;
  const warn = $('#todayIncomplete');
  if (s.hasProfile && expected > 0 && mainMeals < expected) {
    warn.hidden = false;
    warn.textContent = `今天只记了 ${mainMeals} 顿（这个点应该有 ${expected} 顿），剩余热量仅供参考`;
  } else {
    warn.hidden = true;
  }

  const list = $('#logList');
  if (!s.entries.length) {
    list.innerHTML = '<li class="empty">今天还没记录，从下面推荐里点「吃了」就行</li>';
    return;
  }

  list.innerHTML = '';
  for (const e of s.entries) {
    const li = document.createElement('li');

    const slot = document.createElement('span');
    slot.className = 'slot';
    slot.textContent = SLOT_LABEL[e.slot] || '一餐';

    const name = document.createElement('span');
    name.className = e.estimated ? 'name est' : 'name';
    name.textContent = e.name;

    const kcalEl = document.createElement('span');
    kcalEl.className = 'kcal';
    kcalEl.textContent = `${e.kcal} kcal`;

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = '撤销';
    del.addEventListener('click', async () => {
      const next = await window.pet.unlog(e.id);
      applyState(next);
    });

    li.append(slot, name, kcalEl, del);
    list.appendChild(li);
  }
}

function renderRecs() {
  const box = $('#recCards');
  box.innerHTML = '';

  // 整屏都是兜底卡时说一句为什么，而不是让用户自己猜
  if (
    currentRec &&
    currentRec.cards.length &&
    currentRec.cards.every((c) => c.fallback) &&
    scenePick !== 'all'
  ) {
    const why = document.createElement('div');
    why.className = 'note rec-fallback-note';
    const slotText = SLOT_LABEL[slotPick || (state ? state.slot.slot : '')] || '餐';
    why.textContent = `${scenePick}这个场景没有合适的${slotText}，下面是其他场景的替代选择`;
    box.appendChild(why);
  }

  if (!currentRec || currentRec.empty) {
    box.innerHTML = '<div class="empty">这个场景下没有匹配的选择，换个场景看看</div>';
    $('#traps').innerHTML = '';
    return;
  }

  $('#recHint').textContent = `${currentRec.slotLabel}预算约 ${currentRec.targetKcal} kcal`;

  currentRec.cards.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'rec' + (i === 0 ? ' best' : '');

    const body = document.createElement('div');
    body.className = 'rec-body';

    const title = document.createElement('div');
    title.className = 'rec-title';
    title.textContent = c.name;

    const sub = document.createElement('div');
    sub.className = 'rec-sub';
    const where = c.fallback ? `其他场景 · ${c.scenes.join(' / ')}` : c.scenes.join(' / ');
    sub.textContent = `${c.kcal} kcal · 蛋白 ${c.protein} g · ${where}`;

    const tip = document.createElement('div');
    tip.className = 'rec-tip';
    tip.textContent = c.tip;

    body.append(title, sub, tip);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '吃了';
    btn.addEventListener('click', async () => {
      const res = await window.pet.logMeal({ comboId: c.id, slot: currentRec.useSlot });
      if (res.ok) {
        applyState(res.state);
        toast('记下了 ✓');
        loadRecs();
      } else {
        toast(res.error || '记录失败');
      }
    });

    row.append(body, btn);
    box.appendChild(row);
  });

  $('#traps').innerHTML = currentRec.traps
    .map((t) => `<div><b>${t.name}</b> — ${t.why}</div>`)
    .join('');
}

// ---------------------------------------------------------------- 数据

async function loadRecs() {
  if (!state) return;
  const auto = state.slot.slot === 'off' ? 'lunch' : state.slot.slot;
  const useSlot = slotPick || auto;
  const scene = scenePick === '不限' ? 'all' : scenePick;
  const ask = (n) =>
    window.pet.recommend({
      slot: useSlot,
      scene,
      // 第一次用日期做种（当天稳定），换一批才加后缀
      seed: n ? `${state.date}#${n}` : undefined,
    });

  const sig = (r) => (r.cards || []).map((c) => c.id).join('|');
  let res = await ask(reroll);
  const before = currentRec ? sig(currentRec) : '';

  // 候选池小的时候（比如加餐×外卖只有 5 条），换个种子可能转回原来那三张，
  // 点"换一批"就像没反应。撞上了就再往后挪一个种子。
  if (reroll && res.cards.length > 1 && sig(res) === before) {
    for (let i = 0; i < 4 && sig(res) === before; i++) {
      reroll += 1;
      res = await ask(reroll);
    }
  }

  currentRec = { ...res, useSlot };
  renderRecs();
}

function num(sel) {
  const v = $(sel).value;
  return v === '' ? NaN : Number(v);
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function readForm() {
  return {
    sex: getSeg('sexSeg'),
    age: num('#age'),
    heightCm: num('#heightCm'),
    weightKg: num('#weightKg'),
    activity: $('#activity').value,
    goal: getSeg('goalSeg'),
    dislikes: Array.from(dislikeSet),
  };
}

/**
 * 首次使用：按钮先禁用，并写明还差哪几项。
 * 比"点了再报错"好——错误信息出现之前的那次点击是白费的。
 */
function refreshFormGates() {
  const missing = H.missingFields(readForm());
  const save = $('#saveProfile');
  const meta = $('#profileMeta');
  save.disabled = missing.length > 0;
  if (missing.length) {
    meta.textContent = `还差：${missing.join('、')}`;
    meta.classList.add('warn-text');
  } else {
    meta.textContent = '';
    meta.classList.remove('warn-text');
  }
  return missing;
}

async function saveProfile() {
  const profile = readForm();

  const res = await window.pet.saveProfile(profile);
  if (!res.ok) {
    toast(res.error || '保存失败');
    return;
  }

  await window.pet.savePrefs({
    ...state.prefs,
    dislikes: profile.dislikes,
    scene: scenePick,
    sizeFollowsWeight: $('#sizeFollows').checked,
    breaks: $('#breaksOn').checked,
  });

  formOpen = false; // 存完把表单收起来，屏幕让给推荐
  applyState(await window.pet.getState());
  toast('档案已保存，下面就能算今天吃什么了');
  loadRecs();
}

// ---------------------------------------------------------------- 启动

bindSeg('sexSeg');
bindSeg('goalSeg');
// 必填项一边填一边校验，按钮什么时候能点一目了然
for (const sel of ['#age', '#heightCm', '#weightKg']) {
  $(sel).addEventListener('input', refreshFormGates);
}
$('#sexSeg').addEventListener('click', refreshFormGates);
$('#saveProfile').addEventListener('click', saveProfile);
$('#editProfile').addEventListener('click', () => {
  formOpen = true;
  syncProfileForm(state);
  $('#heightCm').focus();
});
$('#wSave').addEventListener('click', saveWeight);

// ---- 库外食物：点「都不是？记一笔」
function setTier(kcal) {
  $('#cKcal').value = kcal;
  for (const b of $$('#cTiers button')) b.classList.toggle('on', Number(b.dataset.k) === kcal);
}

$('#addCustom').addEventListener('click', () => {
  const form = $('#customForm');
  form.hidden = !form.hidden;
  if (!form.hidden) {
    setTier(550); // 默认选中档，用户可以只点「记下」
    $('#cName').focus();
  }
});

for (const b of $$('#cTiers button')) {
  b.addEventListener('click', () => setTier(Number(b.dataset.k)));
}

// 手动改了数字，就别再假装是某一档了
$('#cKcal').addEventListener('input', () => {
  for (const b of $$('#cTiers button')) b.classList.remove('on');
});

async function saveCustom() {
  const kcal = Number($('#cKcal').value);
  if (!kcal) {
    toast('先选个大概的量');
    return;
  }
  const res = await window.pet.logMeal({
    custom: { name: $('#cName').value, kcal },
    slot: currentRec ? currentRec.useSlot : undefined,
  });
  if (!res.ok) {
    toast(res.error || '记录失败');
    return;
  }
  $('#customForm').hidden = true;
  $('#cName').value = '';
  applyState(res.state);
  toast('记下了 ✓');
}

$('#cSave').addEventListener('click', saveCustom);

$('#reroll').addEventListener('click', () => {
  reroll += 1;
  loadRecs();
});

for (const b of $$('#rangeSeg button')) {
  b.addEventListener('click', () => {
    rangeDays = Number(b.dataset.v);
    for (const x of $$('#rangeSeg button')) x.classList.toggle('on', x === b);
    renderWeight();
  });
}

window.pet.onState((s) => applyState(s));

(async function init() {
  buildChips();
  const s = await window.pet.getState();
  scenePick = (s.prefs && s.prefs.scene) || '外卖';
  buildPills();
  applyState(s);
  await loadRecs();
})();