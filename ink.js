'use strict';

/* =========================================================
   필기 (애플펜슬·마우스): 공부 모드에서 블록 위에 덧씌우는 레이어
   - 획은 블록마다 b.ink = [{ t: 'pen'|'hl', c: 색, w: 굵기, p: [x, y, 압력, x, y, 압력, …] }]
   - 좌표 단위: 블록 왼쪽 위 기준 CSS px(글자 확대 전). 글자 확대(가+/가−)를 하면 글자와 같이 커지고,
     창 폭이 바뀌어도 글자 크기는 그대로라 위치가 유지됨 (단, 줄바꿈 위치가 바뀌면 어긋날 수 있음)
   - 필기 여백 블록(space)도 같은 방식. 아래쪽 끝까지 쓰면 여백이 저절로 늘어남
   - 되돌리기는 편집 모드와 같은 기록(Editor.undo)을 씀
   ========================================================= */
const INK_COLORS = ['#1f2328', '#d93025', '#1a73e8', '#188038', '#8430ce'];
const HL_COLORS = ['#ffe14d', '#7ee081', '#7cc4ff', '#ff9ecd', '#ffb35c'];
const SVG_NS = 'http://www.w3.org/2000/svg';

const Ink = {
  on: false, tool: 'pen', finger: false, show: true,
  pen: { c: INK_COLORS[0], w: 2.5 },   // 굵기: px
  hl: { c: HL_COLORS[0], w: 18 },
  eraserR: 12,                         // 지우개 반지름 (화면 px)
  eraseMode: 'part',                   // 'part' 닿은 부분만 · 'stroke' 닿은 획 통째로
  cur: null, ate: false, blocked: false,

  init() {
    try { Object.assign(this, JSON.parse(localStorage.getItem('sn-ink') || '{}')); } catch (e) { /* 기본값 */ }
    this.on = false;
    document.body.classList.toggle('ink-hidden', !this.show);
    const sc = $('#scroller');
    const usable = e => this.on && S.mode === 'study' && S.note && !S.view && (e.pointerType !== 'touch' || this.finger);

    sc.addEventListener('pointerdown', e => {
      this.ate = false;
      if (!usable(e) || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (e.target.closest('.pager-bar, .pop, button, input, a')) return;
      if (this.cur) this.end(); // 다른 손가락·펜이 끼어들면 앞 획은 마무리
      this.ate = true;
      e.preventDefault(); // 글자 선택 대신 그리기
      if (this.tool === 'eraser') { this.cur = { pid: e.pointerId, erase: true, hit: 0, last: null }; this.ring(e); this.erase(e); return; }
      const el = this.blockAt(e.clientX, e.clientY);
      if (!el) return;
      if (el.classList.contains('has-fold') && !el.classList.contains('open')) { toast('접힌 블록은 펼친 뒤에 필기하세요'); return; }
      const b = S.note.blocks.find(x => x.id === el.dataset.id);
      if (!b) return;
      const o = this.tool === 'hl' ? this.hl : this.pen;
      const st = { t: this.tool, c: o.c, w: o.w, p: [] };
      this.cur = { pid: e.pointerId, b, el, st, path: null, pressure: e.pointerType === 'pen' };
      this.addPt(e);
      this.paint();
    });
    addEventListener('pointermove', e => {
      const c = this.cur;
      if (this.on && this.tool === 'eraser' && e.pointerType !== 'touch') this.ring(e); // 지우개 크기 미리 보기
      if (!c || e.pointerId !== c.pid) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      if (c.erase) { (evs.length ? evs : [e]).forEach(ev => this.erase(ev)); return; }
      (evs.length ? evs : [e]).forEach(ev => this.addPt(ev));
      if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); });
    });
    const end = e => { if (this.cur && e.pointerId === this.cur.pid) this.end(); };
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);

    // 펜(또는 손가락 필기)일 때 스크롤·쪽 넘기기 대신 그리기. 손가락은 평소처럼 스크롤
    const block = e => {
      this.blocked = false;
      if (!this.on || S.mode !== 'study' || !S.note) return;
      const t = e.touches[0];
      if (t && (this.finger || t.touchType === 'stylus') && e.cancelable) { e.preventDefault(); this.blocked = true; }
    };
    sc.addEventListener('touchstart', block, { passive: false });
    sc.addEventListener('touchmove', block, { passive: false });
    // 그리던 펜을 뗄 때 생기는 클릭(영어 보기·접기 등)은 무시
    sc.addEventListener('click', e => { if (this.ate) { e.stopPropagation(); e.preventDefault(); this.ate = false; } }, true);
    document.addEventListener('keydown', e => {
      if (!this.on || S.mode !== 'study' || !(e.metaKey || e.ctrlKey) || e.target.closest('input, textarea, [contenteditable], .modal')) return;
      if (e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? Editor.redo() : Editor.undo(); }
    });
  },
  savePrefs() {
    try { localStorage.setItem('sn-ink', JSON.stringify({ tool: this.tool, finger: this.finger, show: this.show, pen: this.pen, hl: this.hl, eraserR: this.eraserR, eraseMode: this.eraseMode })); } catch (e) { /* ignore */ }
  },

  /* ---------- 좌표 ---------- */
  // 그 자리의 블록. 블록 사이 틈이면 위아래로 가장 가까운 블록
  blockAt(x, y) {
    const els = $$('#page > .sblk');
    let best = null, bd = Infinity;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d < bd) { bd = d; best = el; }
      if (!d) break;
    }
    return bd < 80 ? best : null;
  },
  // 화면 좌표 → 블록 좌표 (확대 배율까지 반영: 레이어 SVG의 실제 크기로 잼)
  toLocal(el, cx, cy) {
    const r = this.layer(el).getBoundingClientRect(), k = 100 / Math.max(.01, r.width);
    return [(cx - r.left) * k, (cy - r.top) * k, k];
  },
  addPt(e) {
    const c = this.cur, [x, y] = this.toLocal(c.el, e.clientX, e.clientY), p = c.st.p, n = p.length;
    if (n && Math.hypot(x - p[n - 3], y - p[n - 2]) < 1.2) return; // 너무 촘촘한 점은 건너뜀
    const pr = c.pressure ? (e.pressure || .5) : .5;
    // 살짝 부드럽게 (손떨림)
    const sx = n ? p[n - 3] + (x - p[n - 3]) * .6 : x, sy = n ? p[n - 2] + (y - p[n - 2]) * .6 : y;
    p.push(+sx.toFixed(1), +sy.toFixed(1), +pr.toFixed(2));
  },
  // 그리는 중인 획을 화면에
  paint() {
    const c = this.cur;
    if (!c || c.erase) return;
    if (!c.path) {
      const svg = this.layer(c.el);
      c.path = this.pathEl(c.st);
      svg.append(c.path);
    } else this.setD(c.path, c.st);
  },
  end() {
    const c = this.cur;
    this.cur = null;
    if (!c) return;
    if (c.erase) { this.ring(null); if (c.hit) { Editor.touch(); Editor.commit(); this.updateUndo(); } return; }
    if (!c.st.p.length) { if (c.path) c.path.remove(); return; }
    this.setD(c.path, c.st);
    (c.b.ink || (c.b.ink = [])).push(c.st);
    // 필기 여백 블록: 아래쪽 끝 가까이까지 쓰면 여백을 늘림
    if (c.b.type === 'space') {
      const bottom = Math.max(...c.st.p.filter((_, i) => i % 3 === 1)), sp = $('.space', c.el), h0 = c.b.height || 140;
      if (sp && bottom > sp.offsetTop + h0 - 60) { c.b.height = h0 + 220; sp.style.height = c.b.height + 'px'; }
    }
    Editor.touch();
    Editor.commit(); // 획 하나 = 되돌리기 한 번
    this.updateUndo();
  },

  /* ---------- 지우개: 닿은 부분만(part) 또는 닿은 획 통째로(stroke) ---------- */
  erase(e) {
    const c = this.cur, R = this.eraserR, to = [e.clientX, e.clientY];
    // 빨리 움직여도 건너뛰는 곳이 없게, 지난 위치부터 반지름의 절반 간격으로 채움
    const pts = [];
    if (c.last) {
      const d = Math.hypot(to[0] - c.last[0], to[1] - c.last[1]), n = Math.max(1, Math.ceil(d / Math.max(2, R / 2)));
      for (let i = 1; i <= n; i++) pts.push([c.last[0] + (to[0] - c.last[0]) * i / n, c.last[1] + (to[1] - c.last[1]) * i / n]);
    } else pts.push(to);
    c.last = to;
    for (const el of $$('#page > .sblk')) {
      const b = S.note.blocks.find(x => x.id === el.dataset.id);
      if (!b || !b.ink || !b.ink.length) continue;
      if (el.classList.contains('has-fold') && !el.classList.contains('open')) continue;
      const r = this.layer(el).getBoundingClientRect(), k = 100 / Math.max(.01, r.width), rad = R * k;
      let ink = b.ink, changed = false;
      for (const [cx, cy] of pts) {
        const x = (cx - r.left) * k, y = (cy - r.top) * k, next = [];
        for (const s of ink) {
          if (!this.hits(s, x, y, rad)) { next.push(s); continue; }
          changed = true;
          if (this.eraseMode === 'part') next.push(...this.cut(s, x, y, rad));
        }
        ink = next;
      }
      if (!changed) continue;
      b.ink = ink;
      c.hit++;
      this.redrawBlock(el, b);
    }
  },
  // 획에서 지우개 원 안에 든 부분을 잘라내고 남은 조각들을 돌려줌
  cut(s, x, y, rad) {
    const p = s.p, r = rad + s.w / 2, step = Math.max(.8, rad / 3), dense = [];
    // 점 사이가 멀면 중간 점을 채워서 원 크기만큼만 깔끔하게 잘리게
    for (let i = 0; i < p.length; i += 3) {
      if (i) {
        const ax = p[i - 3], ay = p[i - 2], ap = p[i - 1], d = Math.hypot(p[i] - ax, p[i + 1] - ay), n = Math.floor(d / step);
        for (let j = 1; j < n; j++) { const t = j / n; dense.push([ax + (p[i] - ax) * t, ay + (p[i + 1] - ay) * t, ap + (p[i + 2] - ap) * t]); }
      }
      dense.push([p[i], p[i + 1], p[i + 2]]);
    }
    const pieces = [];
    let cur = [];
    for (const q of dense) {
      if (Math.hypot(q[0] - x, q[1] - y) <= r) { if (cur.length) pieces.push(cur); cur = []; } else cur.push(q);
    }
    if (cur.length) pieces.push(cur);
    return pieces.filter(pc => pc.length > 1).map(pc => Object.assign({}, s, { p: pc.flatMap(q => [+q[0].toFixed(1), +q[1].toFixed(1), +q[2].toFixed(2)]) }));
  },
  // 지우개 크기를 보여 주는 동그라미 (마우스·펜슬이 가리키는 곳)
  ring(e) {
    let el = this.ringEl;
    if (!e) { if (el) el.style.display = 'none'; return; }
    if (!el) { el = this.ringEl = h('div', { class: 'ink-ring' }); document.body.append(el); }
    const d = this.eraserR * 2;
    Object.assign(el.style, { display: 'block', width: d + 'px', height: d + 'px', left: e.clientX - d / 2 + 'px', top: e.clientY - d / 2 + 'px' });
  },
  hits(s, x, y, rad) {
    const p = s.p, r = rad + s.w / 2;
    if (p.length === 3) return Math.hypot(p[0] - x, p[1] - y) <= r;
    for (let i = 0; i + 3 < p.length; i += 3) {
      const ax = p[i], ay = p[i + 1], bx = p[i + 3], by = p[i + 4], dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
      const t = L ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L)) : 0;
      if (Math.hypot(ax + t * dx - x, ay + t * dy - y) <= r) return true;
    }
    return false;
  },

  /* ---------- 그리기 (SVG: 단위 = 블록의 CSS px, 확대하면 글자와 같이 커짐) ---------- */
  // 블록의 필기 레이어 (없으면 만듦)
  layer(el) {
    let svg = el.querySelector(':scope > svg.ink');
    if (!svg) {
      svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'ink');
      svg.setAttribute('width', '100');
      svg.setAttribute('height', '100');
      svg.setAttribute('viewBox', '0 0 100 100');
      svg.setAttribute('aria-hidden', 'true');
      el.append(svg);
    }
    return svg;
  },
  // Study.build에서 블록마다 붙임
  attach(el, b) {
    if (!b.ink || !b.ink.length) return;
    const svg = this.layer(el);
    // 형광펜이 글씨·펜 아래에 깔리도록 먼저
    b.ink.filter(s => s.t === 'hl').concat(b.ink.filter(s => s.t !== 'hl')).forEach(s => svg.append(this.pathEl(s)));
  },
  redrawBlock(el, b) {
    const svg = el.querySelector(':scope > svg.ink');
    if (svg) svg.remove();
    this.attach(el, b);
  },
  pathEl(s) {
    const path = document.createElementNS(SVG_NS, 'path');
    if (s.t === 'hl') path.setAttribute('class', 'ink-hl');
    this.setD(path, s);
    return path;
  },
  setD(path, s) {
    const p = s.p;
    if (s.t === 'hl') {
      // 형광펜: 굵기 일정, 반투명 선
      path.setAttribute('fill', 'none');
      path.setAttribute('stroke', s.c);
      path.setAttribute('stroke-width', s.w);
      path.setAttribute('stroke-linecap', 'round');
      path.setAttribute('stroke-linejoin', 'round');
      path.setAttribute('d', this.lineD(p));
      return;
    }
    path.setAttribute('fill', s.c);
    path.setAttribute('d', this.outlineD(p, s.w));
  },
  // 가운데 선 (형광펜)
  lineD(p) {
    if (p.length === 3) return `M${p[0]} ${p[1]}l0.01 0`;
    let d = `M${p[0]} ${p[1]}`;
    for (let i = 3; i + 3 < p.length; i += 3) d += `Q${p[i]} ${p[i + 1]} ${((p[i] + p[i + 3]) / 2).toFixed(1)} ${((p[i + 1] + p[i + 4]) / 2).toFixed(1)}`;
    const n = p.length;
    return d + `L${p[n - 3]} ${p[n - 2]}`;
  },
  // 펜: 압력에 따라 굵기가 변하는 획의 테두리를 채움
  outlineD(p, w) {
    const n = p.length / 3, rad = i => Math.max(.35, w / 2 * (.35 + 1.3 * p[i * 3 + 2]));
    if (n === 1) { const r = rad(0); return `M${p[0] - r} ${p[1]}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`; }
    const L = [], R = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      let dx = p[b * 3] - p[a * 3], dy = p[b * 3 + 1] - p[a * 3 + 1];
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      const r = rad(i), x = p[i * 3], y = p[i * 3 + 1];
      L.push([x - dy * r, y + dx * r]);
      R.push([x + dy * r, y - dx * r]);
    }
    const f = v => v.toFixed(1);
    const smooth = pts => {
      let d = '';
      for (let i = 1; i < pts.length - 1; i++) d += `Q${f(pts[i][0])} ${f(pts[i][1])} ${f((pts[i][0] + pts[i + 1][0]) / 2)} ${f((pts[i][1] + pts[i + 1][1]) / 2)}`;
      const l = pts[pts.length - 1];
      return d + `L${f(l[0])} ${f(l[1])}`;
    };
    const re = rad(n - 1), rs = rad(0), Rr = R.slice().reverse();
    return `M${f(L[0][0])} ${f(L[0][1])}` + smooth(L)
      + `A${f(re)} ${f(re)} 0 0 1 ${f(Rr[0][0])} ${f(Rr[0][1])}` + smooth(Rr)
      + `A${f(rs)} ${f(rs)} 0 0 1 ${f(L[0][0])} ${f(L[0][1])}Z`;
  },

  /* ---------- 켜기·도구 ---------- */
  toggle(v = !this.on) {
    this.on = v;
    if (!v) this.ring(null);
    if (v && Laser.on) Laser.toggle(false);
    if (v && !this.show) { this.show = true; document.body.classList.remove('ink-hidden'); this.savePrefs(); }
    document.body.classList.toggle('ink-on', v);
    App.renderToolbar();
  },
  setTool(t) { this.tool = t; if (t !== 'eraser') this.ring(null); this.savePrefs(); App.renderToolbar(); },
  setShow(v) {
    this.show = v;
    document.body.classList.toggle('ink-hidden', !v);
    if (!v && this.on) this.toggle(false);
    this.savePrefs();
  },
  // 지금 화면 가운데쯤 블록 아래에 필기 여백 추가
  addSpace() {
    const sc = $('#scroller'), r = sc.getBoundingClientRect(), mid = r.top + r.height / 2;
    const els = $$('#page > .sblk');
    let at = els.filter(el => el.getBoundingClientRect().top < mid).pop() || els[els.length - 1];
    const blocks = S.note.blocks, i = at ? blocks.findIndex(b => b.id === at.dataset.id) : blocks.length - 1;
    const nb = newBlock('space', { height: 320 });
    blocks.splice(i + 1, 0, nb);
    Editor.touch();
    Editor.commit();
    Study.render();
    toast('필기 여백 추가됨 — 아래쪽 끝까지 쓰면 저절로 늘어남');
  },
  count() { return S.note ? S.note.blocks.reduce((a, b) => a + (b.ink ? b.ink.length : 0), 0) : 0; },
  async clearAll() {
    const n = this.count();
    if (!n) { toast('지울 필기가 없음'); return; }
    if (!await askConfirm('필기 모두 지우기', `이 노트의 필기 ${n}획을 모두 지움. (되돌리기 ↶로 살릴 수 있음)`, '모두 지우기', true)) return;
    S.note.blocks.forEach(b => { delete b.ink; });
    Editor.touch();
    Editor.commit();
    Study.render();
    this.updateUndo();
  },
  updateUndo() {
    const u = $('#ink-undo'), r = $('#ink-redo');
    if (u) u.disabled = !Editor.hist.undo.length;
    if (r) r.disabled = !Editor.hist.redo.length;
  },

  // 색 · 굵기 · 지우개 크기 · 손가락 · 보이기 · 모두 지우기
  menu(anchor) {
    const tool = this.tool === 'eraser' ? 'pen' : this.tool, o = this[tool], cols = tool === 'hl' ? HL_COLORS : INK_COLORS;
    const re = () => { closePop(); this.menu(anchor); App.renderToolbar(); };
    const wVal = h('b', null, o.w + 'px'), eVal = h('b', null, this.eraserR + 'px');
    popover(anchor, h('div', { class: 'view-menu' },
      h('div', { class: 'menu-label' }, (tool === 'hl' ? '형광펜' : '펜') + ' 색'),
      h('div', { class: 'swatches' },
        cols.map(c => h('button', { class: 'swatch' + (o.c === c ? ' on' : ''), style: { background: c }, onclick: () => { o.c = c; this.savePrefs(); re(); } })),
        h('label', { class: 'swatch custom' + (cols.includes(o.c) ? '' : ' on'), title: '직접 고르기', style: { background: cols.includes(o.c) ? '' : o.c } },
          h('input', { type: 'color', value: o.c, onchange: e => { o.c = e.target.value; this.savePrefs(); re(); } }))),
      h('div', { class: 'menu-label' }, '굵기'),
      h('div', { class: 'pop-range' },
        h('input', { type: 'range', min: tool === 'hl' ? 6 : 1, max: tool === 'hl' ? 40 : 12, step: .5, value: o.w, oninput: e => { o.w = +e.target.value; wVal.textContent = o.w + 'px'; this.savePrefs(); } }), wVal),
      h('div', { class: 'menu-label' }, '지우개 방식'),
      h('button', { class: 'menu-item check' + (this.eraseMode === 'part' ? ' on' : ''), onclick: () => { this.eraseMode = 'part'; this.savePrefs(); re(); } }, '닿은 부분만 지우기'),
      h('button', { class: 'menu-item check' + (this.eraseMode === 'stroke' ? ' on' : ''), onclick: () => { this.eraseMode = 'stroke'; this.savePrefs(); re(); } }, '닿은 획 통째로 지우기'),
      h('div', { class: 'menu-label' }, '지우개 크기'),
      h('div', { class: 'pop-range' },
        h('input', { type: 'range', min: 4, max: 40, value: this.eraserR, oninput: e => { this.eraserR = +e.target.value; eVal.textContent = this.eraserR + 'px'; this.savePrefs(); } }), eVal),
      h('button', { class: 'menu-item check' + (this.finger ? ' on' : ''), title: '켜면 손가락으로도 씀 (스크롤하려면 필기를 끄기). 끄면 펜슬만 쓰고 손가락은 스크롤', onclick: () => { this.finger = !this.finger; this.savePrefs(); re(); } }, '손가락으로도 쓰기'),
      h('button', { class: 'menu-item check' + (this.show ? ' on' : ''), onclick: () => { this.setShow(!this.show); closePop(); App.renderToolbar(); } }, '필기 보이기'),
      h('button', { class: 'menu-item', onclick: () => { closePop(); this.addSpace(); } }, '＋ 필기 여백 추가 (지금 보는 곳 아래)'),
      h('button', { class: 'menu-item danger', onclick: () => { closePop(); this.clearAll(); } }, '이 노트 필기 모두 지우기')));
  },

  // 공부 모드 툴바에 들어갈 버튼
  toolbar() {
    const has = S.note && this.count();
    const T = (t, label, title) => h('button', { class: 'tb' + (this.tool === t ? ' on' : ''), title, onclick: () => this.setTool(t) }, label);
    const o = this.tool === 'hl' ? this.hl : this.pen;
    const out = [h('button', { class: 'tb outlined' + (this.on ? ' on' : ''), title: '펜슬·마우스로 노트 위에 필기 (손가락은 스크롤)', onclick: () => this.toggle() }, '✏️ 필기')];
    if (this.on) {
      out.push(
        T('pen', '펜', '펜 (펜슬 압력 반영)'), T('hl', '형광펜', '형광펜 (글씨 아래에 깔림)'), T('eraser', this.eraseMode === 'part' ? '지우개' : '지우개(획)', this.eraseMode === 'part' ? '닿은 부분만 지움 (방식·크기는 ▾ 메뉴)' : '닿은 획을 통째로 지움 (방식·크기는 ▾ 메뉴)'),
        h('button', { class: 'tb', title: '색 · 굵기 · 지우개 크기 · 필기 여백 · 모두 지우기', onclick: e => this.menu(e.currentTarget) },
          h('span', { class: 'laser-dot', style: { background: this.tool === 'eraser' ? '#fff' : o.c, width: '14px', height: '14px' } }), '▾'),
        h('button', { class: 'tb', id: 'ink-undo', title: '되돌리기 (⌘Z)', disabled: !Editor.hist.undo.length, onclick: () => { Editor.undo(); this.updateUndo(); } }, '↶'),
        h('button', { class: 'tb', id: 'ink-redo', title: '다시 실행 (⇧⌘Z)', disabled: !Editor.hist.redo.length, onclick: () => { Editor.redo(); this.updateUndo(); } }, '↷'));
    } else if (has) {
      out.push(h('button', { class: 'tb', title: '필기 보이기 · 숨기기', onclick: () => { this.setShow(!this.show); App.renderToolbar(); } }, this.show ? '필기 숨기기' : '필기 보이기'));
    }
    return out;
  },
};
