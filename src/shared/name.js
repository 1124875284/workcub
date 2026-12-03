'use strict';

// ============================================================================
// 宠物名字
//
// 名字不是用户起的，是按档案里的性别定的：男 → 小帅，女 → 小美。
// 它得有名字，说话才像"某个人在提醒你"，而不是一个弹窗在弹字。
// ============================================================================

const NAMES = {
  male: '小帅',
  female: '小美',
};

/** 没有档案（还不知道性别）时返回空串，界面上就不显示名字 */
function petName(profile) {
  if (!profile || !profile.sex) return '';
  return NAMES[profile.sex] || '';
}

/**
 * 台词里的 {n} 换成名字。
 * 还没有档案（不知道性别）就退回第一人称"我"——直接删掉会变成
 * "觉得你该起来了"，主语没了，句子不通。
 */
function fill(text, name) {
  if (!text) return '';
  return text.replace(/\{n\}/g, name || '我');
}

module.exports = { NAMES, petName, fill };