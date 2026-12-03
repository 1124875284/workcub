'use strict';

// 窗口和屏幕的几何关系（纯函数，方便单测）

/** 至少要露出这么多像素，否则用户就找不回这只崽了 */
const VISIBLE_MARGIN = 72;

/**
 * 把窗口坐标夹到"至少露出 MAROIN 像素"的范围内。
 * 允许宠物挂半个身子在屏幕外 —— 那是这类应用常见的用法，但不能让它彻底消失。
 *
 * @param {{x:number,y:number}} pos 目标位置
 * @param {{width:number,height:number}} size 窗口尺寸
 * @param {{x:number,y:number,width:number,height:number}} area 屏幕工作区
 * @param {number} [margin]
 */
function clampToArea(pos, size, area, margin = VISIBLE_MARGIN) {
  const minX = area.x - size.width + margin;
  const maxX = area.x + area.width - margin;
  const minY = area.y - size.height + margin;
  const maxY = area.y + area.height - margin;

  const x = Math.min(maxX, Math.max(minX, Math.round(pos.x)));
  const y = Math.min(maxY, Math.max(minY, Math.round(pos.y)));
  return { x, y };
}

/**
 * 这个位置还能不能被用户看见（用来判断"上次存的位置还算不算数"）。
 * 显示器拔掉、换分辨率之后，存下来的坐标可能完全在屏幕外。
 */
function isVisibleEnough(pos, size, area, margin = VISIBLE_MARGIN) {
  const overlapX = Math.min(pos.x + size.width, area.x + area.width) - Math.max(pos.x, area.x);
  const overlapY = Math.min(pos.y + size.height, area.y + area.height) - Math.max(pos.y, area.y);
  return overlapX >= margin && overlapY >= margin;
}

module.exports = { clampToArea, isVisibleEnough, VISIBLE_MARGIN };