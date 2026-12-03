'use strict';

// ============================================================================
// 自绘右键菜单
//
// 原生 Menu.popup() 是系统画的，改不了样式，跟整个 App 的视觉是两套语言。
// 这个窗口就是一个菜单卡片：键盘可操作、点外面关掉、高度按内容自适应。
// ============================================================================

const menuEl = document.getElementById('menu');
const PAD = 10; // 与 body padding 保持一致

let items = [];
let activeIndex = -1;

function selectable(i) {
  const it = items[i];
  return !!it && it.type !== 'sep' && !it.disabled;
}

function moveActive(step) {
  if (!items.length) return;
  let i = activeIndex;
  for (let n = 0; n < items.length; n++) {
    i = (i + step + items.length) % items.length;
    if (selectable(i)) {
      setActive(i);
      return;
    }
  }
}

function setActive(i) {
  activeIndex = i;
  [...menuEl.children].forEach((el, idx) => el.classList.toggle('active', idx === i));
}

function render(list) {
  items = list || [];
  menuEl.textContent = '';

  items.forEach((it, i) => {
    if (it.type === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'sep';
      menuEl.appendChild(sep);
      return;
    }

    const row = document.createElement('div');
    row.className = 'item';
    if (it.type === 'check') row.classList.add('checked', 'has-check');
    if (it.type === 'check' || it.checkSlot) row.classList.add('has-check');
    if (it.checked) row.classList.add('checked');
    if (it.disabled) row.classList.add('disabled');
    if (it.lead) row.classList.add('lead');
    row.setAttribute('role', 'menuitem');

    if (it.checkSlot) {
      const box = document.createElement('span');
      box.className = 'check';
      row.appendChild(box);
    }

    if (it.sub) {
      // 主操作项：小标题 + 菜名两行，避免长名字被截断或在词中间折行
      const col = document.createElement('div');
      col.className = 'col';

      const top = document.createElement('div');
      top.className = 'row1';
      const kicker = document.createElement('span');
      kicker.className = 'label kicker';
      kicker.textContent = it.label;
      top.appendChild(kicker);
      if (it.hint) {
        const hint = document.createElement('span');
        hint.className = 'hint';
        hint.textContent = it.hint;
        top.appendChild(hint);
      }

      const sub = document.createElement('div');
      sub.className = 'sub';
      sub.textContent = it.sub;

      col.appendChild(top);
      col.appendChild(sub);
      row.appendChild(col);
    } else {
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = it.label;
      row.appendChild(label);

      if (it.hint) {
        const hint = document.createElement('span');
        hint.className = 'hint';
        hint.textContent = it.hint;
        row.appendChild(hint);
      }
    }

    row.addEventListener('mouseenter', () => {
      if (!it.disabled) setActive(i);
    });
    row.addEventListener('click', () => pick(i));

    menuEl.appendChild(row);
  });

  // 让主进程把窗口调整到刚好装下
  requestAnimationFrame(() => {
    const h = Math.ceil(menuEl.getBoundingClientRect().height + PAD * 2 + 2);
    window.menuAPI.resize(h);

    // 默认高亮第一项，键盘能直接用
    const first = items.findIndex((_, i) => selectable(i));
    if (first >= 0) setActive(first);

    // 「记一笔」之后是会议开关，焦点留在第一项更顺手
    document.body.focus();
  });
}

function pick(i) {
  const it = items[i];
  if (!it || it.disabled || it.type === 'sep') return;
  window.menuAPI.pick(it.id);
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    moveActive(1);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    moveActive(-1);
  } else if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    if (activeIndex >= 0) pick(activeIndex);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    window.menuAPI.dismiss();
  }
});

// 点在卡片外面 = 关掉
document.addEventListener('mousedown', (e) => {
  if (!menuEl.contains(e.target)) window.menuAPI.dismiss();
});

// 窗口失焦也关掉（点了别的应用）
window.addEventListener('blur', () => window.menuAPI.dismiss());

window.menuAPI.onItems(render);