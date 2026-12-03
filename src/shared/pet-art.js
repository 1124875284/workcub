/* global window */
/**
 * 宠物美术（浏览器端共用）—— 「搞笑滑稽」风格
 *
 * 设计原则：
 * 1. 体型夸张化：瘦的时候又细又长还显可怜，胖的时候整个变成一颗球，眼睛被肉挤小
 * 2. 只改变比例，不改变"这是同一只宠物" —— 五官位置关系固定
 * 3. 表情系统（mood）：idle / happy / shock / smug / sleep / stuffed
 *    吐槽的是行为（点了奶茶），不是身体
 *
 * 宠物窗口和健康面板共用这一份，保证两处看到的体型是同一个。
 */
(function (global) {
  'use strict';

  const TAU = Math.PI * 2;

  function clamp01(n) {
    return Math.max(0, Math.min(1, n));
  }

  function geometry(plump) {
    const p = clamp01(plump);
    return {
      p,
      kx: 0.82 + 0.54 * p, // 头部横向  0.82 → 1.36
      ky: 0.9 + 0.28 * p, // 头部纵向  0.90 → 1.18（跟着圆起来，不然会压成扁饼）
      bodyRx: 44 + 52 * p, // 身体宽    44 → 96
      bodyRy: 44 + 24 * p, // 身体高    44 → 68
      footDx: 34 + 18 * p,
      eyeRy: 1 - 0.3 * p, // 越胖眼睛被挤得越扁
      eyeDx: 34 - 2 * p,
      footY: 92 + (44 + 24 * p) - 6, // 脚要能在身体下面露出来
    };
  }

  function bodyGradient(ctx) {
    const g = ctx.createLinearGradient(0, -95, 0, 160);
    g.addColorStop(0, '#E4DBFF');
    g.addColorStop(0.55, '#C9B6FB');
    g.addColorStop(1, '#9F84EE');
    return g;
  }

  // ------------------------------------------------------------------ 身体

  function drawBody(ctx, G) {
    // 顺序：溢出圈 → 脚 → 身体。这样胖的时候肚子会从下面溢出来一圈，
    // 脚还能在身体边缘露出一点
    if (G.p > 0.62) {
      const over = (G.p - 0.62) / 0.38;
      ctx.fillStyle = 'rgba(152, 124, 236, 0.75)';
      ctx.beginPath();
      ctx.ellipse(0, 100, G.bodyRx * (0.9 + 0.16 * over), G.bodyRy * (0.86 + 0.16 * over), 0, 0, TAU);
      ctx.fill();
    }

    ctx.fillStyle = '#9B80EE';
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(dir * G.footDx, G.footY, 20 + 6 * G.p, 12, 0, 0, TAU);
      ctx.fill();
    }

    ctx.fillStyle = bodyGradient(ctx);
    ctx.beginPath();
    ctx.ellipse(0, 92, G.bodyRx, G.bodyRy, 0, 0, TAU);
    ctx.fill();
  }

  function drawEars(ctx, G) {
    const droop = G.p; // 越胖耳朵越往两边塌
    ctx.fillStyle = bodyGradient(ctx);
    for (const dir of [-1, 1]) {
      const bx = dir * (82 - 10 * droop);
      const tipX = dir * 44;
      const tipY = -118 + 16 * droop;
      ctx.beginPath();
      ctx.moveTo(bx, -38);
      ctx.quadraticCurveTo(bx - dir * 8, -104 + 10 * droop, tipX, tipY);
      ctx.quadraticCurveTo(dir * 30, -92, dir * 16, -66);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255, 168, 190, 0.55)';
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(dir * 70, -46);
      ctx.quadraticCurveTo(dir * 64, -94, dir * 47, -103);
      ctx.quadraticCurveTo(dir * 38, -84, dir * 30, -66);
      ctx.closePath();
      ctx.fill();
    }
  }

  function drawHead(ctx) {
    ctx.fillStyle = bodyGradient(ctx);
    ctx.beginPath();
    ctx.ellipse(0, 0, 90, 84, 0, 0, TAU);
    ctx.fill();

    const g = ctx.createRadialGradient(-28, -48, 6, -28, -48, 100);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(0, 0, 90, 84, 0, 0, TAU);
    ctx.fill();
  }

  // ------------------------------------------------------------------ 表情

  const INK = '#3A2E55';

  function drawEyes(ctx, G, { mood, lookX, lookY, open }) {
    const ex = G.eyeDx;

    for (const dir of [-1, 1]) {
      const x = dir * ex + lookX;
      const y = -4 + lookY;

      if (mood === 'happy') {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 4.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(x, y + 5, 9, Math.PI * 1.1, Math.PI * 1.9);
        ctx.stroke();
        continue;
      }

      if (mood === 'sleep') {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.arc(x, y - 2, 9, Math.PI * 0.15, Math.PI * 0.85);
        ctx.stroke();
        continue;
      }

      if (mood === 'smug' && dir === -1) {
        // 眯一只眼
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x - 9, y + 1);
        ctx.lineTo(x + 9, y + 1);
        ctx.stroke();
        continue;
      }

      if (mood === 'shock') {
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.ellipse(x, y, 14, 14 * Math.max(0.15, open), 0, 0, TAU);
        ctx.fill();
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.ellipse(x, y, 4.5, 4.5 * Math.max(0.15, open), 0, 0, TAU);
        ctx.fill();
        continue;
      }

      // 默认：圆眼 + 高光
      const ry = 12.5 * G.eyeRy * Math.max(0.08, open);
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.ellipse(x, y, 11.5, Math.max(1.4, ry), 0, 0, TAU);
      ctx.fill();

      if (open > 0.5) {
        ctx.fillStyle = 'rgba(255,255,255,0.9)';
        ctx.beginPath();
        ctx.arc(x + 4, y - 5, 3.4, 0, TAU);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x - 4, y + 5, 1.7, 0, TAU);
        ctx.fill();
      }
    }
  }

  function drawMouth(ctx, { mood }) {
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';

    if (mood === 'happy') {
      ctx.beginPath();
      ctx.moveTo(-13, 22);
      ctx.quadraticCurveTo(0, 40, 13, 22);
      ctx.closePath();
      ctx.fill();
      return;
    }

    if (mood === 'shock') {
      ctx.beginPath();
      ctx.ellipse(0, 28, 7, 9, 0, 0, TAU);
      ctx.fill();
      return;
    }

    if (mood === 'smug') {
      ctx.beginPath();
      ctx.moveTo(-11, 28);
      ctx.quadraticCurveTo(2, 34, 13, 22);
      ctx.stroke();
      return;
    }

    if (mood === 'sleep') {
      ctx.beginPath();
      ctx.moveTo(-8, 30);
      ctx.quadraticCurveTo(0, 34, 8, 30);
      ctx.stroke();
      return;
    }

    if (mood === 'stuffed') {
      // 吃撑了的波浪嘴
      ctx.beginPath();
      ctx.moveTo(-14, 28);
      ctx.quadraticCurveTo(-7, 22, 0, 28);
      ctx.quadraticCurveTo(7, 34, 14, 28);
      ctx.stroke();
      return;
    }

    ctx.beginPath();
    ctx.moveTo(-9, 26);
    ctx.quadraticCurveTo(0, 34, 9, 26);
    ctx.stroke();
  }

  function drawDeco(ctx, G, { mood, t }) {
    if (mood === 'stuffed' || mood === 'shock') {
      // 汗滴：贴在头的右外侧，别压到耳朵
      const bob = Math.sin((t || 0) / 260) * 2;
      ctx.fillStyle = 'rgba(90, 170, 230, 0.85)';
      ctx.beginPath();
      ctx.moveTo(96, -56 + bob);
      ctx.quadraticCurveTo(106, -40 + bob, 96, -34 + bob);
      ctx.quadraticCurveTo(86, -40 + bob, 96, -56 + bob);
      ctx.fill();
    }

    if (mood === 'happy') {
      // 小星星
      ctx.fillStyle = 'rgba(255, 214, 102, 0.95)';
      for (const [sx, sy, r] of [
        [-96, -62, 7],
        [100, -50, 5.5],
      ]) {
        ctx.beginPath();
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * TAU + (t || 0) / 1200;
          ctx.lineTo(sx + Math.cos(a) * r * 1.9, sy + Math.sin(a) * r * 1.9);
          const a2 = a + TAU / 8;
          ctx.lineTo(sx + Math.cos(a2) * r * 0.55, sy + Math.sin(a2) * r * 0.55);
        }
        ctx.closePath();
        ctx.fill();
      }
    }

    if (mood === 'sleep') {
      ctx.fillStyle = 'rgba(90,70,140,0.8)';
      ctx.font = '700 20px -apple-system, "PingFang SC", sans-serif';
      const z = ((t || 0) / 900) % 1;
      ctx.globalAlpha = 1 - z;
      ctx.fillText('z', 96, -60 - z * 22);
      ctx.globalAlpha = 1;
    }
  }

  // ------------------------------------------------------------------ 入口

  /**
   * 画一只宠物，铺满给定画布。
   * @param {CanvasRenderingContext2D} ctx
   * @param {{w:number,h:number,dpr?:number,t?:number,plump?:number,squish?:number,
   *          mood?:string,gaze?:{x:number,y:number},blink?:number}} o
   */
  function draw(ctx, o) {
    const {
      w,
      h,
      dpr = 1,
      t = 0,
      plump = 0.55,
      squish = 0,
      mood = 'idle',
      gaze = { x: 0, y: 0 },
      blink = 1,
    } = o;

    const G = geometry(plump);
    const open = mood === 'sleep' ? 0.05 : Math.max(0.08, blink);

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const breath = mood === 'sleep' ? Math.sin(t / 1400) * 0.03 : Math.sin(t / 750) * 0.016;
    const sy = 1 + breath - 0.16 * squish;
    const sx = 1 - breath * 0.5 + 0.11 * squish;

    ctx.save();
    ctx.translate(w / 2, h - 40);
    ctx.scale(sx, sy);
    ctx.translate(0, -145);

    drawBody(ctx, G);

    ctx.save();
    ctx.scale(G.kx, G.ky);
    drawEars(ctx, G);
    drawHead(ctx);
    drawEyes(ctx, G, {
      mood,
      lookX: Math.max(-1, Math.min(1, gaze.x)) * 4,
      lookY: Math.max(-1, Math.min(1, gaze.y)) * 3,
      open,
    });
    // 腮帮子试过做成一圈鼓包，结果像贴了两块创可贴，删掉。
    // 胖瘦靠轮廓（头宽/身体宽/眼睛被挤扁）+ 底部溢出的那圈肚子表达，够了。
    ctx.fillStyle = 'rgba(255, 140, 170, 0.38)';
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.ellipse(dir * 63, 20, 16 + 4 * G.p, 10 + 2 * G.p, 0, 0, TAU);
      ctx.fill();
    }
    drawMouth(ctx, { mood });

    drawDeco(ctx, G, { mood, t });
    ctx.restore();
    ctx.restore();
  }

  global.PetArt = { draw, geometry };
})(typeof window !== 'undefined' ? window : globalThis);