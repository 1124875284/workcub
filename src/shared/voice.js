'use strict';

// 注意：这段必须包在 IIFE 里。
// 传统 <script> 共享顶层词法作用域，直接写 const LINES 会和
// renderer.js 里解构出来的 LINES 撞名，整段渲染脚本会静默不执行。
(function () {

// 宠物说的话。
//
// 一条硬规矩：**吐槽行为，不吐槽身体**。
// 「点奶茶之前先想想我」可以，「你胖了」不行。
// 这条规矩写在 README 里容易忘，所以放在这里由测试守着。

// 带 {n} 的句子会换成宠物名字（小帅 / 小美），没档案时名字为空、句子自然收缩
const LINES = [
  '又是周一，我懂',
  '你摸鱼我摸鱼，咱俩一样',
  '刚才那个会，听着就困',
  '点奶茶之前，先想想我',
  '我这条命是你养的，别乱吃',
  '坐了两小时了，起来倒杯水',
  '别拖我，我在忙（并没有）',
  '外卖备注写"少油"，真的有用',
  '牛马也有下班的时候，你先别急着续',
];

const LINES_OVER = [
  '这热量…是三个人的吧',
  '今天超了，晚饭清粥小菜吧',
  '我肚子都圆了，你满意了？',
  '这顿吃得不像牛马，像东家',
];

const LINES_GOOD = ['不错，稳得住', '按这个节奏，晚饭还有余地', '很有自制力，我敬你一杯无糖茶'];

/**
 * 随机挑一句，且不和上一句重复。
 * 纯随机会连着蹦两句一样的，听起来像卡带。
 */
function pickLine(pool, last) {
  if (!pool || !pool.length) return '';
  if (pool.length === 1) return pool[0];
  let v = pool[(Math.random() * pool.length) | 0];
  for (let i = 0; i < 6 && v === last; i++) {
    v = pool[(Math.random() * pool.length) | 0];
  }
  return v;
}

// 被摸头时的回应。它每天催你三次，你得有办法回应它一下，
// 不然它就是个会动的通知。
const LINES_PAT = ['嗯……再来一下', '就这一下啊？', '你手有点凉', '摸头不能抵卡路里', '行了，快去干活'];

// 起身 / 喝水。建议性质的提醒，错过也无所谓，所以只出气泡不挂角标。
const LINES_STAND = [
  '坐满一阵了，起来走两步',
  '腰：谢谢你，现在请站起来',
  '站起来接杯水，顺便看会儿窗外',
  '腿麻了没？动一下',
  '{n}觉得你该起来走两步了',
  '牛马也得起来走两步，腰椎不等人',
];
const LINES_WATER = [
  '喝口水',
  '杯子该续上了',
  '水杯在你左手边（大概）',
  '别等渴了才想起来',
  '{n}盯着你的水杯呢',
  '牛马喝水，天经地义',
];
const LINES_BOTH = ['起来走两步，顺便接杯水', '站起来，把这杯水解决掉', '{n}建议：起来走走，顺手接杯水'];

const ALL = [...LINES, ...LINES_OVER, ...LINES_GOOD, ...LINES_PAT, ...LINES_STAND, ...LINES_WATER, ...LINES_BOTH];

const api = {
  LINES,
  LINES_OVER,
  LINES_GOOD,
  LINES_PAT,
  LINES_STAND,
  LINES_WATER,
  LINES_BOTH,
  ALL,
  pickLine,
};

if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.Voice = api;
})();