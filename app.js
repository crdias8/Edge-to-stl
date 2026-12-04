/* app.js — interface do Nana Tool */
(function () {
  'use strict';
  const C = window.EdgeCore;
  const $ = (id) => document.getElementById(id);
  const MAX_DIM = 1000;      // resolução máxima de processamento
  const SNAP_CSS_PX = 6;     // o cursor precisa estar praticamente sobre a linha (px de tela) para ancorar

  const state = {
    name: 'contorno',
    w: 0, h: 0,
    origData: null,        // ImageData da imagem reduzida
    gray: null,            // tons de cinza
    blurCache: { r: -1, g: null },
    mask: null,
    polygons: [],          // [{ raw: [[x,y]...], tails: [caminhoCurto, outroLado], flip, op: 'add'|'sub' }]
    polyOp: 'add',         // 'add' aumenta a área, 'sub' diminui
    polyStyle: 'lines',    // 'lines' (cliques) | 'free' (mão livre)
    stroke: null,          // traço à mão livre em andamento
    drawing: false,
    pts: [],
    mouse: null,           // [x,y] em coordenadas da máscara
    stl: null,
    bgTool: null,          // null | 'bg' (clicar no fundo) | 'keep' (clicar no que fica)
    bgEntries: [],         // [{type:'seed'|'color'|'border', x, y, color}]
    keep: [],              // [{x, y, color}]
    bgHistory: [],         // pilha para desfazer: 'bg' | 'keep'
    bg: null,              // Uint8Array, 1 = fundo removido
    zoom: 1,
  };
  const THR_SCALE = 255 / 100; // limiar em % -> 0..255

  const cvOrig = $('cvOrig'), cvMask = $('cvMask');
  const ctxOrig = cvOrig.getContext('2d'), ctxMask = cvMask.getContext('2d');

  // ------------------------------------------------------------ carregar imagem
  const drop = $('drop'), file = $('file');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => {
    e.preventDefault(); drop.classList.remove('over');
    if (e.dataTransfer.files[0]) loadFile(e.dataTransfer.files[0]);
  });
  file.addEventListener('change', () => file.files[0] && loadFile(file.files[0]));
  window.addEventListener('paste', (e) => {
    const item = [...(e.clipboardData?.items || [])].find((i) => i.type.startsWith('image/'));
    if (item) loadFile(item.getAsFile());
  });

  function loadFile(f) {
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      state.name = (f.name || 'contorno').replace(/\.[^.]+$/, '') || 'contorno';
      setImage(img);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => setStatus('Não foi possível abrir esta imagem.', 'err');
    img.src = url;
  }

  function setImage(img) {
    const scale = Math.min(1, MAX_DIM / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const tmp = document.createElement('canvas');
    tmp.width = w; tmp.height = h;
    const tctx = tmp.getContext('2d');
    tctx.drawImage(img, 0, 0, w, h);
    state.w = w; state.h = h;
    state.origData = tctx.getImageData(0, 0, w, h);
    state.gray = C.toGray(state.origData);
    state.blurCache = { r: -1, g: null };
    state.polygons = [];
    state.bgEntries = []; state.keep = []; state.bgHistory = []; state.bg = null;
    setBgTool(null);
    cancelDrawing();
    for (const cv of [cvOrig, cvMask]) { cv.width = w; cv.height = h; }
    drop.innerHTML = `<b>${escapeHtml(state.name)}</b><br><small>${img.naturalWidth}×${img.naturalHeight}px — clique para trocar</small>`;
    setThrFromGray(C.otsu(blurredGray()));
    renderBgList();
    $('build').disabled = false;
    setZoom(1);
    clearStl();
    update();
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function blurredGray() {
    const r = Math.max(0, Math.round(+$('blurNum').value || 0));
    if (state.blurCache.r !== r) state.blurCache = { r, g: C.blur(state.gray, state.w, state.h, r) };
    return state.blurCache.g;
  }

  /** true quando o contorno vem da remoção de fundo (e não do limiar sobre a imagem em cinza). */
  function bgShapeMode() { return !!state.bg && $('bgOnly').checked; }

  /** Forma "não-fundo" (0..1) desfocada pela suavização; em cache. */
  function softShape() {
    const r = Math.max(0, Math.round(+$('blurNum').value || 0));
    const c = state.softCache;
    if (c && c.bg === state.bg && c.r === r) return c.v;
    const f = new Float32Array(state.bg.length);
    for (let i = 0; i < f.length; i++) f[i] = state.bg[i] ? 0 : 1;
    const v = C.blur(f, state.w, state.h, r);
    state.softCache = { bg: state.bg, r, v };
    return v;
  }

  function syncThrHint() {
    $('thrHint').textContent = bgShapeMode()
      ? 'Fundo removido: o limiar ajusta a borda da forma recortada (50% = borda original; maior aumenta, menor encolhe). A suavização arredonda a borda.'
      : 'Pixels mais escuros que o limiar viram objeto (ou mais claros, com a opção abaixo).';
  }

  // ------------------------------------------------------------ máscara
  function computeMask() {
    const { w, h } = state;
    const bg = state.bg;
    const pct = +$('thrNum').value || 0;
    const invert = $('invert').checked;
    let m;
    if (bgShapeMode()) {
      // Fundo removido e "contorno = tudo que não é fundo": as ferramentas agem sobre a forma recortada.
      // Suavização desfoca a forma; o limiar decide onde fica a borda (maior = contorno maior).
      const soft = softShape();
      const cut = 1 - pct / 100;
      m = new Uint8Array(soft.length);
      for (let i = 0; i < m.length; i++) {
        const inside = pct >= 100 ? true : pct <= 0 ? false : soft[i] >= cut;
        m[i] = inside !== invert ? 1 : 0;
      }
    } else {
      m = C.threshold(blurredGray(), pct * THR_SCALE, invert);
      if (bg) for (let i = 0; i < m.length; i++) if (bg[i]) m[i] = 0;
    }
    m = C.removeSmall(m, w, h, +$('minAreaNum').value);
    state.base = m; // preto e branco "puro" (limiar), antes de fechar falhas e preencher
    const gap = Math.max(0, +$('gapNum').value || 0);
    if (gap > 0) m = C.closeGaps(m, w, h, gap / 2);
    for (const p of state.polygons) if (p.op !== 'sub') C.fillPolygon(m, w, h, polygonPoints(p), 1);
    if ($('fill').checked) m = C.fillHoles(m, w, h);
    for (const p of state.polygons) if (p.op === 'sub') C.fillPolygon(m, w, h, polygonPoints(p), 0);
    if ($('largest').checked) m = C.keepLargest(m, w, h);
    state.mask = m;
    if (state.drawing) state.loops = C.contourLoops(m, w, h);
  }

  /** Arredondamento dos vértices (0..1), do slider. */
  function roundAmount() { return Math.min(100, Math.max(0, +$('polyRoundNum').value || 0)) / 100; }

  function polygonPoints(p) {
    return C.smoothPath(p.raw, roundAmount()).concat(p.tails[p.flip ? 1 : 0]);
  }

  let pending = false;
  function update() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => {
      pending = false;
      if (!state.gray) return;
      computeMask();
      render();
      updateInfo();
    });
  }

  function render() {
    if (!state.mask) return;
    const { w, h, mask } = state;
    // original + contorno vermelho
    const o = new ImageData(new Uint8ClampedArray(state.origData.data), w, h);
    const d = o.data;
    if ($('bwView').checked && state.base) { // imagem convertida em preto e branco pelo limiar
      const b = state.base;
      for (let i = 0; i < b.length; i++) { const c = b[i] ? 0 : 255; d[4 * i] = d[4 * i + 1] = d[4 * i + 2] = c; }
    }
    const bg = state.bg;
    const cell = Math.max(4, Math.round(Math.max(w, h) / 80));
    // opacidade da imagem original no fundo removido (0% de transparência = original intacta)
    const alpha = 1 - Math.min(100, Math.max(0, +$('bgAlphaNum').value || 0)) / 100;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (bg && bg[i]) { // fundo removido: imagem original semitransparente sobre quadriculado
          const c = ((((x / cell) | 0) + ((y / cell) | 0)) & 1) ? 200 : 245;
          const a = alpha;
          d[4 * i] = d[4 * i] * a + c * (1 - a);
          d[4 * i + 1] = d[4 * i + 1] * a + c * (1 - a);
          d[4 * i + 2] = d[4 * i + 2] * a + c * (1 - a);
          d[4 * i + 3] = 255;
        }
        const v = mask[i];
        const edge = (x > 0 && mask[i - 1] !== v) || (x < w - 1 && mask[i + 1] !== v) ||
                     (y > 0 && mask[i - w] !== v) || (y < h - 1 && mask[i + w] !== v);
        if (edge) { d[4 * i] = 255; d[4 * i + 1] = 30; d[4 * i + 2] = 30; d[4 * i + 3] = 255; }
      }
    }
    ctxOrig.putImageData(o, 0, 0);
    // máscara: fundo preto, objeto branco
    const mImg = ctxMask.createImageData(w, h);
    const md = mImg.data;
    for (let i = 0; i < mask.length; i++) {
      const c = mask[i] ? 255 : 0;
      md[4 * i] = md[4 * i + 1] = md[4 * i + 2] = c; md[4 * i + 3] = 255;
    }
    ctxMask.putImageData(mImg, 0, 0);
    drawPolygons(ctxOrig, cvOrig);
    drawPolygons(ctxMask, cvMask);
    drawBgMarks(ctxOrig, cvOrig);
  }

  /** Marcas dos cliques de fundo (−, vermelho) e do que fica (+, verde). */
  function drawBgMarks(ctx, cv) {
    const s = lineScale(cv), r = 7 * s;
    ctx.save();
    ctx.lineWidth = 2 * s;
    const mark = (x, y, fill, plus) => {
      ctx.fillStyle = fill; ctx.strokeStyle = '#fff';
      ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(x - r * 0.5, y); ctx.lineTo(x + r * 0.5, y);
      if (plus) { ctx.moveTo(x, y - r * 0.5); ctx.lineTo(x, y + r * 0.5); }
      ctx.stroke();
    };
    for (const e of state.bgEntries) if (e.type === 'seed') mark(e.x, e.y, '#d63a3a', false);
    for (const k of state.keep) mark(k.x, k.y, '#1f9a50', true);
    ctx.restore();
  }

  function lineScale(cv) { return state.w / (cv.clientWidth || state.w); }

  function drawPolygons(ctx, cv) {
    const s = lineScale(cv);
    ctx.save();
    ctx.lineJoin = 'round';
    // polígonos já adicionados (contorno tracejado)
    ctx.setLineDash([6 * s, 4 * s]);
    ctx.lineWidth = 1.5 * s;
    for (const p of state.polygons) {
      const pts = polygonPoints(p);
      ctx.strokeStyle = p.op === 'sub' ? 'rgba(255, 150, 40, 0.95)' : 'rgba(0, 200, 255, 0.85)';
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (state.drawing) {
      const free = state.polyStyle === 'free';
      const snap = free ? (state.stroke ? null : (state.mouse ? snapRef(...state.mouse) : null)) : snapCandidate();
      const col = state.polyOp === 'sub' ? '#ff9a2e' : '#00e0ff';
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 2 * s;
      ctx.lineCap = 'round';
      const raw = free ? (state.stroke || []) : state.pts;
      if (raw.length) {
        const tip = free ? null : (snap ? [snap.x, snap.y] : state.mouse);
        const line = C.smoothPath(tip ? raw.concat([tip]) : raw, roundAmount());
        if (free && state.stroke && state.mouse) { // onde o traço vai grudar ao soltar
          const e = snapRef(...state.stroke[state.stroke.length - 1]);
          line.push([e.x, e.y]);
        }
        ctx.beginPath();
        line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        if (!free) {
          ctx.globalAlpha = 0.45; // vértices de controle (a linha passa arredondada perto deles)
          for (const [x, y] of state.pts) { ctx.beginPath(); ctx.arc(x, y, 3.5 * s, 0, 2 * Math.PI); ctx.fill(); }
          ctx.globalAlpha = 1;
        }
      }
      if (snap) {
        ctx.strokeStyle = '#ffd400';
        ctx.lineWidth = 2.5 * s;
        ctx.beginPath(); ctx.arc(snap.x, snap.y, 7 * s, 0, 2 * Math.PI); ctx.stroke();
      }
    }
    ctx.restore();
  }

  // ------------------------------------------------------------ ferramenta de polígono
  const polyBtn = $('polyBtn');
  polyBtn.addEventListener('click', () => (state.drawing ? cancelDrawing() : startDrawing()));
  $('polyCancel').addEventListener('click', cancelDrawing);
  $('polyFinish').addEventListener('click', () => {
    if (state.pts.length < 2) return;
    const last = state.pts[state.pts.length - 1];
    // "Concluir" ancora o último ponto no contorno mais próximo
    const ref = snapRef(last[0], last[1]);
    if (ref.d > 1e-6) state.pts.push([ref.x, ref.y]);
    commitPolygon(ref);
  });
  $('polyUndo').addEventListener('click', () => { state.polygons.pop(); afterPolyChange(); });
  $('polyClear').addEventListener('click', () => { state.polygons = []; afterPolyChange(); });
  $('polyFlip').addEventListener('click', () => {
    const p = state.polygons[state.polygons.length - 1];
    if (p) { p.flip = !p.flip; afterPolyChange(); }
  });
  // modo (aumentar/diminuir) e estilo (linhas/mão livre): botões de alternância
  for (const b of document.querySelectorAll('[data-polyop]')) {
    // escolher o modo já liga o desenho (e desliga "clicar no fundo"/"clicar no que fica", que senão
    // continuariam ativos e o clique na imagem removeria a cor do objeto como se fosse fundo)
    b.addEventListener('click', () => { state.polyOp = b.dataset.polyop; if (!state.drawing) startDrawing(); else { syncPolyUi(); render(); } });
  }
  for (const b of document.querySelectorAll('[data-polystyle]')) {
    b.addEventListener('click', () => {
      state.polyStyle = b.dataset.polystyle;
      state.pts = []; state.stroke = null; state.startRef = null;
      if (!state.drawing) startDrawing(); else { syncPolyUi(); render(); }
    });
  }
  window.addEventListener('keydown', (e) => {
    if (state.bgTool && e.key === 'Escape') { setBgTool(null); render(); return; }
    if (!state.drawing) return;
    if (e.key === 'Escape') cancelDrawing();
    if (e.key === 'Backspace' && state.pts.length) { e.preventDefault(); state.pts.pop(); syncPolyUi(); render(); }
  });

  function startDrawing() {
    if (!state.mask) { setStatus('Carregue uma imagem primeiro.', 'err'); syncPolyUi(); return; }
    setBgTool(null);
    state.drawing = true; state.pts = []; state.stroke = null; state.startRef = null;
    state.loops = C.contourLoops(state.mask, state.w, state.h);
    syncPolyUi(); render();
  }
  function cancelDrawing() {
    state.drawing = false; state.pts = []; state.stroke = null;
    syncPolyUi(); render();
  }
  /** Fecha o traço `pts` (do contorno ao contorno) seguindo o contorno e guarda o polígono. */
  function commitPolygon(endRef, pts = state.pts) {
    const s = state.startRef, e = endRef;
    const closed = s && s.border
      ? [C.closeAlongBorder(pts, state.w, state.h, false), C.closeAlongBorder(pts, state.w, state.h, true)]
      : C.closeAlongLoop(pts, s, e && !e.border ? e : null, state.loops);
    // o lado escolhido é o que fecha a MENOR área (o pedaço cortado), e não o caminho mais curto
    // pelo contorno: com contornos recortados (cabelo, dedos) o caminho curto pode ser o do corpo todo.
    const area = (c) => Math.abs(C.signedArea(C.smoothPath(pts, roundAmount()).concat(c.slice(pts.length))));
    if (area(closed[1]) < area(closed[0])) closed.reverse();
    const tails = closed.map((c) => c.slice(pts.length));
    state.polygons.push({ raw: pts.slice(), tails, flip: false, op: state.polyOp });
    state.drawing = false; state.pts = []; state.stroke = null;
    afterPolyChange();
  }
  function afterPolyChange() { syncPolyUi(); clearStl(); update(); }

  function syncPolyUi() {
    const free = state.polyStyle === 'free', sub = state.polyOp === 'sub';
    // rosa só enquanto a ferramenta está em uso (antes do clique não parece "pronta")
    for (const b of document.querySelectorAll('[data-polyop]')) b.classList.toggle('active', state.drawing && b.dataset.polyop === state.polyOp);
    for (const b of document.querySelectorAll('[data-polystyle]')) b.classList.toggle('active', state.drawing && b.dataset.polystyle === state.polyStyle);
    polyBtn.classList.toggle('active', state.drawing);
    polyBtn.textContent = state.drawing ? 'Desenhando… (Esc cancela)' : (sub ? 'Desenhar (diminuir área)' : 'Desenhar (aumentar área)');
    $('polyFinish').disabled = !(state.drawing && !free && state.pts.length >= 2);
    $('polyCancel').disabled = !state.drawing;
    const has = state.polygons.length > 0;
    $('polyUndo').disabled = $('polyFlip').disabled = $('polyClear').disabled = !has || state.drawing;
    for (const cv of [cvOrig, cvMask]) cv.classList.toggle('drawing', state.drawing || !!state.bgTool);
    const effect = sub ? 'A área entre a linha e o contorno é retirada da imagem preta.' : 'A área entre a linha e o contorno é adicionada à imagem preta.';
    $('polyHint').textContent = !state.drawing
      ? (free
        ? 'Mão livre: comece em cima do contorno (linha vermelha), arraste desenhando e solte perto do contorno. ' + effect
        : 'Clique em um ponto do contorno (linha vermelha) e termine clicando de novo sobre o contorno — com ou sem pontos intermediários. ' + effect)
      : free
        ? 'Pressione o botão do mouse perto do contorno, arraste desenhando e solte perto do contorno. O começo e o fim grudam no contorno mais próximo.'
        : state.pts.length === 0
          ? 'Clique no contorno (linha vermelha) para o primeiro ponto — ele gruda no ponto mais próximo do contorno.'
          : 'Clique em cima do contorno (aparece o círculo amarelo) para terminar — dá para fechar já com dois pontos. Clique fora da linha para adicionar pontos intermediários. Backspace remove o último ponto.';
  }

  function toMaskCoords(e, cv) {
    const r = cv.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * state.w, ((e.clientY - r.top) / r.height) * state.h];
  }

  /** Ponto do contorno mais próximo (se não houver contorno, usa a borda da imagem). */
  function snapRef(x, y) {
    const r = state.loops && state.loops.length ? C.nearestOnLoops(state.loops, x, y) : null;
    if (r) return r;
    const [bx, by] = C.snapToBorder(x, y, state.w, state.h);
    return { x: bx, y: by, d: Math.hypot(x - bx, y - by), border: true };
  }

  /** Ponto do contorno onde o próximo clique vai grudar (ou null). */
  function snapCandidate() {
    if (!state.mouse) return null;
    const [x, y] = state.mouse;
    const r = snapRef(x, y);
    if (state.pts.length === 0) return r;
    const tol = SNAP_CSS_PX * lineScale(cvMask);
    // ancora no contorno só com o cursor sobre a linha (e longe do ponto inicial)
    const first = state.pts[0];
    if (r.d <= tol && Math.hypot(r.x - first[0], r.y - first[1]) > 2 * lineScale(cvMask)) return r;
    return null;
  }

  for (const cv of [cvOrig, cvMask]) {
    cv.addEventListener('pointermove', (e) => {
      if (!state.drawing) return;
      state.mouse = toMaskCoords(e, cv);
      if (state.stroke) {
        const last = state.stroke[state.stroke.length - 1];
        if (Math.hypot(state.mouse[0] - last[0], state.mouse[1] - last[1]) >= 1.5 * lineScale(cv)) state.stroke.push(state.mouse);
      }
      render();
    });
    cv.addEventListener('pointerleave', () => { if (state.drawing && !state.stroke) { state.mouse = null; render(); } });
    // mão livre: aperta no contorno, arrasta e solta
    cv.addEventListener('pointerdown', (e) => {
      if (!state.drawing || state.polyStyle !== 'free' || state.bgTool || e.button !== 0) return;
      e.preventDefault();
      cv.setPointerCapture(e.pointerId);
      const p = toMaskCoords(e, cv);
      const s = snapRef(p[0], p[1]);
      state.startRef = s;
      state.stroke = [[s.x, s.y], p];
      render();
    });
    const endStroke = (e) => {
      if (!state.stroke) return;
      const sc = lineScale(cv);
      const pts = C.decimate(state.stroke, 4 * sc);
      state.stroke = null;
      const last = pts[pts.length - 1];
      const end = snapRef(last[0], last[1]);
      const len = pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
      if (len < 6 * sc || Math.hypot(end.x - pts[0][0], end.y - pts[0][1]) < 2 * sc) { render(); return; } // traço curto demais
      if (end.d > 1e-6) pts.push([end.x, end.y]); else pts[pts.length - 1] = [end.x, end.y];
      commitPolygon(end, pts);
      if (e && e.pointerId != null && cv.hasPointerCapture(e.pointerId)) cv.releasePointerCapture(e.pointerId);
    };
    cv.addEventListener('pointerup', endStroke);
    cv.addEventListener('pointercancel', () => { state.stroke = null; render(); });
    cv.addEventListener('click', (e) => {
      if (state.bgTool) { bgClick(toMaskCoords(e, cv)); return; }
      if (!state.drawing || state.polyStyle === 'free') return;
      state.mouse = toMaskCoords(e, cv);
      const snap = snapCandidate();
      if (state.pts.length === 0) {
        state.startRef = snap;
        state.pts.push([snap.x, snap.y]);
      } else if (snap) { // segundo clique (ou depois) sobre o contorno: fecha o polígono
        state.pts.push([snap.x, snap.y]);
        commitPolygon(snap);
        return;
      } else {
        state.pts.push(state.mouse);
      }
      syncPolyUi();
      render();
    });
  }

  // ------------------------------------------------------------ remover fundo
  $('bgPick').addEventListener('click', () => setBgTool(state.bgTool === 'bg' ? null : 'bg'));
  $('bgKeep').addEventListener('click', () => setBgTool(state.bgTool === 'keep' ? null : 'keep'));
  $('bgBorder').addEventListener('click', () => {
    if (!state.origData) return;
    if (state.bgEntries.some((e) => e.type === 'border')) return;
    state.bgEntries.push({ type: 'border', color: C.borderColor(state.origData) });
    state.bgHistory.push('bg');
    bgChanged();
  });
  $('bgAddColor').addEventListener('click', () => {
    if (!state.origData) return;
    const hex = $('bgColor').value;
    const color = [1, 3, 5].map((k) => parseInt(hex.substr(k, 2), 16));
    state.bgEntries.push({ type: 'color', color });
    state.bgHistory.push('bg');
    bgChanged();
  });
  $('bgUndo').addEventListener('click', () => {
    const last = state.bgHistory.pop();
    if (last === 'bg') state.bgEntries.pop(); else if (last === 'keep') state.keep.pop();
    bgChanged();
  });
  $('bgClear').addEventListener('click', () => {
    state.bgEntries = []; state.keep = []; state.bgHistory = [];
    bgChanged();
  });
  for (const id of ['bgContig', 'bgOnly']) $(id).addEventListener('change', () => { recomputeBg(); clearStl(); update(); });

  function setBgTool(tool) {
    if (tool && state.drawing) cancelDrawing();
    state.bgTool = tool;
    $('bgPick').classList.toggle('active', tool === 'bg');
    $('bgKeep').classList.toggle('active', tool === 'keep');
    for (const cv of [cvOrig, cvMask]) cv.classList.toggle('drawing', state.drawing || !!tool);
    $('bgHint').textContent = tool === 'bg'
      ? 'Clique na imagem sobre o fundo. Cada clique remove a região de cor parecida (ajuste a tolerância). Clique no botão de novo para sair.'
      : tool === 'keep'
        ? 'Clique sobre a parte que deve ficar. A cor clicada fica protegida e só sobram as regiões que você marcou.'
        : 'Opcional. Clique no fundo para removê-lo (região de cor parecida) e, se precisar, clique no que deve ficar para protegê-lo. O fundo removido aparece quadriculado.';
  }

  function bgClick([x, y]) {
    if (!state.origData) return;
    x = Math.min(state.w - 1, Math.max(0, x)); y = Math.min(state.h - 1, Math.max(0, y));
    const color = C.pixelColor(state.origData, x, y);
    if (state.bgTool === 'bg') { state.bgEntries.push({ type: 'seed', x, y, color }); state.bgHistory.push('bg'); }
    else { state.keep.push({ x, y, color }); state.bgHistory.push('keep'); }
    bgChanged();
  }

  function bgChanged() { recomputeBg(); renderBgList(); clearStl(); update(); }

  function recomputeBg() {
    const had = !!state.bg;
    recomputeBgInner();
    // ao começar a remover o fundo, a borda volta ao ponto neutro (50%)
    if (!had && state.bg && $('bgOnly').checked) { $('thr').value = 50; $('thrNum').value = 50; }
    syncThrHint();
  }
  function recomputeBgInner() {
    if (!state.origData || (!state.bgEntries.length && !state.keep.length)) { state.bg = null; return; }
    if (!state.bgEntries.length) { state.bg = null; return; } // sem fundo marcado, nada a remover
    state.bg = C.backgroundMask(state.origData, state.bgEntries, state.keep, {
      tol: +$('bgTolNum').value || 0, contiguous: $('bgContig').checked,
    });
  }

  function renderBgList() {
    const list = $('bgList');
    list.textContent = '';
    const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
    const items = [
      ...state.bgEntries.map((e, i) => ({ label: e.type === 'border' ? 'Fundo (borda)' : e.type === 'color' ? 'Fundo (cor)' : 'Fundo (clique)', color: e.color, del: () => state.bgEntries.splice(i, 1), kind: 'bg' })),
      ...state.keep.map((k, i) => ({ label: 'Fica', color: k.color, del: () => state.keep.splice(i, 1), kind: 'keep' })),
    ];
    for (const it of items) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const dot = document.createElement('i');
      dot.style.background = hex(it.color);
      const txt = document.createElement('span');
      txt.textContent = it.label;
      const x = document.createElement('button');
      x.textContent = '×'; x.title = 'Remover';
      x.addEventListener('click', () => {
        it.del();
        const idx = state.bgHistory.lastIndexOf(it.kind);
        if (idx >= 0) state.bgHistory.splice(idx, 1);
        bgChanged();
      });
      chip.append(dot, txt, x);
      list.appendChild(chip);
    }
    const has = items.length > 0;
    $('bgUndo').disabled = !state.bgHistory.length;
    $('bgClear').disabled = !has;
  }

  // ------------------------------------------------------------ zoom e tamanho dos quadros
  // 100% = a imagem inteira cabe no quadro. Abaixo de 100% o quadro (e o card) encolhe junto.
  const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
  const scrollers = [...document.querySelectorAll('.scroller')];
  const viewsEl = document.querySelector('.views');

  /** Espaço disponível para cada imagem (largura × altura em px de tela). */
  function frameBox() {
    const two = window.innerWidth > 1100;
    const r = viewsEl.getBoundingClientRect();
    const gap = 16, pad = 26; // padding + borda do card
    const head = Math.max(30, ...[...document.querySelectorAll('.vhead')].map((e) => e.offsetHeight)) + 8;
    const cellW = two ? (r.width - gap) / 2 : r.width;
    let cellH;
    if (window.innerWidth <= 860) cellH = window.innerHeight * 0.6; // telas pequenas: tudo empilhado
    else cellH = two ? r.height : (r.height - gap) / 2;
    return { bw: Math.max(40, cellW - pad), bh: Math.max(40, cellH - pad - head), cellW };
  }

  function layoutFrames() {
    if (!state.w) return;
    // duas passadas: ao estreitar o card o título pode quebrar em duas linhas e roubar altura da imagem
    layoutFramesOnce(); layoutFramesOnce();
  }
  function layoutFramesOnce() {
    const { bw, bh, cellW } = frameBox();
    const fit = Math.min(bw / state.w, bh / state.h);
    const cw = state.w * fit * state.zoom, ch = state.h * fit * state.zoom;
    for (const sc of scrollers) {
      const cv = sc.querySelector('canvas');
      cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
      sc.style.width = Math.min(cw, bw) + 'px';
      sc.style.height = Math.min(ch, bh) + 'px';
      // o card acompanha o quadro (com um mínimo para o título e as lupas)
      sc.closest('.view').style.width = Math.min(cellW, Math.max(230, Math.min(cw, bw) + 26)) + 'px';
    }
  }

  let relayout = 0;
  if (window.ResizeObserver) new ResizeObserver(() => {
    cancelAnimationFrame(relayout);
    relayout = requestAnimationFrame(() => { layoutFrames(); render(); });
  }).observe(viewsEl);

  function setZoom(z, anchor) {
    // mantém o ponto central (ou o ponto sob o mouse) no lugar
    const ref = scrollers[0];
    const ax = anchor ? anchor[0] : ref.clientWidth / 2, ay = anchor ? anchor[1] : ref.clientHeight / 2;
    const fx = (ref.scrollLeft + ax) / (ref.scrollWidth || 1), fy = (ref.scrollTop + ay) / (ref.scrollHeight || 1);
    state.zoom = z;
    layoutFrames();
    for (const sc of scrollers) {
      sc.scrollLeft = fx * sc.scrollWidth - ax;
      sc.scrollTop = fy * sc.scrollHeight - ay;
    }
    for (const l of document.querySelectorAll('.zlabel')) l.textContent = Math.round(z * 100) + '%';
    render();
  }
  const stepZoom = (dir, anchor) => {
    const i = ZOOMS.findIndex((z) => z >= state.zoom - 1e-9);
    const next = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.length - 1 : i) + dir))];
    setZoom(next, anchor);
  };
  for (const b of document.querySelectorAll('.zin')) b.addEventListener('click', () => stepZoom(1));
  for (const b of document.querySelectorAll('.zout')) b.addEventListener('click', () => stepZoom(-1));
  for (const b of document.querySelectorAll('.zfit')) b.addEventListener('click', () => setZoom(1));
  // Ctrl + roda do mouse também dá zoom; as duas imagens rolam juntas
  let syncing = false;
  for (const sc of scrollers) {
    sc.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const r = sc.getBoundingClientRect();
      stepZoom(e.deltaY < 0 ? 1 : -1, [e.clientX - r.left, e.clientY - r.top]);
    }, { passive: false });
    sc.addEventListener('scroll', () => {
      if (syncing) return;
      syncing = true;
      for (const o of scrollers) if (o !== sc) {
        o.scrollLeft = (sc.scrollLeft / Math.max(1, sc.scrollWidth - sc.clientWidth)) * (o.scrollWidth - o.clientWidth);
        o.scrollTop = (sc.scrollTop / Math.max(1, sc.scrollHeight - sc.clientHeight)) * (o.scrollHeight - o.clientHeight);
      }
      requestAnimationFrame(() => { syncing = false; });
    });
  }

  // ------------------------------------------------------------ controles
  /** Liga um slider a uma caixa numérica (os dois sempre iguais). */
  function bindPair(id, onChange) {
    const range = $(id), num = $(id + 'Num');
    range.addEventListener('input', () => { num.value = range.value; onChange(); });
    num.addEventListener('input', () => {
      if (num.value === '' || isNaN(+num.value)) return;
      let v = +num.value;
      if (num.min !== '') v = Math.max(+num.min, v);
      if (num.max !== '') v = Math.min(+num.max, v);
      range.value = v; // o slider pode ficar no limite dele; vale o valor digitado
      onChange();
    });
    num.addEventListener('change', () => { if (num.value === '' || isNaN(+num.value)) num.value = range.value; });
  }
  const changed = () => { clearStl(); update(); };
  bindPair('thr', changed);
  bindPair('blur', changed);
  bindPair('minArea', changed);
  bindPair('gap', changed);
  bindPair('polyRound', () => { clearStl(); update(); });
  bindPair('bgTol', () => { recomputeBg(); changed(); });
  bindPair('bgAlpha', () => render());

  function setThrFromGray(t) {
    const pct = Math.round((t / 255) * 1000) / 10;
    $('thr').value = pct; $('thrNum').value = pct;
  }
  for (const id of ['invert', 'fill', 'largest', 'bwView']) $(id).addEventListener('change', () => { clearStl(); update(); });
  $('otsu').addEventListener('click', () => {
    if (!state.gray) return;
    if (bgShapeMode()) { $('thr').value = 50; $('thrNum').value = 50; }
    else setThrFromGray(C.otsu(blurredGray()));
    clearStl(); update();
  });
  for (const id of ['widthMM', 'thick', 'height', 'side', 'mode', 'stlSmooth']) {
    $(id).addEventListener('input', () => { clearStl(); updateInfo(); });
  }
  window.addEventListener('resize', () => { layoutFrames(); render(); });

  // divisória arrastável entre as imagens e a pré-visualização 3D
  const splitter = $('splitter'), mainEl = document.querySelector('main');
  function setSplit(frac, save) {
    frac = Math.min(0.85, Math.max(0.2, frac));
    mainEl.style.setProperty('--split', (frac * 100).toFixed(1) + '%');
    layoutFrames(); render(); requestDraw();
    if (save) try { localStorage.setItem('nana.split', String(frac)); } catch (e) { /* ignora */ }
  }
  try { const v = +localStorage.getItem('nana.split'); if (v > 0) mainEl.style.setProperty('--split', (Math.min(0.85, Math.max(0.2, v)) * 100).toFixed(1) + '%'); } catch (e) { /* ignora */ }
  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    splitter.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const r = mainEl.getBoundingClientRect();
      setSplit((ev.clientY - r.top - 16) / (r.height - 32), false);
    };
    const up = (ev) => {
      splitter.removeEventListener('pointermove', move);
      splitter.removeEventListener('pointerup', up);
      move(ev);
      const r = mainEl.getBoundingClientRect();
      setSplit((ev.clientY - r.top - 16) / (r.height - 32), true);
    };
    splitter.addEventListener('pointermove', move);
    splitter.addEventListener('pointerup', up);
  });
  splitter.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const cur = parseFloat(getComputedStyle(mainEl).getPropertyValue('--split')) || 60;
    setSplit(cur / 100 + (e.key === 'ArrowUp' ? -0.05 : 0.05), true);
  });

  function updateInfo() {
    const wall = $('mode').value === 'wall';
    $('thickRow').style.display = wall ? '' : 'none';
    $('sideRow').style.display = wall ? '' : 'none';
    if (!state.w) return;
    const wmm = +$('widthMM').value || 0;
    const hmm = (wmm * state.h) / state.w;
    const mmPerPx = wmm / state.w;
    $('sizeInfo').textContent = `Imagem: ${fmt(wmm)} × ${fmt(hmm)} mm (1 px = ${mmPerPx.toFixed(3)} mm)`;
  }
  const fmt = (v) => (Math.round(v * 10) / 10).toString().replace('.', ',');

  function setStatus(msg, cls = '') {
    const s = $('status');
    s.textContent = msg; s.className = cls;
  }

  // ------------------------------------------------------------ STL
  function clearStl() {
    state.stl = null;
    $('download').disabled = true;
    if ($('status').className !== 'err') setStatus('');
  }

  $('build').addEventListener('click', () => {
    if (!state.mask) return;
    const widthMM = +$('widthMM').value, thickness = +$('thick').value, height = +$('height').value;
    const mode = $('mode').value, side = $('side').value;
    if (!(widthMM > 0) || !(height > 0) || (mode === 'wall' && !(thickness > 0))) {
      setStatus('Informe largura, espessura e altura maiores que zero.', 'err');
      return;
    }
    if (!state.mask.some((v) => v)) { setStatus('A imagem preta está vazia — ajuste o limiar.', 'err'); return; }
    setStatus('Gerando…');
    $('build').disabled = true;
    setTimeout(() => {
      try {
        const t0 = performance.now();
        const mesh = C.buildMesh(state.mask, state.w, state.h, {
          mmPerPx: widthMM / state.w, thickness, height, mode, side,
          smooth: Math.max(0, +$('stlSmooth').value || 0),
        });
        if (!mesh.count) throw new Error('Nenhuma geometria gerada — a borda pode estar fina demais.');
        state.stl = C.toBinarySTL(mesh.tris);
        const b = mesh.bounds;
        const kb = state.stl.byteLength / 1024;
        setStatus(`Pronto em ${((performance.now() - t0) / 1000).toFixed(1)} s — ${mesh.count.toLocaleString('pt-BR')} triângulos, ` +
          `${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)} × ${fmt(height)} mm, ` +
          `${kb > 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb.toFixed(0) + ' KB'}.`, 'ok');
        $('download').disabled = false;
        show3d(mesh);
      } catch (err) {
        console.error(err);
        setStatus('Erro: ' + err.message, 'err');
      } finally {
        $('build').disabled = false;
      }
    }, 30);
  });

  // Dentro do claude.ai o download direto é bloqueado: usa a capacidade "downloads" (que não aceita
  // .stl, então o arquivo vai dentro de um .zip). Aberto localmente, baixa o .stl direto.
  let downloadsApi = null;
  if (window.claude && typeof window.claude.use === 'function') {
    window.claude.use('downloads').then((d) => { downloadsApi = d; }).catch(() => {});
  }

  $('download').addEventListener('click', async () => {
    if (!state.stl) return;
    const fname = `${state.name}.stl`;
    if (downloadsApi) {
      try {
        const zip = C.makeZip([{ name: fname, data: new Uint8Array(state.stl) }]);
        await downloadsApi.save({ filename: `${state.name}.zip`, data: new Blob([zip]) });
        setStatus(`Salvo ${state.name}.zip (contém ${fname}).`, 'ok');
      } catch (err) {
        if (err && err.code === 'declined') setStatus('Download cancelado.');
        else setStatus('Não foi possível salvar: ' + ((err && (err.message || err.code)) || err), 'err');
      }
      return;
    }
    const blob = new Blob([state.stl], { type: 'model/stl' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });

  // ------------------------------------------------------------ pré-visualização 3D (canvas, sem bibliotecas)
  const view = { canvas: null, ctx: null, tris: null, n: 0, size: 1, zmax: 1, yaw: -0.6, pitch: 0.9, zoom: 1, dirty: false };

  function show3d(mesh) {
    const box = $('preview3d');
    if (!view.canvas) {
      box.innerHTML = '';
      view.canvas = document.createElement('canvas');
      view.canvas.style.cssText = 'width:100%;height:100%;display:block;cursor:grab;touch-action:none';
      box.appendChild(view.canvas);
      view.ctx = view.canvas.getContext('2d');
      new ResizeObserver(() => requestDraw()).observe(box);
      let drag = null;
      view.canvas.addEventListener('pointerdown', (e) => { drag = [e.clientX, e.clientY]; view.canvas.setPointerCapture(e.pointerId); });
      view.canvas.addEventListener('pointermove', (e) => {
        if (!drag) return;
        view.yaw -= (e.clientX - drag[0]) * 0.01;
        view.pitch = Math.max(0.05, Math.min(Math.PI - 0.05, view.pitch - (e.clientY - drag[1]) * 0.01));
        drag = [e.clientX, e.clientY];
        requestDraw();
      });
      view.canvas.addEventListener('pointerup', () => { drag = null; });
      view.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        view.zoom = Math.max(0.2, Math.min(10, view.zoom * Math.exp(-e.deltaY * 0.001)));
        requestDraw();
      }, { passive: false });
    }
    const b = mesh.bounds;
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    const t = Float32Array.from(mesh.tris);
    view.zmax = 0;
    for (let i = 0; i < t.length; i += 3) { t[i] -= cx; t[i + 1] -= cy; if (t[i + 2] > view.zmax) view.zmax = t[i + 2]; }
    for (let i = 2; i < t.length; i += 3) t[i] -= view.zmax / 2;
    view.tris = t;
    view.n = t.length / 9;
    view.size = Math.max(b.maxX - b.minX, b.maxY - b.minY, view.zmax, 1e-3);
    view.zoom = 1;
    $('meshInfo').textContent = '— arraste para girar, role para zoom';
    requestDraw();
  }

  function requestDraw() {
    if (view.dirty || !view.tris) return;
    view.dirty = true;
    requestAnimationFrame(() => { view.dirty = false; draw3d(); });
  }

  function draw3d() {
    const { canvas, ctx, tris, n } = view;
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = getComputedStyle(view.canvas).getPropertyValue('--canvas-bg').trim() || '#2b1a10';
    ctx.fillRect(0, 0, W, H);
    // câmera orbital: yaw em torno de Z, pitch a partir do eixo Z
    const cyw = Math.cos(view.yaw), syw = Math.sin(view.yaw);
    const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    const dist = view.size * 2.2;
    const f = (Math.min(W, H) * 0.9 * view.zoom * dist) / view.size;
    // base da câmera: right, up, forward (forward aponta para o modelo)
    const fx = -sp * syw, fy = sp * cyw, fz = -cp;        // direção de visão
    const rx = cyw, ry = syw, rz = 0;                      // direita
    const ux = ry * fz - rz * fy, uy = rz * fx - rx * fz, uz = rx * fy - ry * fx; // cima = right x forward
    const ex = -fx * dist, ey = -fy * dist, ez = -fz * dist; // posição do olho
    const project = (x, y, z, out, o) => {
      const dx = x - ex, dy = y - ey, dz = z - ez;
      const zc = dx * fx + dy * fy + dz * fz;
      const s = f / Math.max(zc, 1e-6);
      out[o] = W / 2 + (dx * rx + dy * ry + dz * rz) * s;
      out[o + 1] = H / 2 - (dx * ux + dy * uy + dz * uz) * s;
      return zc;
    };
    // grade no plano da base
    const g = new Float32Array(4);
    ctx.strokeStyle = 'rgba(255,153,151,0.18)';
    ctx.lineWidth = 1;
    const half = view.size * 0.7, step = half / 7, zb = -view.zmax / 2;
    ctx.beginPath();
    for (let k = -7; k <= 7; k++) {
      project(k * step, -half, zb, g, 0); project(k * step, half, zb, g, 2);
      ctx.moveTo(g[0], g[1]); ctx.lineTo(g[2], g[3]);
      project(-half, k * step, zb, g, 0); project(half, k * step, zb, g, 2);
      ctx.moveTo(g[0], g[1]); ctx.lineTo(g[2], g[3]);
    }
    ctx.stroke();

    const P = new Float32Array(n * 6), depth = new Float32Array(n), shade = new Float32Array(n);
    const order = [];
    // luz vinda de cima/esquerda da câmera
    let lx = -0.4 * rx + 0.7 * ux - 0.6 * fx, ly = -0.4 * ry + 0.7 * uy - 0.6 * fy, lz = -0.4 * rz + 0.7 * uz - 0.6 * fz;
    const ll = Math.hypot(lx, ly, lz); lx /= ll; ly /= ll; lz /= ll;
    for (let t = 0; t < n; t++) {
      const i = t * 9;
      const z0 = project(tris[i], tris[i + 1], tris[i + 2], P, t * 6);
      const z1 = project(tris[i + 3], tris[i + 4], tris[i + 5], P, t * 6 + 2);
      const z2 = project(tris[i + 6], tris[i + 7], tris[i + 8], P, t * 6 + 4);
      // descarta faces de costas (enrolamento na tela; Y da tela é invertido)
      const o = t * 6;
      const cross = (P[o + 2] - P[o]) * (P[o + 5] - P[o + 1]) - (P[o + 3] - P[o + 1]) * (P[o + 4] - P[o]);
      if (cross >= 0) continue;
      const ax = tris[i + 3] - tris[i], ay = tris[i + 4] - tris[i + 1], az = tris[i + 5] - tris[i + 2];
      const bx = tris[i + 6] - tris[i], by = tris[i + 7] - tris[i + 1], bz = tris[i + 8] - tris[i + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const nl = Math.hypot(nx, ny, nz) || 1;
      shade[t] = 0.35 + 0.65 * Math.max(0, (nx * lx + ny * ly + nz * lz) / nl);
      depth[t] = (z0 + z1 + z2) / 3;
      order.push(t);
    }
    order.sort((a, b) => depth[b] - depth[a]);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.6;
    for (const t of order) {
      const o = t * 6, s = shade[t];
      const col = `rgb(${(255 * s) | 0},${(153 * s + 10) | 0},${(151 * s + 10) | 0})`; // rosa Nana
      ctx.fillStyle = col; ctx.strokeStyle = col;
      ctx.beginPath();
      ctx.moveTo(P[o], P[o + 1]); ctx.lineTo(P[o + 2], P[o + 3]); ctx.lineTo(P[o + 4], P[o + 5]);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
    }
  }

  // ------------------------------------------------------------ tema claro / escuro
  // O botão de tema é tratado por um script no próprio index.html (funciona mesmo se este
  // arquivo vier de um cache antigo); aqui só redesenhamos a prévia 3D quando o tema muda.
  window.addEventListener('nana-theme', () => requestDraw());

  // ------------------------------------------------------------ cards recolhíveis
  const CHEV = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  let collapsedSaved = {};
  try { collapsedSaved = JSON.parse(localStorage.getItem('edge2stl.collapsed') || '{}') || {}; } catch (e) { /* sem armazenamento */ }
  document.querySelectorAll('aside section.card').forEach((card, idx) => {
    const h2 = card.querySelector('h2');
    const body = document.createElement('div');
    body.className = 'card-body';
    while (h2.nextSibling) body.appendChild(h2.nextSibling);
    card.appendChild(body);
    const btn = document.createElement('button');
    btn.className = 'chev';
    btn.type = 'button';
    btn.innerHTML = CHEV;
    h2.appendChild(btn);
    const key = 'c' + idx;
    const apply = (collapsed) => {
      card.classList.toggle('collapsed', collapsed);
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.title = collapsed ? 'Mostrar' : 'Recolher';
      btn.setAttribute('aria-label', btn.title);
    };
    apply(!!collapsedSaved[key]);
    h2.addEventListener('click', () => {
      const c = !card.classList.contains('collapsed');
      apply(c);
      if (c) cancelToolsIn(card); // card recolhido: a ferramenta dele deixa de valer
      collapsedSaved[key] = c;
      try { localStorage.setItem('edge2stl.collapsed', JSON.stringify(collapsedSaved)); } catch (e) { /* ignora */ }
    });
  });

  // ------------------------------------------------------------ uma ferramenta por vez
  const bgCard = $('bgPick').closest('section.card'), polyCard = polyBtn.closest('section.card');
  /** Desliga as ferramentas ativas que ficam dentro de `card`. */
  function cancelToolsIn(card) {
    if (card === bgCard && state.bgTool) { setBgTool(null); render(); }
    if (card === polyCard && state.drawing) cancelDrawing();
  }
  /** Desliga as ferramentas ativas de todos os cards, menos o `keep`. */
  function cancelToolsExcept(keep) {
    for (const card of [bgCard, polyCard]) if (card !== keep) cancelToolsIn(card);
  }
  // acionar qualquer outro controle (botão, caixa, slider, seleção) desliga a ferramenta de outro card;
  // o título do card (recolher/abrir) é tratado acima
  const aside = document.querySelector('aside');
  const onOtherControl = (e) => {
    const el = e.target.closest('button, input, select, #drop');
    if (!el || el.closest('h2')) return;
    cancelToolsExcept(el.closest('section.card'));
  };
  aside.addEventListener('click', onOtherControl, true);
  aside.addEventListener('input', onOtherControl, true);

  syncPolyUi();
  syncThrHint();
  updateInfo();
})();
