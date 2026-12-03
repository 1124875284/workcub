'use strict';

const fs = require('node:fs');
const path = require('node:path');

// ============================================================================
// 极简 JSON 持久化：原子写入 + 内存缓存
// 数据量很小（档案 + 每天的打卡），不值得上 sqlite
// ============================================================================

const DEFAULT_STATE = {
  profile: null,
  prefs: {
    sizeFollowsWeight: true, // 体型是否跟随体重，必须给用户关掉的选项
    scene: '外卖',
    dislikes: [],
    breaks: true, // 起身 / 喝水提醒
    meeting: false, // 会议模式：全部提醒静默
  },
  logs: {}, // { 'YYYY-MM-DD': [ {id, comboId, name, kcal, protein, slot, at} ] }
  weights: {}, // { 'YYYY-MM-DD': 68.2 } 体重历史，一天最多一条
  reminders: {}, // { 'YYYY-MM-DD': ['lunch'] }
  ui: {}, // { petX, petY } 宠物上次停的位置
  pending: {}, // { 'YYYY-MM-DD': [{ slot, at }] } 没处理的提醒，等用户打开面板
  onboarded: false, // 是否已经告诉过用户"点我可以打开面板"  
};

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function createStore(dir) {
  const file = path.join(dir, 'state.json');
  let state = structuredClone(DEFAULT_STATE);

  try {
    if (fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf-8'));
      state = deepMerge(DEFAULT_STATE, raw);
    }
  } catch (err) {
    // 存档坏了不能让工位崽起不来，备份一份然后用默认值
    console.error('[store] 读取失败，已重置:', err.message);
    try {
      fs.renameSync(file, `${file}.broken-${Date.now()}`);
    } catch {
      /* 备份失败就随它去 */
    }
  }

  function flush() {
    const tmp = `${file}.tmp`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2));
    fs.renameSync(tmp, file); // 原子替换，避免写一半断电留下半个 json
  }

  return {
    get: () => state,
    set(patch) {
      state = deepMerge(state, patch);
      flush();
      return state;
    },
    replace(next) {
      state = deepMerge(DEFAULT_STATE, next);
      flush();
      return state;
    },
    flush,
    file,
  };
}

module.exports = { createStore, DEFAULT_STATE };