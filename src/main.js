'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  Tray,
  Menu,
  nativeImage,
  powerMonitor,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { createStore } = require('./store');
const { createHealthService } = require('./health-service');
const H = require('./shared/health');
const { weightStats, toSeries } = require('./shared/weight');
const { clampToArea, isVisibleEnough } = require('./shared/screen');
const { createBreakTracker } = require('./shared/breaks');
const V = require('./shared/voice');
const { petName, fill } = require('./shared/name');

// ---- 名字 ----
// dev 模式不设的话，userData 目录、Dock 名、系统提示里的应用名全是 "Electron"。
// 打包后 Info.plist 里本来就是工位崽，这里设一遍是为了两种模式表现一致。
const APP_NAME = '工位崽';
app.setName(APP_NAME);

// ---- 窗口尺寸（DIP / CSS px，两者在这里是 1:1）----
const WIN_W = 340;
const WIN_H = 400;
const PANEL_W = Number(process.env.PET_PANEL_W) || 520;
const PANEL_H = 740;

// ---- alpha 掩码精度：64x64 足够判断"这个像素能不能点" ----
const MASK_RES = 64;

let win = null;
let panel = null;
let tray = null;
let store = null;

let mask = null; // Uint8Array(MASK_RES^2)，每个元素是 0-255 的 alpha
let ignoreMouse = null; // 当前 setIgnoreMouseEvents 状态，null = 未设置
let dragging = false; // 正在拖动，强制可交互
let menuOpen = false; // 右键菜单打开时强制可交互
let cursorTimer = null;
let dragTimer = null;
let reminderTimer = null;
let breakTimer = null;
let dragAnchor = { x: 0, y: 0 }; // 按下时的光标位置，位移都相对它算
let patFired = false; // 这次按下已经算过"摸摸头"，松手时别再开面板
let patCount = 0;
let dragMoved = false;
let dragStartAt = 0;
let dragOrigin = [0, 0];

// ---------------------------------------------------------------- 健康服务

let svc = null; // 由 createHealthService 创建，见 health-service.js

function computeHealthState() {
  const s = svc.state();
  // 开发钩子：PET_FAKE_SLOT=lunch:午饭，用来在任意时刻验证饭点提醒
  if (process.env.PET_FAKE_SLOT) {
    const [slot, label] = process.env.PET_FAKE_SLOT.split(':');
    s.slot = { ...s.slot, slot, label };
  }
  return s;
}

function recommendFor(slot, scene) {
  return svc.recommendFor(slot, scene);
}

function pushHealth() {
  if (!win || win.isDestroyed()) return;
  const s = computeHealthState();
  win.webContents.send('pet:health', {
    plump: s.plump,
    hasProfile: s.hasProfile,
    remaining: s.remaining,
    budget: s.budget,
    kcal: s.kcal,
    over: s.over,
    goalLabel: s.goalLabel,
    name: petName(s.profile),
    // 悬停状态卡要用的
    protein: s.protein,
    proteinTarget: s.proteinTarget,
    lastLogAt: s.entries.length
      ? s.entries.reduce((a, e) => (e.at > a ? e.at : a), s.entries[0].at)
      : null,
  });
  if (panel && !panel.isDestroyed()) {
    panel.webContents.send('panel:state', s);
  }
}

/** 宠物名字：男 → 小帅，女 → 小美，没档案时为空 */
function currentName() {
  if (!svc) return '';
  return petName(svc.state().profile);
}

/** 会议模式：所有自动气泡都从这里走，静音时一个字都不发 */
function isMeeting() {
  return !!(svc && svc.state().prefs.meeting);
}

function say(text, ms) {
  if (isMeeting()) return;
  bubble(fill(text, currentName()), ms);
}

function bubble(text, ms = 2600) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('pet:bubble', { text, ms });
}

// ---------------------------------------------------------------- 餐点提醒

function tickReminder() {
  const s = computeHealthState();
  if (!s.hasProfile) return;
  if (s.prefs.meeting) return; // 会后下一次 tick 会补上，不丢

  const { slot, label } = s.slot;
  if (process.env.PET_FAKE_SLOT) {
    console.log('[meal] 检查', JSON.stringify({ slot, meeting: s.prefs.meeting, remind: svc.shouldRemind(slot) }));
  }
  if (slot !== 'lunch' && slot !== 'dinner') return;
  if (!svc.shouldRemind(slot)) return;

  // 已经记过这一顿了就别催了 —— 到点必推是打断，不是帮助
  if (s.entries.some((e) => e.slot === slot)) return;

  if (process.env.PET_FAKE_SLOT) console.log('[meal] 命中', JSON.stringify({ slot, label, remaining: s.remaining }));
  const res = recommendFor(slot, s.prefs.scene);
  const first = res.cards[0];
  let text = `该吃${label}啦`;
  if (first) text = `${label}时间 · 还剩${s.remaining}kcal`;
  say(text, 6000);
  svc.markReminded(slot);
  svc.pushReminder(slot); // 气泡 6 秒就没了，这条留着
  pushBadge();
  if (process.env.PET_FAKE_SLOT) {
    console.log('[meal] 落库后', JSON.stringify({ pending: svc.state().pending }));
  }
}

// ---------------------------------------------------------------- 起身 / 喝水

// 开发钩子：PET_BREAK_FAST=1 把起身/喝水压成 8 秒 / 16 秒，用来验证"到点真的会弹"
const BREAK_FAST = process.env.PET_BREAK_FAST === '1';
const breakTracker = createBreakTracker(
  BREAK_FAST ? { standLimitMs: 8000, waterLimitMs: 16000 } : {}
);
let breakTickAt = Date.now();
let breakAwaitAt = 0; // 发出提醒后等用户反应的时间点，超时算"没理"
let lastBreakLine = '';

function tickBreaks() {
  const now = Date.now();
  const delta = now - breakTickAt;
  breakTickAt = now;
  if (!svc) return;

  const st = svc.state();
  if (!st.prefs.breaks || st.prefs.meeting) return;

  // 上一次提醒到现在都没人理 → 记一笔，下次把间隔拉长
  if (breakAwaitAt && now > breakAwaitAt) {
    breakTracker.ignore();
    breakAwaitAt = 0;
  }

  // 测试环境没有真实输入，空闲时间会一直涨；PET_FAKE_IDLE 可覆盖
  const idle = process.env.PET_FAKE_IDLE ? Number(process.env.PET_FAKE_IDLE) : powerMonitor.getSystemIdleTime();
  const due = breakTracker.tick(delta, new Date(now), idle);
  if (process.env.PET_BREAK_FAST && !due) {
    global.__bd = (global.__bd || 0) + 1;
    if (global.__bd % 5 === 0) {
      console.log('[break] tick', JSON.stringify({ delta, idle, st: breakTracker.stats() }));
    }
  }
  if (!due) return;

  const pool = due.merged ? V.LINES_BOTH : due.kinds[0] === 'stand' ? V.LINES_STAND : V.LINES_WATER;
  lastBreakLine = V.pickLine(pool, lastBreakLine);
  if (process.env.PET_BREAK_FAST) {
    console.log('[break] fire', JSON.stringify({ due, line: lastBreakLine, meeting: isMeeting() }));
  }
  say(lastBreakLine, 5000);
  breakAwaitAt = now + 3 * 60 * 1000;
}

/** 用户有动静（开面板、摸头）→ 说明提醒有效，别降频 */
function noteBreakAck() {
  if (breakAwaitAt) {
    breakAwaitAt = 0;
    breakTracker.acknowledge();
  }
}

function setMeeting(on) {
  if (!svc) return;
  const st = svc.state();
  svc.savePrefs({ ...st.prefs, meeting: !!on });
  breakTickAt = Date.now(); // 别把静音期间的时间攒成一次提醒
  breakAwaitAt = 0;
  pushHealth();
  pushBadge();
  if (!on) tickReminder(); // 出会了，把欠着的饭点提醒补上
  buildTray();
}

/** 把"有没有未读 / 要不要引导"推给宠物窗口 */
function pushBadge() {
  if (!win || win.isDestroyed() || !svc) return;
  const s = svc.state();
  win.webContents.send('pet:badge', {
    onboard: !s.onboarded,
    pending: s.pending.length,
    meeting: !!s.prefs.meeting,
  });
}

/** 第一次填完档案后教一遍怎么用。只在用户第一次点开面板时才算学会。 */
function startOnboarding() {
  if (!svc || svc.state().onboarded) return;
  pushBadge(); // 亮出「点我」
  setTimeout(() => say('点我就能打开面板', 5000), 600);
  setTimeout(() => say('按住拖动可以挪位置，右键还有菜单', 5000), 7000);
}

// ---------------------------------------------------------------- 宠物窗口

function createWindow() {
  win = new BrowserWindow({
    width: WIN_W,
    height: WIN_H,
    // 这四个是宠物窗口的核心：无边框 + 透明 + 无阴影 + 不进任务栏
    frame: false,
    transparent: true,
    hasShadow: false,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // 窗口失焦时也要继续跑动画
    },
  });

  // 浮在所有普通窗口之上，但**不是**最顶层（screen-saver 级会盖住全屏视频/游戏）
  win.setAlwaysOnTop(true, 'floating');

  // macOS：切桌面、进全屏 App 时也跟着走
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // 初始整窗穿透，由 alpha 掩码决定何时恢复命中
  setIgnore(true);

  restoreWindowPos();

  // 开发用：PET_PAT_TEST=1 按住 800ms，验证"摸头但不开面板"
  if (process.env.PET_PAT_TEST) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        for (let i = 0; i < 40; i++) {
          const ready = await win.webContents
            .executeJavaScript('document.readyState === "complete" && typeof window.pet === "object"')
            .catch(() => false);
          if (ready) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const x = Math.round(WIN_W / 2);
        const y = Math.round(WIN_H * 0.55);
        win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 800));
        win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 600));
        const opened = !!panel && !panel.isDestroyed() && panel.isVisible();
        console.log(`[pat] 摸头次数: ${patCount} | 面板打开: ${opened}`);
        app.quit();
      }, 1400);
    });
  }

  // 开发用场景脚本：PET_SCENARIO=sleep|break|meeting，配合 PET_PROBE 读宠物窗口内部状态
  if (process.env.PET_SCENARIO) {
    win.webContents.once('did-finish-load', async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      for (let i = 0; i < 40; i++) {
        const ready = await win.webContents
          .executeJavaScript('typeof window.__petState === "function"')
          .catch(() => false);
        if (ready) break;
        await sleep(50);
      }
      const probe = () =>
        win.webContents.executeJavaScript('window.__petState()').catch((e) => ({ err: String(e) }));
      const click = async (times) => {
        const x = Math.round(WIN_W / 2);
        const y = Math.round(WIN_H * 0.55);
        for (let i = 0; i < times; i++) {
          win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: i + 1 });
          await sleep(40);
          win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: i + 1 });
          await sleep(60);
        }
      };
      const hist = [];
      const waitSpeech = async (ms, want) => {
        const until = Date.now() + ms;
        let last = null;
        while (Date.now() < until) {
          last = await probe();
          if (last && last.speech && hist[hist.length - 1] !== last.speech) hist.push(last.speech);
          if (last && (want === 'any' ? !!last.speech : !last.speech)) break;
          await sleep(250);
        }
        last = last || {};
        last.hist = hist;
        return last;
      };

      const scen = process.env.PET_SCENARIO;
      if (scen === 'sleep') {
        const before = await probe();
        await click(2);
        await sleep(600);
        const after = await probe();
        const opened = !!panel && !panel.isDestroyed() && panel.isVisible();
        console.log(`[scn] 双击睡觉 ${JSON.stringify({ before: before && before.sleeping, after: after && after.sleeping, panelOpened: opened })}`);
      } else if (scen === 'break') {
        const st = await waitSpeech(Number(process.env.PET_WAIT_MS || 15000), 'any');
        console.log(`[scn] 起身提醒 ${JSON.stringify({ speech: st && st.speech, mood: st && st.mood, hist: st.hist })}`);
      } else if (scen === 'meeting') {
        svc.savePrefs({ ...svc.state().prefs, meeting: true });
        const st = await waitSpeech(Number(process.env.PET_WAIT_MS || 15000), 'none');
        console.log(`[scn] 会议静音 ${JSON.stringify({ speech: st && st.speech, meeting: svc.state().prefs.meeting })}`);
      } else if (scen === 'meal') {
        tickReminder();
        await sleep(400);
        const st = await probe();
        console.log(`[scn] 饭点提醒 ${JSON.stringify({ speech: st && st.speech, pending: svc.state().pending.length })}`);
      } else if (scen === 'firstrun') {
        // 装完第一次打开：面板应该自己弹出来，并且保存按钮是灰的
        await sleep(3200);
        const opened = !!panel && !panel.isDestroyed() && panel.isVisible();
        let gate = null;
        if (opened) {
          gate = await panel.webContents.executeJavaScript(
            '({banner: !document.querySelector("#welcome").hidden,' +
              ' hero: !document.querySelector("#profileHero").hidden,' +
              ' disabled: document.querySelector("#saveProfile").disabled,' +
              ' meta: document.querySelector("#profileMeta").textContent})'
          );
        }
        console.log(`[scn] 首次启动 ${JSON.stringify({ opened, gate })}`);
      } else if (scen === 'menuflow') {
        await win.webContents.executeJavaScript('window.pet.openMenu()');
        await sleep(700);
        const shown = !!menuWin && !menuWin.isDestroyed() && menuWin.isVisible();
        const rows = await menuWin.webContents.executeJavaScript(
          '[...document.querySelectorAll(".item")].map(e => e.textContent.trim())'
        );

        // 点「健康档案…」
        await menuWin.webContents.executeJavaScript(
          `[...document.querySelectorAll('.item')].find(e => e.textContent.includes('健康档案')).click()`
        );
        await sleep(800);
        const closed = !menuWin || menuWin.isDestroyed() || !menuWin.isVisible();
        const panelOpen = !!panel && !panel.isDestroyed() && panel.isVisible();
        console.log(`[scn] 菜单流程 ${JSON.stringify({ shown, rows: rows.length, closed, panelOpen })}`);

        // 再开一次，用 Esc 关掉
        panel.hide();
        await win.webContents.executeJavaScript('window.pet.openMenu()');
        await sleep(600);
        const reopened = menuWin.isVisible();
        await menuWin.webContents.executeJavaScript(
          `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`
        );
        await sleep(500);
        console.log(`[scn] 菜单 Esc ${JSON.stringify({ reopened, closed: !menuWin.isVisible() })}`);
      } else if (scen === 'menushot') {
        openPetMenu();
        await sleep(900);
        if (menuWin && !menuWin.isDestroyed()) {
          const img = await menuWin.webContents.capturePage();
          require('fs').writeFileSync(process.env.PET_MENU_SHOT, img.toPNG());
          console.log(`[scn] 菜单截图 ${JSON.stringify(menuWin.getBounds())}`);
        }
        app.quit();
        return;
      } else if (scen === 'menu') {
        dumpMenuForTest();
        return;
      } else if (scen === 'bubble') {
        say(process.env.PET_BUBBLE_TEXT || '管道测试', 3000);
        await sleep(500);
        const st = await probe();
        console.log(`[scn] 气泡管道 ${JSON.stringify({ speech: st && st.speech })}`);
        if (process.env.PET_SCN_SHOT) {
          await sleep(700);
          const dbg = await win.webContents.executeJavaScript(
            '({vis: document.visibilityState, speech: (window.__petState && window.__petState().speech) || null})'
          );
          console.log('[dbg]', JSON.stringify(dbg));
          const img = await win.webContents.capturePage();
          require('fs').writeFileSync(process.env.PET_SCN_SHOT, img.toPNG());
        }
      } else if (scen === 'hover') {
        await sleep(1600); // 悬停要撑过 600ms 才出卡
        const st = await probe();
        console.log(`[scn] 悬停卡 ${JSON.stringify({ hoverCard: st && st.hoverCard })}`);
      }
      app.quit();
    });
  }

  // 开发用：PET_CLICK_TEST=1 模拟单击、=2 模拟双击，验证点击判定链路
  if (process.env.PET_CLICK_TEST) {
    const times = Number(process.env.PET_CLICK_TEST);
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // 等渲染层把事件监听完，否则第一次冷启动会点空（会误判成回归）
        for (let i = 0; i < 40; i++) {
          const ready = await win.webContents
            .executeJavaScript('document.readyState === "complete" && typeof window.pet === "object"')
            .catch(() => false);
          if (ready) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        const x = Math.round(WIN_W / 2);
        const y = Math.round(WIN_H * 0.55);
        for (let i = 0; i < times; i++) {
          win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: i + 1 });
          await new Promise((r) => setTimeout(r, 40));
          win.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: i + 1 });
          await new Promise((r) => setTimeout(r, 60));
        }
        await new Promise((r) => setTimeout(r, 700));
        const opened = !!panel && !panel.isDestroyed() && panel.isVisible();
        const st = svc.state();
        console.log(
          `[click] 点击 ${times} 次 → 面板打开: ${opened} | onboarded: ${st.onboarded} | 未读: ${st.pending.length}`
        );
        app.quit();
      }, 1400);
    });
  }

  if (process.env.PET_DEBUG_POS) {
    win.webContents.once('did-finish-load', () =>
      console.log('[pos]', JSON.stringify(win.getPosition()), JSON.stringify((store.get().ui || {})))
    );
  }

  win.loadFile(
    path.join(__dirname, 'renderer', 'index.html'),
    process.env.PET_PROBE ? { query: { probe: '1' } } : undefined
  );

  win.webContents.on('did-finish-load', () => {
    pushHealth();
    pushBadge();
    // 首次使用：没有档案就直接把面板拉出来
    if (!computeHealthState().hasProfile) {
      setTimeout(() => {
        say('先填一下身高体重吧，填完才知道你今天能吃多少', 4500);
        openPanel();
      }, 1200);
    } else {
      setTimeout(tickReminder, 2500);
    }
  });

  // 开发用：PET_SHOT=/path/out.png npm start（加 PET_OPEN_PANEL=1 则截健康面板）
  if (process.env.PET_SHOT) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const wantPanel = !!process.env.PET_OPEN_PANEL;
        if (wantPanel) openPanel();
        await new Promise((r) => setTimeout(r, wantPanel ? 1400 : 300));
        // 开发用：PET_EVAL='<js>' 在面板里执行一段脚本，用来验证交互链路
        if (wantPanel && panel && process.env.PET_EVAL) {
          if (panel.webContents.isLoading()) {
            await new Promise((r) => panel.webContents.once('did-finish-load', r));
          }
          try {
            const out = await panel.webContents.executeJavaScript(process.env.PET_EVAL);
            console.log('[eval]', JSON.stringify(out));
          } catch (err) {
            console.log('[eval] 出错:', err.message);
          }
        }

        if (wantPanel && panel) {
          const z = Number(process.env.PET_ZOOM || 0);
          if (z) {
            // 必须等页面加载完，否则 setZoomFactor 会被导航重置
            if (panel.webContents.isLoading()) {
              await new Promise((r) => panel.webContents.once('did-finish-load', r));
            }
            panel.webContents.setZoomFactor(z); // 截图用：缩小以容纳完整内容
          }

          // 整页截图：把窗口临时拉到内容高度，避免靠缩放把字压小
          if (process.env.PET_FULL) {
            const h = await panel.webContents.executeJavaScript(
              'Math.ceil(document.scrollingElement.scrollHeight)'
            );
            panel.setContentSize(PANEL_W, Math.min(2400, Math.max(400, h)));
            await new Promise((r) => setTimeout(r, 400));
          }
        }
        await new Promise((r) => setTimeout(r, 500));
        const target = wantPanel && panel ? panel : win;
        const image = await target.webContents.capturePage();
        fs.writeFileSync(process.env.PET_SHOT, image.toPNG());
        app.quit();
      }, 900);
    });
  }

  win.on('closed', () => {
    win = null;
  });
}

function setIgnore(next) {
  if (!win || win.isDestroyed()) return;
  if (ignoreMouse === next) return;
  ignoreMouse = next;
  win.setIgnoreMouseEvents(next, { forward: true });
}

// ---------------------------------------------------------------- 命中检测
//
// 渲染进程把当前画面的 alpha 掩码推给主进程，主进程轮询光标自己做命中判定。
// 不依赖"穿透状态下还能收到 mousemove"这件在 macOS 上并不可靠的事。

function alphaAt(dx, dy) {
  if (!mask) return 255;
  const mx = Math.floor((dx / WIN_W) * MASK_RES);
  const my = Math.floor((dy / WIN_H) * MASK_RES);
  if (mx < 0 || my < 0 || mx >= MASK_RES || my >= MASK_RES) return 0;
  return mask[my * MASK_RES + mx];
}

function startCursorWatch() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed()) return;
    if (dragging || menuOpen) {
      setIgnore(false);
      return;
    }

    const p = cursorPoint();
    const [wx, wy] = win.getPosition();
    const dx = process.env.PET_CURSOR ? p.x : p.x - wx;
    const dy = process.env.PET_CURSOR ? p.y : p.y - wy;
    const inside = dx >= 0 && dy >= 0 && dx < WIN_W && dy < WIN_H;

    if (!win.webContents.isDestroyed()) {
      win.webContents.send('pet:cursor', inside ? { x: dx, y: dy, inside: true } : { x: 0, y: 0, inside: false });
    }

    const opaque = inside && alphaAt(dx, dy) > 8;
    setIgnore(!opaque);
  }, 33);
}

// ---------------------------------------------------------------- 拖动

// 位移小于这个值就当成"点了一下"，不是拖动
const DRAG_THRESHOLD = 4;
// 按住不动这么久算摸头
const PAT_HOLD_MS = 500;

/** 开发钩子：脚本没法移动真实光标，用固定坐标替代 */
function cursorPoint() {
  const fake = process.env.PET_CURSOR;
  if (fake) {
    const [x, y] = fake.split(',').map(Number);
    return { x, y };
  }
  return screen.getCursorScreenPoint();
}

function startDrag() {
  if (process.env.PET_CLICK_TEST || process.env.PET_PAT_TEST) console.log('[drag] start');
  if (!win || win.isDestroyed()) return;
  const cursor = cursorPoint();
  const [wx, wy] = win.getPosition();
  dragAnchor = { x: cursor.x, y: cursor.y };
  dragging = true;
  dragMoved = false;
  patFired = false;
  dragStartAt = Date.now();
  dragOrigin = [wx, wy];
  setIgnore(false);

  if (!dragTimer) {
    dragTimer = setInterval(() => {
      if (!dragging || !win || win.isDestroyed()) return;
      const p = cursorPoint();
      const dx = p.x - dragAnchor.x;
      const dy = p.y - dragAnchor.y;

      // 阈值以内一律不动。鼠标按下时手抖个几像素很常见，
      // 直接跟会导致"每次点一下宠物就挪一点"，而且会把点击误判成拖动。
      if (process.env.PET_PAT_TEST && !global.__patDbg) {
        global.__patDbg = 1;
        console.log('[dbg] tick', JSON.stringify({ dx, dy, dragging, elapsed: Date.now() - dragStartAt }));
      }
      if (!dragMoved) {
        if (Math.abs(dx) + Math.abs(dy) <= DRAG_THRESHOLD) {
          // 按着不动到了 500ms：摸摸头
          if (!patFired && Date.now() - dragStartAt >= PAT_HOLD_MS) {
            patFired = true;
            patCount += 1;
            noteBreakAck();
            if (win && !win.isDestroyed()) win.webContents.send('pet:pat');
          }
          return;
        }
        dragMoved = true;
      }
      // 用起点而不是逐帧增量，越过阈值时不会有跳变
      const raw = { x: dragOrigin[0] + dx, y: dragOrigin[1] + dy };
      const area = screen.getDisplayMatching({ ...raw, width: WIN_W, height: WIN_H }).workArea;
      const pos = clampToArea(raw, { width: WIN_W, height: WIN_H }, area);
      win.setPosition(pos.x, pos.y);
    }, 16);
  }
}

function endDrag() {
  if (!dragging) return;
  dragging = false;

  if (!win || win.isDestroyed()) return;

  if (process.env.PET_CLICK_TEST) console.log('[drag] end', JSON.stringify({ moved: dragMoved }));

  if (dragMoved) {
    const [wx, wy] = win.getPosition();
    saveWindowPos(wx, wy); // 拖完记住位置
    return;
  }
  // 刚摸过头，这次松手就不开面板了
  if (patFired) {
    patFired = false;
    return;
  }
  if (Date.now() - dragStartAt < 600) handlePetClick();
}

/**
 * 单击 vs 双击。
 *
 * 点它是最直觉的操作，而不是"右键找菜单"，所以单击必须能开面板。
 * 但双击又要保留给睡觉，于是只能等一小会儿看会不会来第二下 —— 240ms 用户察觉不到。
 */
let clickCount = 0;
let clickTimer = null;

function handlePetClick() {
  clickCount += 1;
  if (clickTimer) clearTimeout(clickTimer);
  clickTimer = setTimeout(() => {
    const n = clickCount;
    clickCount = 0;
    clickTimer = null;
    if (n === 1) {
      if (svc && !svc.state().onboarded) {
        svc.markOnboarded();
        pushBadge();
      }
      openPanel();
    } else {
      win?.webContents.send('pet:sleep-toggle');
    }
  }, 240);
}

/**
 * 恢复上次位置。显示器拔了、换了分辨率、或者上次拖到屏幕外，都要能兜回来 ——
 * 一只跑到屏幕外看不见的崽，用户只会以为程序坏了。
 */
function restoreWindowPos() {
  const ui = (store && store.get().ui) || {};
  if (!Number.isFinite(ui.petX) || !Number.isFinite(ui.petY)) {
    // 第一次装完：默认蹲在屏幕右下角，别让宠物从左上角蹦出来
    placeWindowDefault();
    return;
  }

  const target = { x: ui.petX, y: ui.petY, width: WIN_W, height: WIN_H };
  const area = screen.getDisplayMatching(target).workArea;
  if (!isVisibleEnough(target, { width: WIN_W, height: WIN_H }, area)) return;

  win.setPosition(Math.round(ui.petX), Math.round(ui.petY));
}

function placeWindowDefault() {
  const area = screen.getPrimaryDisplay().workArea;
  const x = area.x + area.width - WIN_W - 36;
  const y = area.y + area.height - WIN_H - 12;
  win.setPosition(Math.round(x), Math.round(y));
}

function saveWindowPos(x, y) {
  if (!store) return;
  store.set({ ui: { petX: Math.round(x), petY: Math.round(y) } });
}

// ---------------------------------------------------------------- 健康面板

function openPanel() {
  if (svc) {
    svc.clearPending();
    pushBadge();
    noteBreakAck();
  }
  if (panel && !panel.isDestroyed()) {
    panel.show();
    panel.focus();
    return;
  }

  panel = new BrowserWindow({
    width: PANEL_W,
    height: PANEL_H,
    minWidth: 460,
    minHeight: 600,
    title: '健康档案',
    backgroundColor: '#F7F4FF',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  panel.loadFile(path.join(__dirname, 'panel', 'index.html'));
  panel.on('closed', () => {
    panel = null;
    // 刚填完档案的第一次，出来时教一下怎么用
    if (svc && computeHealthState().hasProfile) setTimeout(startOnboarding, 700);
  });
  panel.webContents.on('did-finish-load', () => pushHealth());
}

// ---------------------------------------------------------------- 托盘

function centerOnScreen() {
  if (!win || win.isDestroyed()) return;
  const { workArea } = screen.getPrimaryDisplay();
  win.setPosition(
    Math.round(workArea.x + workArea.width / 2 - WIN_W / 2),
    Math.round(workArea.y + workArea.height / 2 - WIN_H / 2)
  );
}

function buildTray() {
  // 会议开关切换后会重建菜单，旧托盘必须先销毁，否则会堆出好几个图标
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
    tray = null;
  }

  // macOS 用 template 图（系统自动适配明暗），Windows 用彩色小图标
  const iconFile = process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
  const iconPath = path.join(__dirname, '..', 'assets', iconFile);
  let image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    // 打包时漏了 assets/ 就会走到这里：托盘没了就等于退不出去，喊一声
    console.warn('[tray] 托盘图标读不到:', iconPath);
    image = nativeImage.createEmpty();
  } else if (process.platform === 'darwin') {
    image.setTemplateImage(true);
  }

  tray = new Tray(image);
  const nm = currentName();
  tray.setToolTip(nm || '工位崽');

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '健康档案…', click: openPanel },
      {
        label: '会议中（全部静音）',
        type: 'checkbox',
        checked: !!(svc && svc.state().prefs.meeting),
        click: (item) => setMeeting(item.checked),
      },
      { type: 'separator' },
      {
        label: '显示 / 隐藏',
        click: () => {
          if (!win) return;
          win.isVisible() ? win.hide() : win.show();
        },
      },
      {
        label: '总在最前',
        type: 'checkbox',
        checked: true,
        click: (item) => {
          if (!win) return;
          win.setAlwaysOnTop(item.checked, 'floating');
        },
      },
      { label: '回到屏幕中央', click: centerOnScreen },
      { type: 'separator' },
      { label: '退出', click: () => app.quit() },
    ])
  );
}

// ---------------------------------------------------------------- IPC

ipcMain.on('pet:mask', (_event, payload) => {
  const bytes = ArrayBuffer.isView(payload)
    ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
    : null;
  if (bytes && bytes.length === MASK_RES * MASK_RES) mask = bytes;
});

ipcMain.on('pet:drag-start', () => startDrag());
ipcMain.on('pet:drag-end', () => endDrag());
ipcMain.on('panel:open', () => openPanel());

// ---------------------------------------------------------------- 右键菜单
// 原生 Menu.popup() 是系统渲染的，样式改不了，跟 App 的视觉是两套语言。
// 所以这里自己开一个透明无边框小窗口，用 HTML 画菜单。

let menuWin = null;

/** 菜单项。id 用来在 main 里派发动作，界面只管显示。 */
function buildPetMenu() {
  const s = computeHealthState();
  const topPick = s.hasProfile ? recommendFor(s.slot.slot, s.prefs.scene).cards[0] : null;
  return [
    {
      id: 'quicklog',
      label: '记一笔',
      sub: topPick ? topPick.name : '暂无推荐',
      hint: topPick ? `${topPick.kcal} kcal` : '',
      disabled: !topPick,
      lead: true,
    },
    { type: 'sep' },
    {
      id: 'meeting',
      type: 'check',
      checkSlot: true,
      checked: !!s.prefs.meeting,
      label: '会议中（全部静音）',
    },
    { type: 'sep' },
    { id: 'profile', label: '健康档案…' },
    { id: 'recent', label: '刚才吃了什么…' },
    { type: 'sep' },
    { id: 'center', label: '回到屏幕中央' },
    { id: 'quit', label: '退出' },
  ];
}

function runMenuAction(id) {
  if (id === 'quicklog') {
    const s = computeHealthState();
    if (!s.hasProfile) return;
    const pick = recommendFor(s.slot.slot, s.prefs.scene).cards[0];
    if (!pick) return;
    svc.log({ comboId: pick.id, slot: s.slot.slot });
    pushHealth();
    say(`记好了：${pick.name} ${pick.kcal}kcal`, 3200);
  } else if (id === 'meeting') {
    setMeeting(!svc.state().prefs.meeting);
  } else if (id === 'profile' || id === 'recent') {
    openPanel();
  } else if (id === 'center') {
    centerOnScreen();
  } else if (id === 'quit') {
    app.quit();
  }
}

function closeMenu() {
  menuOpen = false;
  if (menuWin && !menuWin.isDestroyed()) menuWin.hide();
  // 关掉菜单后光标监听会自己恢复穿透判定，这里不用额外处理
}

function ensureMenuWin() {
  if (menuWin && !menuWin.isDestroyed()) return menuWin;
  menuWin = new BrowserWindow({
    width: 296,
    height: 220,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false, // 阴影自己画在 CSS 里，窗口自带的会发灰
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'menu', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  menuWin.loadFile(path.join(__dirname, 'menu', 'index.html'));
  menuWin.on('closed', () => {
    menuWin = null;
  });
  return menuWin;
}

function openPetMenu() {
  if (!win || win.isDestroyed()) return;
  const items = buildPetMenu();

  menuOpen = true;
  setIgnore(false);

  const mw = ensureMenuWin();
  const pt = cursorPoint();
  const area = screen.getDisplayNearestPoint(pt).workArea;

  // 窗口四周留了 10px 给阴影，所以卡片左上角正好落在光标上
  const PAD = 10;
  const size = mw.getBounds();
  const pos = clampToArea({ x: pt.x - PAD, y: pt.y - PAD }, { width: size.width, height: size.height }, area, 4);

  mw.setPosition(Math.round(pos.x), Math.round(pos.y));
  mw.showInactive();

  const send = () => mw.webContents.send('menu:items', items);
  if (mw.webContents.isLoading()) mw.webContents.once('did-finish-load', send);
  else send();

  // 需要键盘焦点（↑↓/Enter/Esc），但要等窗口出来再抢
  setTimeout(() => {
    if (menuWin && !menuWin.isDestroyed() && menuOpen) menuWin.focus();
  }, 30);
}

ipcMain.on('pet:menu', () => openPetMenu());

ipcMain.on('menu:resize', (_e, height) => {
  if (!menuWin || menuWin.isDestroyed()) return;
  const h = Math.max(60, Math.min(Number(height) || 200, 640));
  const b = menuWin.getBounds();
  if (b.height === h) return;
  // 变高时向下长，超出屏幕再往上顶
  const area = screen.getDisplayNearestPoint({ x: b.x, y: b.y }).workArea;
  const y = Math.min(b.y, area.y + area.height - h - 4);
  menuWin.setBounds({ x: b.x, y: Math.max(area.y + 4, y), width: b.width, height: h });
});

ipcMain.on('menu:pick', (_e, id) => {
  closeMenu();
  runMenuAction(id);
});

ipcMain.on('menu:dismiss', () => closeMenu());

/** 测试入口：不弹窗口，只导出菜单结构（可选直接触发第一项） */
function dumpMenuForTest() {
  const items = buildPetMenu();
  for (const it of items) {
    console.log(`[menu] ${it.label || '———'}${it.disabled ? '（禁用）' : ''}${it.checked ? '（已勾选）' : ''}`);
  }
  if (process.env.PET_MENU_CLICK) {
    const first = items.find((it) => it.id);
    if (first) runMenuAction(first.id);
    setTimeout(() => {
      const st = svc.state();
      const last = st.entries[st.entries.length - 1];
      console.log(`[menu-click] 已记 ${st.entries.length} 条，最近：${last ? last.name : '无'}`);
      app.quit();
    }, 600);
    return;
  }
  app.quit();
}

ipcMain.handle('health:state', () => svc.state());

ipcMain.handle('health:recommend', (_e, { slot, scene, seed } = {}) => {
  let s = slot || H.currentSlot().slot;
  if (s === 'off') s = 'lunch'; // 深夜以外的时间段，按午饭给个默认值
  return svc.recommendFor(s, scene, seed);
});

ipcMain.handle('health:saveProfile', (_e, profile) => {
  const first = !svc.state().hasProfile;
  const res = svc.saveProfile(profile);
  if (res.ok) {
    pushHealth();
    buildTray(); // 托盘提示语里有名字
    if (first) say('记住了。今天吃什么，我按你的预算挑', 3600);
  }
  return res;
});

ipcMain.handle('health:savePrefs', (_e, prefs) => {
  const next = svc.savePrefs(prefs);
  pushHealth();
  return next;
});

ipcMain.handle('health:log', (_e, args) => {
  const res = svc.log(args);
  if (res.ok) {
    pushHealth();
    say('记下了 ✓', 1800);
  }
  return res;
});

ipcMain.handle('health:logWeight', (_e, kg) => {
  const res = svc.logWeight(kg);
  if (res.ok) {
    pushHealth();
    // 用趋势而不是单个数字来反馈 —— "掉了 0.4kg" 比 "68.2kg" 有意义
    const stats = weightStats(toSeries(res.state.weights), {
      days: 30,
      goal: (res.state.profile && res.state.profile.goal) || 'keep',
      heightCm: res.state.profile && res.state.profile.heightCm,
    });
    if (stats.perWeek !== null) {
      const v = stats.verdict;
      say(`记下了 · ${v.text}`, 4000);
    } else {
      say('记下了 ✓', 1800);
    }
  }
  return res;
});

ipcMain.handle('health:unlog', (_e, id) => {
  const next = svc.unlog(id);
  pushHealth();
  return next;
});

// ---------------------------------------------------------------- 生命周期

/**
 * 改名前 dev 模式的存档落在 appData/Electron（Electron 的默认名）。
 * setName 之后路径变成 appData/工位崽，老存档会"凭空消失"，所以第一次启动时搬一次。
 *
 * 两处保守：只搬 dev（打包版没有别的来源）；搬之前先看内容像不像我们的存档 ——
 * appData/Electron 是所有 Electron 开发应用共用的默认目录，不能盲抄别人的 state.json。
 */
function migrateLegacyUserData() {
  if (app.isPackaged) return;
  const target = path.join(app.getPath('userData'), 'state.json');
  // PET_LEGACY_UD 是给测试用的：沙箱里改不了真的 appData，只能指一个假目录来跑这段
  const legacyDir = process.env.PET_LEGACY_UD || path.join(app.getPath('appData'), 'Electron');
  const legacy = path.join(legacyDir, 'state.json');
  if (fs.existsSync(target) || !fs.existsSync(legacy)) return;
  try {
    const raw = JSON.parse(fs.readFileSync(legacy, 'utf-8'));
    if (!raw || (!('prefs' in raw) && !('logs' in raw))) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(legacy, target);
  } catch (err) {
    console.error('[store] 旧存档搬迁失败，按新用户处理:', err.message);
  }
}

// 单实例：宠物重复启动会叠出好几只
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      win.show();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    if (process.platform === 'darwin') {
      app.setActivationPolicy('accessory');
      app.dock?.hide();
    }

    if (process.platform === 'darwin') {
      app.setAboutPanelOptions({
        applicationName: APP_NAME,
        applicationVersion: app.getVersion(),
        copyright: `© ${new Date().getFullYear()} ${APP_NAME}`,
      });
    }

    migrateLegacyUserData();
    store = createStore(app.getPath('userData'));
    svc = createHealthService(store);

    createWindow();
    buildTray();
    startCursorWatch();

    reminderTimer = setInterval(tickReminder, 60 * 1000);
    breakTimer = setInterval(tickBreaks, BREAK_FAST ? 1000 : 30 * 1000);
    breakTickAt = Date.now();

    app.on('activate', () => {
      if (!win) createWindow();
      else win.show();
    });
  });

  app.on('window-all-closed', () => {
    // 托盘常驻，不自动退出；要退就走托盘菜单
  });

  app.on('before-quit', () => {
    for (const t of [cursorTimer, dragTimer, reminderTimer, breakTimer]) clearInterval(t);
    cursorTimer = dragTimer = reminderTimer = breakTimer = null;
    // 菜单/面板是常驻窗口，退出时显式销毁，别让它们拖住进程
    for (const w of [menuWin, panel]) {
      if (w && !w.isDestroyed()) w.destroy();
    }
  });
}