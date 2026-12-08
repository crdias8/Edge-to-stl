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
    $('mAdd').disabled = false;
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

  /** Chaikin num laço fechado (sem pontas fixas): arredonda todos os vértices. */
  function smoothLoop(pts, amount) {
    if (!(amount > 0) || pts.length < 3) return pts;
    const r = 0.25 * Math.min(1, amount);
    let p = pts;
    for (let it = 0; it < 4 && p.length < 20000; it++) {
      const q = [];
      for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length];
        q.push([a[0] + (b[0] - a[0]) * r, a[1] + (b[1] - a[1]) * r], [b[0] + (a[0] - b[0]) * r, b[1] + (a[1] - b[1]) * r]);
      }
      p = q;
    }
    return p;
  }

  function polygonPoints(p) {
    if (p.lasso) return smoothLoop(p.raw, roundAmount());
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
      const snap = free ? null : snapCandidate();
      const col = state.polyOp === 'sub' ? '#ff9a2e' : '#00e0ff';
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 2 * s;
      ctx.lineCap = 'round';
      const raw = free ? (state.stroke || []) : state.pts;
      if (raw.length) {
        const tip = free ? null : (snap ? [snap.x, snap.y] : state.mouse);
        const line = C.smoothPath(tip ? raw.concat([tip]) : raw, roundAmount());
        ctx.beginPath();
        line.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.stroke();
        if (free && raw.length > 2) { // mão livre: a forma se fecha com uma reta até o começo
          ctx.save();
          ctx.setLineDash([5 * s, 4 * s]); ctx.globalAlpha = 0.7;
          ctx.beginPath(); ctx.moveTo(...raw[raw.length - 1]); ctx.lineTo(...raw[0]); ctx.stroke();
          ctx.globalAlpha = 0.18; ctx.setLineDash([]);
          ctx.beginPath(); raw.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.fill();
          ctx.restore();
        }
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
    $('polyUndo').disabled = $('polyClear').disabled = !has || state.drawing;
    const last = state.polygons[state.polygons.length - 1];
    $('polyFlip').disabled = !has || state.drawing || !!(last && last.lasso); // forma à mão livre não tem "lado"

    for (const cv of [cvOrig, cvMask]) cv.classList.toggle('drawing', state.drawing || !!state.bgTool);
    const effect = sub ? 'A área entre a linha e o contorno é retirada da imagem preta.' : 'A área entre a linha e o contorno é adicionada à imagem preta.';
    $('polyHint').textContent = !state.drawing
      ? (free
        ? 'Mão livre: desenhe a forma em qualquer lugar, arrastando com o botão apertado. Ao soltar, ela se fecha sozinha e é ' + (sub ? 'retirada da' : 'somada à') + ' imagem preta.'
        : 'Clique em um ponto do contorno (linha vermelha) e termine clicando de novo sobre o contorno — com ou sem pontos intermediários. ' + effect)
      : free
        ? 'Aperte o botão do mouse, desenhe a forma arrastando e solte. A forma se fecha com uma reta até o começo (tracejado) e é ' + (sub ? 'retirada da' : 'somada à') + ' imagem preta.'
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
      state.stroke = [toMaskCoords(e, cv)]; // mão livre: começa onde o usuário apertar, sem ancorar no contorno
      render();
    });
    const endStroke = (e) => {
      if (!state.stroke) return;
      const sc = lineScale(cv);
      const pts = C.decimate(state.stroke, 3 * sc);
      state.stroke = null;
      // a forma desenhada (fechada por uma reta até o começo) é somada ou retirada como está
      if (pts.length < 3 || Math.abs(C.signedArea(pts)) < 30 * sc * sc) { render(); return; } // traço pequeno demais
      state.polygons.push({ raw: pts, tails: [[], []], flip: false, op: state.polyOp, lasso: true });
      state.drawing = false; state.pts = [];
      afterPolyChange();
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
  const mainEl = document.querySelector('main');

  // Painéis: tela larga = três janelas lado a lado; média = as duas imagens em cima e o 3D embaixo;
  // estreita (celular) = tudo empilhado. As divisórias (g1, g2) ajustam os tamanhos e ficam salvas.
  const panes = { f1: 1, f2: 1, f3: 1, split: 0.6 };
  try { Object.assign(panes, JSON.parse(localStorage.getItem('nana.panes') || '{}') || {}); } catch (e) { /* ignora */ }
  let paneMode = '';
  function paneLayout() {
    const mobile = window.innerWidth <= 860;
    const mode = mobile ? 'mobile' : mainEl.clientWidth >= 900 ? 'wide' : 'medium';
    if (mode !== paneMode) { mainEl.classList.remove('wide', 'medium', 'mobile'); mainEl.classList.add(mode); paneMode = mode; }
    const f = (v) => Math.max(0.05, +v || 1).toFixed(4) + 'fr';
    // Sem espaço sobrando: cada imagem ocupa só a largura de que precisa (no zoom atual, com a altura
    // disponível); o que sobra vai para a pré-visualização (tela larga) ou para o fim da fileira (média).
    const cs = getComputedStyle(mainEl);
    const avail = mainEl.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const availH = mainEl.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    paneOrig._frame = paneMask._frame = null;
    if (mode === 'wide') {
      const T = panes.f1 + panes.f2 + panes.f3, room = avail - 24;
      const c1 = imageCol(paneOrig, room * panes.f1 / T, availH), c2 = imageCol(paneMask, room * panes.f2 / T, availH);
      mainEl.style.gridTemplateColumns = c1 && c2
        ? `${c1.toFixed(1)}px 12px ${c2.toFixed(1)}px 12px minmax(0,1fr)`
        : `minmax(0,${f(panes.f1)}) 12px minmax(0,${f(panes.f2)}) 12px minmax(0,${f(panes.f3)})`;
      mainEl.style.gridTemplateRows = 'minmax(0,1fr)';
    } else if (mode === 'medium') {
      const s = Math.min(0.85, Math.max(0.15, panes.split));
      const rowH = (availH - 12) * s, room = avail - 12;
      const c1 = imageCol(paneOrig, room * panes.f1 / (panes.f1 + panes.f2), rowH);
      mainEl.style.gridTemplateColumns = c1
        ? `${c1.toFixed(1)}px 12px minmax(0,1fr)`
        : `minmax(0,${f(panes.f1)}) 12px minmax(0,${f(panes.f2)})`;
      mainEl.style.gridTemplateRows = `minmax(0,${s.toFixed(4)}fr) 12px minmax(0,${(1 - s).toFixed(4)}fr)`;
    } else {
      mainEl.style.gridTemplateColumns = mainEl.style.gridTemplateRows = '';
    }
  }
  /** Largura (px) que a janela de imagem realmente usa dentro de uma faixa de `share` px. */
  function imageCol(pane, share, cellH) {
    pane._frame = null;
    if (!state.w || !(share > 0)) return null;
    const view = pane.querySelector('.view');
    const head = Math.max(30, view.querySelector('.vhead').offsetHeight) + 8;
    const bw = Math.max(40, share - 26), bh = Math.max(40, cellH - 26 - head);
    const fit = Math.min(bw / state.w, bh / state.h);
    const cw = state.w * fit * state.zoom;
    const col = Math.min(share, Math.max(230, Math.min(cw, bw) + 26));
    // o quadro usa exatamente este cálculo (e não a coluna já estreitada), senão a imagem encolhe de novo
    pane._frame = { fit, bw: col - 26, bh, cellW: col };
    return col;
  }
  function savePanes() { try { localStorage.setItem('nana.panes', JSON.stringify(panes)); } catch (e) { /* ignora */ } }
  function panesChanged(save) { paneLayout(); layoutFrames(); render(); requestDraw(); if (save) savePanes(); }

  /** Liga uma divisória: `onDrag(ev)` recebe o evento do ponteiro; `onKey(dir)` as setas (-1 / +1). */
  function bindGutter(g, onDrag, onKey) {
    g.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      if (paneMode === 'wide') { // parte do tamanho que cada janela tem na tela agora
        panes.f1 = paneOrig.getBoundingClientRect().width; panes.f2 = paneMask.getBoundingClientRect().width;
        panes.f3 = pane3d.getBoundingClientRect().width;
      }
      g.classList.add('dragging');
      const move = (ev) => { onDrag(ev); panesChanged(false); };
      const up = (ev) => {
        g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up);
        g.classList.remove('dragging');
        onDrag(ev); panesChanged(true);
      };
      g.addEventListener('pointermove', move);
      g.addEventListener('pointerup', up);
    });
    g.addEventListener('keydown', (e) => {
      const dir = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      if (!dir) return;
      e.preventDefault(); onKey(dir); panesChanged(true);
    });
  }
  /** Divide o total a+b conforme a posição do ponteiro entre o começo do painel A e o fim do painel B. */
  function splitPair(ka, kb, A, B, pos, horizontal) {
    const ra = A.getBoundingClientRect(), rb = B.getBoundingClientRect();
    const start = horizontal ? ra.left : ra.top, end = horizontal ? rb.right : rb.bottom;
    const tot = panes[ka] + panes[kb];
    const t = Math.min(0.88, Math.max(0.12, (pos - start) / Math.max(1, end - start)));
    panes[ka] = tot * t; panes[kb] = tot * (1 - t);
  }
  const nudgePair = (ka, kb, dir) => {
    const tot = panes[ka] + panes[kb];
    const t = Math.min(0.88, Math.max(0.12, panes[ka] / tot + dir * 0.05));
    panes[ka] = tot * t; panes[kb] = tot * (1 - t);
  };
  /** Tela larga, divisória do 3D: o 3D ganha/perde largura e as duas imagens dividem a diferença igualmente. */
  function split3d(pos) {
    const r0 = paneOrig.getBoundingClientRect(), r3 = pane3d.getBoundingClientRect();
    const T = panes.f1 + panes.f2 + panes.f3;
    const t3 = Math.min(0.8, Math.max(0.1, (r3.right - pos) / Math.max(1, r3.right - r0.left)));
    resize3d(T * t3 - panes.f3);
  }
  function resize3d(delta) {
    const T = panes.f1 + panes.f2 + panes.f3, min = 0.08 * T;
    // o que o 3D ganha sai metade de cada imagem (se uma chegar no mínimo, a outra cede o resto)
    delta = Math.max(min - panes.f3, Math.min(delta, panes.f1 + panes.f2 - 2 * min));
    let d1 = delta / 2, d2 = delta / 2;
    if (panes.f1 - d1 < min) { d2 += d1 - (panes.f1 - min); d1 = panes.f1 - min; }
    if (panes.f2 - d2 < min) { d1 += d2 - (panes.f2 - min); d2 = panes.f2 - min; }
    panes.f1 -= d1; panes.f2 -= d2; panes.f3 += d1 + d2;
  }
  const paneOrig = $('paneOrig'), paneMask = $('paneMask'), pane3d = $('pane3d');
  bindGutter($('g1'), (ev) => splitPair('f1', 'f2', paneOrig, paneMask, ev.clientX, true), (d) => nudgePair('f1', 'f2', d));
  bindGutter($('g2'), (ev) => {
    if (paneMode === 'wide') split3d(ev.clientX);
    else { const r = mainEl.getBoundingClientRect(); panes.split = Math.min(0.85, Math.max(0.15, (ev.clientY - r.top) / r.height)); }
  }, (d) => {
    if (paneMode === 'wide') resize3d(-d * 0.05 * (panes.f1 + panes.f2 + panes.f3));
    else panes.split = Math.min(0.85, Math.max(0.15, panes.split + d * 0.05));
  });
  for (const g of [$('g1'), $('g2')]) {
    g.addEventListener('mousedown', (e) => e.preventDefault()); // o duplo clique não seleciona o texto vizinho
    g.addEventListener('dblclick', () => {
      try { getSelection().removeAllRanges(); } catch (e) { /* ignora */ }
      Object.assign(panes, { f1: 1, f2: 1, f3: 1, split: 0.6 }); panesChanged(true);
    });
  }
  paneLayout();

  /** Espaço disponível para a imagem dentro do painel (largura × altura em px de tela). */
  function frameBox(sc) {
    const pane = sc.closest('.pane'), view = sc.closest('.view');
    const pad = 26; // padding + borda do card
    const head = Math.max(30, view.querySelector('.vhead').offsetHeight) + 8;
    const cellW = pane.clientWidth;
    const cellH = paneMode === 'mobile' ? window.innerHeight * 0.6 : pane.clientHeight;
    return { bw: Math.max(40, cellW - pad), bh: Math.max(40, cellH - pad - head), cellW };
  }

  function layoutFrames() {
    if (!state.w) return;
    // duas passadas: ao estreitar o card o título pode quebrar em duas linhas e roubar altura da imagem
    paneLayout(); layoutFramesOnce(); paneLayout(); layoutFramesOnce();
  }
  function layoutFramesOnce() {
    for (const sc of scrollers) {
      const pre = sc.closest('.pane')._frame;
      const { bw, bh, cellW } = pre || frameBox(sc);
      const fit = pre ? pre.fit : Math.min(bw / state.w, bh / state.h);
      const cw = state.w * fit * state.zoom, ch = state.h * fit * state.zoom;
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
    relayout = requestAnimationFrame(() => { paneLayout(); layoutFrames(); render(); });
  }).observe(mainEl);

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
  for (const id of ['widthMM', 'thick', 'height', 'side', 'mode', 'stlSmooth', 'baseThick', 'baseHeight']) {
    $(id).addEventListener('input', () => { clearStl(); updateInfo(); });
  }
  window.addEventListener('resize', () => { paneLayout(); layoutFrames(); render(); });

  function updateInfo() {
    const wall = $('mode').value === 'wall';
    $('thickRow').style.display = wall ? '' : 'none';
    $('sideRow').style.display = wall ? '' : 'none';
    $('baseRows').style.display = wall ? '' : 'none';
    $('baseHeight').disabled = !(+$('baseThick').value > 0);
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
    state.stl = null; state.mesh = null;
    $('download').disabled = true;
    if ($('status').className !== 'err') setStatus('');
  }

  /** Lê os campos do card STL; lança erro com mensagem para o usuário se algo estiver inválido. */
  function stlParams() {
    const widthMM = +$('widthMM').value, thickness = +$('thick').value, height = +$('height').value;
    const mode = $('mode').value, side = $('side').value;
    if (!(widthMM > 0) || !(height > 0) || (mode === 'wall' && !(thickness > 0))) throw new Error('Informe largura, espessura e altura maiores que zero.');
    if (!state.mask || !state.mask.some((v) => v)) throw new Error('A imagem preta está vazia — ajuste o limiar.');
    const baseThick = Math.max(0, +$('baseThick').value || 0), baseHeight = Math.max(0, +$('baseHeight').value || 0);
    if (mode === 'wall' && baseThick > 0) {
      if (baseThick <= thickness) throw new Error('O espessamento da base precisa ser maior que a espessura da borda (' + thickness + ' mm).');
      if (!(baseHeight > 0) || baseHeight >= height) throw new Error('A altura do espessamento da base precisa ser maior que zero e menor que a altura da peça.');
    }
    return { mmPerPx: widthMM / state.w, thickness, height, mode, side, smooth: Math.max(0, +$('stlSmooth').value || 0), baseThick, baseHeight };
  }
  /** Gera a malha da imagem atual com os parâmetros do card STL. */
  function currentMesh() {
    const p = stlParams();
    const mesh = C.buildMesh(state.mask, state.w, state.h, p);
    if (!mesh.count) throw new Error('Nenhuma geometria gerada — a borda pode estar fina demais.');
    mesh.height = p.height;
    return mesh;
  }
  const sizeText = (bytes) => { const kb = bytes / 1024; return kb > 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb.toFixed(0) + ' KB'; };

  $('build').addEventListener('click', () => {
    if (!state.mask) return;
    try { stlParams(); } catch (err) { setStatus(err.message, 'err'); return; }
    setStatus('Gerando…');
    $('build').disabled = true;
    setTimeout(() => {
      try {
        const t0 = performance.now();
        const mesh = currentMesh();
        state.stl = C.toBinarySTL(mesh.tris);
        state.mesh = mesh;
        const b = mesh.bounds;
        setStatus(`Pronto em ${((performance.now() - t0) / 1000).toFixed(1)} s — ${mesh.count.toLocaleString('pt-BR')} triângulos, ` +
          `${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)} × ${fmt(mesh.height)} mm, ${sizeText(state.stl.byteLength)}.`, 'ok');
        $('download').disabled = false;
        show3d(mesh, 'peça atual');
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

  /** Salva um STL binário (no claude.ai vai dentro de um .zip). Retorna a mensagem de status. */
  async function saveStl(buf, base, setMsg) {
    const fname = `${base}.stl`;
    if (downloadsApi) {
      try {
        const zip = C.makeZip([{ name: fname, data: new Uint8Array(buf) }]);
        await downloadsApi.save({ filename: `${base}.zip`, data: new Blob([zip]) });
        setMsg(`Salvo ${base}.zip (contém ${fname}).`, 'ok');
      } catch (err) {
        if (err && err.code === 'declined') setMsg('Download cancelado.');
        else setMsg('Não foi possível salvar: ' + ((err && (err.message || err.code)) || err), 'err');
      }
      return;
    }
    const blob = new Blob([buf], { type: 'model/stl' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $('download').addEventListener('click', () => { if (state.stl) saveStl(state.stl, state.name, setStatus); });

  // ------------------------------------------------------------ juntar peças (várias imagens em um STL)
  // Cada peça guarda a máscara e os ajustes do STL (para poder ser refeita em outro tamanho) e a malha pronta.
  // Cada cópia é um item na mesa: centro (cx, cy em mm), ângulo (graus, livre) e escala.
  // Na aba "Mesa" os itens são arrastados, girados (alça redonda) e redimensionados (alças dos cantos).
  const montage = { pieces: [], items: [], seq: 0, sel: null };
  const mInfo = (msg, cls = '') => { const el = $('mInfo'); el.textContent = msg; el.className = 'hint' + (cls ? ' ' + cls : ''); };
  const plateSize = () => ({ W: Math.max(10, +$('mPlate').value || 220), D: Math.max(10, +$('mPlateD').value || 220) });
  const gapMM = () => Math.max(0, +$('mGap').value || 0);
  const RAD = Math.PI / 180;

  function thumbOfMask() {
    const c = document.createElement('canvas');
    const s = 80 / Math.max(state.w, state.h);
    c.width = Math.max(1, Math.round(state.w * s)); c.height = Math.max(1, Math.round(state.h * s));
    c.getContext('2d').drawImage(cvMask, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  /** Malha usada pelo item (a da peça, ou uma refeita no tamanho do item) e o fator de escala ainda pendente. */
  const itemMesh = (it) => it.mesh || it.piece;
  const pendingScale = (it) => it.scale / (it.meshScale || 1);
  /** Tamanho da peça no item (largura × comprimento em mm, sem o giro). */
  function itemDims(it) {
    const b = itemMesh(it).bounds, k = pendingScale(it);
    return [(b.maxX - b.minX) * k, (b.maxY - b.minY) * k];
  }
  /** Função que leva um ponto da malha (mm) para a mesa: escala pendente, giro em torno do centro, posição. */
  function itemXform(it) {
    const b = itemMesh(it).bounds, k = pendingScale(it);
    const mx = (b.minX + b.maxX) / 2, my = (b.minY + b.maxY) / 2;
    const c = Math.cos(it.angle * RAD), s = Math.sin(it.angle * RAD);
    return (X, Y) => { const u = (X - mx) * k, v = (Y - my) * k; return [it.cx + u * c - v * s, it.cy + u * s + v * c]; };
  }
  /** Contornos externos do item já na mesa. */
  function itemOutlines(it) {
    const f = itemXform(it);
    return itemMesh(it).polys.map((p) => p.outer.map(([X, Y]) => f(X, Y)));
  }
  /** Caixa (alinhada aos eixos) ocupada pelo item na mesa. */
  function itemBox(it) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of itemOutlines(it)) for (const [x, y] of r) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return { x0, y0, x1, y1 };
  }
  const boxesHit = (a, b, gap = 0) => a.x0 < b.x1 + gap && b.x0 < a.x1 + gap && a.y0 < b.y1 + gap && b.y0 < a.y1 + gap;
  const outside = (it) => { const { W, D } = plateSize(), b = itemBox(it); return b.x0 < -1e-6 || b.y0 < -1e-6 || b.x1 > W + 1e-6 || b.y1 > D + 1e-6; };

  function segsCross(a, b, c, d) {
    const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
  }
  function inRing(x, y, r) {
    let inside = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      if ((r[i][1] > y) !== (r[j][1] > y) && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
    }
    return inside;
  }
  /** As peças se tocam de verdade? (contornos externos se cruzam ou uma está dentro da outra) */
  function itemsCollide(a, b) {
    if (!boxesHit(itemBox(a), itemBox(b))) return false;
    const A = itemOutlines(a), B = itemOutlines(b);
    for (const ra of A) for (const rb of B) {
      if (inRing(ra[0][0], ra[0][1], rb) || inRing(rb[0][0], rb[0][1], ra)) return true;
      for (let i = 0; i < ra.length; i++) {
        const p = ra[i], q = ra[(i + 1) % ra.length];
        for (let j = 0; j < rb.length; j++) if (segsCross(p, q, rb[j], rb[(j + 1) % rb.length])) return true;
      }
    }
    return false;
  }
  function collisions() {
    const bad = new Set(montage.items.filter(outside));
    let pairs = 0;
    for (let i = 0; i < montage.items.length; i++) for (let j = i + 1; j < montage.items.length; j++) {
      if (itemsCollide(montage.items[i], montage.items[j])) { bad.add(montage.items[i]); bad.add(montage.items[j]); pairs++; }
    }
    return { bad, pairs };
  }

  /** Coloca o item no primeiro lugar livre (de baixo para cima, da esquerda para a direita), pela caixa ocupada. */
  function placeFree(it, others) {
    const { W, D } = plateSize(), gap = gapMM();
    it.cx = 0; it.cy = 0;
    const b0 = itemBox(it), w = b0.x1 - b0.x0, h = b0.y1 - b0.y0;
    const boxes = others.map(itemBox);
    const xs = [0, ...boxes.map((o) => o.x1 + gap)], ys = [0, ...boxes.map((o) => o.y1 + gap)];
    const cands = [];
    for (const y of ys) for (const x of xs) if (x + w <= W + 1e-6 && y + h <= D + 1e-6) cands.push([x, y]);
    cands.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    const at = (x, y) => { it.cx = x - b0.x0; it.cy = y - b0.y0; };
    for (const [x, y] of cands) {
      const box = { x0: x, y0: y, x1: x + w, y1: y + h };
      if (!boxes.some((o) => boxesHit(box, o, gap - 1e-6))) { at(x, y); return true; }
    }
    at(Math.max(W, ...boxes.map((o) => o.x1)) + gap, 0); // não cabe: fica ao lado da mesa (em vermelho)
    return false;
  }
  /** Ajusta a quantidade de itens de cada peça às cópias pedidas (novas cópias vão para um lugar livre). */
  function syncItems() {
    montage.items = montage.items.filter((it) => montage.pieces.includes(it.piece));
    for (const p of montage.pieces) {
      const mine = montage.items.filter((it) => it.piece === p);
      while (mine.length > p.qty) { const it = mine.pop(); montage.items.splice(montage.items.indexOf(it), 1); }
      while (mine.length < p.qty) {
        const it = { piece: p, cx: 0, cy: 0, angle: 0, scale: 1, meshScale: 1, mesh: null };
        placeFree(it, montage.items);
        montage.items.push(it); mine.push(it);
      }
    }
    if (!montage.items.includes(montage.sel)) montage.sel = null;
  }
  function autoArrange() {
    const all = montage.items.slice().sort((a, b) => { const A = itemBox(a), B = itemBox(b); return (B.y1 - B.y0) - (A.y1 - A.y0); });
    const placed = [];
    for (const it of all) { placeFree(it, placed); placed.push(it); }
    montageChanged();
  }

  /** Refaz a malha do item no tamanho escolhido (a parede continua com a espessura certa). */
  function rebuildItem(it) {
    if (Math.abs(pendingScale(it) - 1) < 1e-4) return;
    const p = it.piece;
    if (Math.abs(it.scale - 1) < 1e-4) { it.mesh = null; it.meshScale = 1; return; }
    const mesh = C.buildMesh(p.mask, p.w, p.h, { ...p.params, mmPerPx: p.params.mmPerPx * it.scale });
    if (!mesh.count) throw new Error('A peça ficou pequena demais para a espessura da borda.');
    it.mesh = { tris: mesh.tris, bounds: mesh.bounds, polys: mesh.polys };
    it.meshScale = it.scale;
  }

  $('mAdd').addEventListener('click', () => {
    if (!state.mask) return;
    $('mAdd').disabled = true;
    mInfo('Gerando a peça…');
    setTimeout(() => {
      try {
        const params = stlParams();
        // reaproveita o STL já gerado (se nada mudou desde então); senão gera agora
        const mesh = state.stl && state.mesh ? state.mesh : currentMesh();
        const used = montage.pieces.filter((p) => p.base === state.name).length;
        montage.pieces.push({ id: ++montage.seq, base: state.name, name: used ? `${state.name} (${used + 1})` : state.name,
          tris: mesh.tris, bounds: mesh.bounds, polys: mesh.polys, height: mesh.height, qty: 1, thumb: thumbOfMask(),
          mask: Uint8Array.from(state.mask), w: state.w, h: state.h, params });
        renderPieces();
        montageChanged(true);
      } catch (err) {
        console.error(err);
        mInfo('Erro: ' + err.message, 'err');
      } finally {
        $('mAdd').disabled = !state.mask;
      }
    }, 30);
  });

  function renderPieces() {
    const list = $('mList');
    list.textContent = '';
    for (const p of montage.pieces) {
      const row = document.createElement('div');
      row.className = 'piece';
      const img = document.createElement('img'); img.src = p.thumb; img.alt = '';
      const info = document.createElement('div'); info.className = 'pinfo';
      const b = p.bounds;
      const nm = document.createElement('b'); nm.textContent = p.name; nm.title = p.name;
      const sz = document.createElement('small'); sz.textContent = `${fmt(b.maxX - b.minX)} × ${fmt(b.maxY - b.minY)} × ${fmt(p.height)} mm`;
      info.append(nm, sz);
      const qty = document.createElement('input');
      qty.type = 'number'; qty.min = '1'; qty.max = '50'; qty.step = '1'; qty.value = p.qty; qty.title = 'Cópias desta peça';
      qty.setAttribute('aria-label', 'Cópias de ' + p.name);
      qty.addEventListener('input', () => { const v = Math.round(+qty.value); if (v >= 1 && v <= 50) { p.qty = v; montageChanged(); } });
      qty.addEventListener('change', () => { qty.value = p.qty; });
      const del = document.createElement('button'); del.className = 'del'; del.textContent = '×'; del.title = 'Tirar da montagem';
      del.setAttribute('aria-label', 'Tirar ' + p.name + ' da montagem');
      del.addEventListener('click', () => { montage.pieces = montage.pieces.filter((q) => q !== p); renderPieces(); montageChanged(); });
      row.append(img, info, qty, del);
      list.appendChild(row);
    }
    const has = montage.pieces.length > 0;
    $('mView').disabled = $('mDownload').disabled = $('mClear').disabled = $('mArrange').disabled = !has;
    if (!has) mInfo('Nenhuma peça ainda.');
  }

  /** Junta as cópias, nas posições/ângulos/tamanhos da mesa, em uma malha só. */
  function buildMontage() {
    let total = 0;
    for (const it of montage.items) total += itemMesh(it).tris.length;
    const tris = new Float32Array(total);
    let o = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, maxH = 0;
    for (const it of montage.items) {
      const f = itemXform(it), t = itemMesh(it).tris;
      for (let i = 0; i < t.length; i += 3) {
        const [x, y] = f(t[i], t[i + 1]);
        tris[o++] = x; tris[o++] = y; tris[o++] = t[i + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      maxH = Math.max(maxH, it.piece.height);
    }
    return { tris, count: tris.length / 9, bounds: { minX: x0, minY: y0, maxX: x1, maxY: y1 }, height: maxH, n: montage.items.length };
  }

  function montageStatus() {
    const n = montage.items.length;
    if (!n) return;
    const { bad, pairs } = collisions();
    const out = montage.items.filter(outside).length;
    const { W, D } = plateSize();
    const warn = [out ? `${out} fora da mesa` : '', pairs ? `${pairs} ${pairs === 1 ? 'par de peças se tocando' : 'pares de peças se tocando'}` : ''].filter(Boolean).join(', ');
    mInfo(`${n} ${n === 1 ? 'peça' : 'peças'} na mesa de ${fmt(W)} × ${fmt(D)} mm.` +
      (warn ? ` Atenção: ${warn} (em vermelho na aba Mesa).` : ' Na aba Mesa: arraste para mover, alça redonda gira, cantos redimensionam.'), bad.size ? 'err' : '');
  }

  /** Atualiza mesa, 3D e mensagens depois de qualquer mudança na montagem. */
  function montageChanged(focus) {
    syncItems();
    montageStatus();
    if (montage.items.length) {
      const m = buildMontage();
      show3d(m, `montagem: ${m.n} ${m.n === 1 ? 'peça' : 'peças'}`, true);
      if (focus) setTab('plate');
    }
    drawPlate();
  }
  $('mView').addEventListener('click', () => { montageChanged(); setTab('3d'); });
  $('mArrange').addEventListener('click', autoArrange);
  for (const id of ['mPlate', 'mPlateD', 'mGap']) $(id).addEventListener('input', () => { montageStatus(); drawPlate(); });
  $('mClear').addEventListener('click', () => { montage.pieces = []; montage.items = []; renderPieces(); drawPlate(); });
  $('mDownload').addEventListener('click', () => {
    if (!montage.items.length) return;
    const m = buildMontage();
    saveStl(C.toBinarySTL(m.tris), 'montagem', (msg, cls) => { montageStatus(); if (cls === 'err' || /Salvo|cancelado/.test(msg)) mInfo(msg, cls); });
  });

  // ---- aba "Mesa": vista de cima; arrastar move, alça redonda gira, alças dos cantos redimensionam
  const plateBox = $('plateView'), plateCv = $('plateCanvas'), plateCtx = plateCv.getContext('2d');
  let plateMap = null; // conversão mm <-> px de tela
  let plateDrag = null; // { kind: 'move'|'rotate'|'scale', it, ... }
  function setTab(tab) {
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === tab));
    $('preview3d').hidden = tab !== '3d';
    plateBox.hidden = tab !== 'plate';
    if (tab === 'plate') drawPlate(); else requestDraw();
  }
  for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => setTab(b.dataset.tab));
  if (window.ResizeObserver) new ResizeObserver(() => drawPlate()).observe(plateBox);

  /** Cantos da caixa girada do item (na mesa, mm) e a posição da alça de giro. */
  function itemFrame(it) {
    const [w, h] = itemDims(it), c = Math.cos(it.angle * RAD), s = Math.sin(it.angle * RAD);
    const at = (u, v) => [it.cx + u * c - v * s, it.cy + u * s + v * c];
    const corners = [at(-w / 2, -h / 2), at(w / 2, -h / 2), at(w / 2, h / 2), at(-w / 2, h / 2)];
    const extra = 9 / plateMap.sc; // a alça de giro fica 9 px acima do lado de cima
    return { corners, rot: at(0, h / 2 + extra + 6 / plateMap.sc), top: at(0, h / 2), w, h };
  }

  function drawPlate() {
    if (plateBox.hidden) return;
    const dpr = window.devicePixelRatio || 1;
    const Wc = plateBox.clientWidth, Hc = plateBox.clientHeight;
    if (!Wc || !Hc) return;
    plateCv.width = Math.round(Wc * dpr); plateCv.height = Math.round(Hc * dpr);
    const ctx = plateCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = getComputedStyle(plateBox).getPropertyValue('--canvas-bg').trim() || '#2b1a10';
    ctx.fillRect(0, 0, Wc, Hc);
    const { W, D } = plateSize();
    // a vista inclui a mesa e as peças que estiverem fora dela (a escala não muda durante um arraste)
    if (!plateDrag || !plateMap) {
      let ex0 = 0, ey0 = 0, ex1 = W, ey1 = D;
      for (const it of montage.items) { const b = itemBox(it); ex0 = Math.min(ex0, b.x0); ey0 = Math.min(ey0, b.y0); ex1 = Math.max(ex1, b.x1); ey1 = Math.max(ey1, b.y1); }
      const m = 28, sc = Math.min((Wc - 2 * m) / (ex1 - ex0), (Hc - 2 * m) / (ey1 - ey0));
      plateMap = { sc, ox: m - ex0 * sc + ((Wc - 2 * m) - (ex1 - ex0) * sc) / 2, oy: Hc - m + ey0 * sc - ((Hc - 2 * m) - (ey1 - ey0) * sc) / 2 };
    }
    const { sc, ox, oy } = plateMap;
    const P = (x, y) => [ox + x * sc, oy - y * sc];
    // mesa + grade de 10 mm
    ctx.fillStyle = 'rgba(255,153,151,0.06)';
    ctx.fillRect(ox, oy - D * sc, W * sc, D * sc);
    ctx.strokeStyle = 'rgba(255,153,151,0.14)'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 10; x < W; x += 10) { ctx.moveTo(...P(x, 0)); ctx.lineTo(...P(x, D)); }
    for (let y = 10; y < D; y += 10) { ctx.moveTo(...P(0, y)); ctx.lineTo(...P(W, y)); }
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,153,151,0.6)'; ctx.lineWidth = 1.5;
    ctx.strokeRect(ox, oy - D * sc, W * sc, D * sc);
    ctx.fillStyle = 'rgba(255,214,205,0.75)'; ctx.font = '12px Nunito, system-ui, sans-serif';
    ctx.fillText(`mesa ${fmt(W)} × ${fmt(D)} mm`, ox + 4, oy - D * sc - 7);
    if (!montage.items.length) {
      ctx.textAlign = 'center';
      ctx.fillText('Adicione peças no card 6 para montá-las aqui.', Wc / 2, Hc / 2);
      ctx.textAlign = 'start';
      return;
    }
    const { bad } = collisions();
    for (const it of montage.items) {
      const f = itemXform(it);
      ctx.beginPath();
      for (const poly of itemMesh(it).polys) for (const ring of [poly.outer, ...poly.holes]) {
        ring.forEach(([X, Y], i) => { const [px, py] = P(...f(X, Y)); i ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
        ctx.closePath();
      }
      ctx.fillStyle = bad.has(it) ? 'rgba(255,90,80,0.9)' : it === montage.sel ? '#ffb3b1' : '#ff9997';
      ctx.fill('evenodd');
    }
    // item escolhido: caixa girada, alças e medidas ao vivo
    const it = montage.sel;
    if (it) {
      const fr = itemFrame(it), C4 = fr.corners.map((p) => P(...p));
      ctx.save();
      ctx.strokeStyle = '#ffffff'; ctx.setLineDash([5, 4]); ctx.lineWidth = 1.2;
      ctx.beginPath(); C4.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
      ctx.setLineDash([]);
      const [tx, ty] = P(...fr.top), [rx, ry] = P(...fr.rot);
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(rx, ry); ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#6f4120'; ctx.lineWidth = 1.5;
      for (const [x, y] of C4) { ctx.beginPath(); ctx.rect(x - 5, y - 5, 10, 10); ctx.fill(); ctx.stroke(); }
      ctx.beginPath(); ctx.arc(rx, ry, 6.5, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      // etiqueta: largura × comprimento (e ângulo)
      const ang = ((Math.round(it.angle) % 360) + 360) % 360;
      const label = `${fmt(fr.w)} × ${fmt(fr.h)} mm` + (ang ? ` · ${ang}°` : '') + (Math.abs(it.scale - 1) > 1e-3 ? ` · ${Math.round(it.scale * 100)}%` : '');
      ctx.font = '600 12.5px Nunito, system-ui, sans-serif';
      const tw = ctx.measureText(label).width;
      const ys = C4.map((p) => p[1]), xs = C4.map((p) => p[0]);
      const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys, ry), by1 = Math.max(...ys, ry), mid = (bx0 + bx1) / 2;
      // etiqueta fora da peça e longe da alça de giro: embaixo, em cima, à direita ou à esquerda (o que couber)
      const LW = tw + 14, spots = [[mid - LW / 2, by1 + 12], [mid - LW / 2, by0 - 34], [bx1 + 12, (by0 + by1) / 2 - 11], [bx0 - LW - 12, (by0 + by1) / 2 - 11]];
      const fits = ([x, y]) => x >= 4 && y >= 4 && x + LW <= Wc - 4 && y + 22 <= Hc - 4;
      let [lx, ly] = spots.find(fits) || [Math.max(4, Math.min(Wc - LW - 4, mid - LW / 2)), 6];
      ctx.fillStyle = 'rgba(43,26,16,0.92)'; ctx.strokeStyle = '#ff9997'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(lx, ly, tw + 14, 22, 11) : ctx.rect(lx, ly, tw + 14, 22); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillText(label, lx + 7, ly + 15.5);
      ctx.restore();
    }
  }

  /** Converte o ponteiro para mm da mesa. */
  function plateXY(e) {
    const r = plateCv.getBoundingClientRect();
    return [(e.clientX - r.left - plateMap.ox) / plateMap.sc, (plateMap.oy - (e.clientY - r.top)) / plateMap.sc];
  }
  /** O que está sob o ponteiro: alça do item escolhido, ou um item (pelo contorno ou pela caixa girada). */
  function plateHit(e) {
    if (!plateMap) return null;
    const [x, y] = plateXY(e), tol = 12 / plateMap.sc; // alças fáceis de pegar (12 px)
    const it = montage.sel;
    if (it) {
      const fr = itemFrame(it);
      if (Math.hypot(x - fr.rot[0], y - fr.rot[1]) <= tol) return { kind: 'rotate', it, x, y };
      for (const c of fr.corners) if (Math.hypot(x - c[0], y - c[1]) <= tol) return { kind: 'scale', it, x, y };
    }
    for (let i = montage.items.length - 1; i >= 0; i--) {
      const o = montage.items[i];
      if (inRing(x, y, itemFrame(o).corners)) return { kind: 'move', it: o, x, y };
    }
    return { kind: null, it: null, x, y };
  }
  plateCv.addEventListener('pointerdown', (e) => {
    const h = plateHit(e);
    if (!h) return;
    e.preventDefault(); // não seleciona texto da página ao arrastar
    plateCv.focus({ preventScroll: true }); // as teclas (setas, R, +/-) passam a agir na peça
    if (!h.it) { montage.sel = null; drawPlate(); return; }
    montage.sel = h.it;
    // a peça escolhida vai para cima das outras
    montage.items.splice(montage.items.indexOf(h.it), 1); montage.items.push(h.it);
    const it = h.it;
    plateDrag = { kind: h.kind, it, moved: false, x0: h.x, y0: h.y, cx0: it.cx, cy0: it.cy, angle0: it.angle, scale0: it.scale,
      a0: Math.atan2(h.y - it.cy, h.x - it.cx), d0: Math.max(1e-6, Math.hypot(h.x - it.cx, h.y - it.cy)) };
    plateCv.setPointerCapture(e.pointerId);
    drawPlate();
  });
  plateCv.addEventListener('pointermove', (e) => {
    const h = plateHit(e);
    if (!plateDrag) {
      plateCv.style.cursor = !h ? 'default' : h.kind === 'rotate' ? 'alias' : h.kind === 'scale' ? 'nwse-resize' : h.it ? 'grab' : 'default';
      return;
    }
    const d = plateDrag, it = d.it, [x, y] = plateXY(e);
    if (d.kind === 'move') {
      it.cx = Math.round((d.cx0 + x - d.x0) * 2) / 2; it.cy = Math.round((d.cy0 + y - d.y0) * 2) / 2; // passos de 0,5 mm
      plateCv.style.cursor = 'grabbing';
    } else if (d.kind === 'rotate') {
      let a = d.angle0 + (Math.atan2(y - it.cy, x - it.cx) - d.a0) / RAD;
      a = e.shiftKey ? Math.round(a / 15) * 15 : Math.round(a); // Shift: de 15 em 15°
      it.angle = ((a % 360) + 360) % 360;
    } else if (d.kind === 'scale') {
      // proporcional: a distância ao centro define o tamanho; arredonda para 0,5% (ou 5% com Shift)
      let k = d.scale0 * Math.hypot(x - it.cx, y - it.cy) / d.d0;
      k = e.shiftKey ? Math.round(k * 20) / 20 : Math.round(k * 200) / 200;
      it.scale = Math.max(0.05, Math.min(20, k));
    }
    d.moved = true;
    drawPlate();
  });
  const endPlateDrag = () => {
    const d = plateDrag;
    if (!d) return;
    plateDrag = null;
    if (!d.moved) { drawPlate(); return; }
    if (d.kind === 'scale') rescaleAndUpdate(d.it); else montageChanged();
  };
  plateCv.addEventListener('pointerup', endPlateDrag);
  plateCv.addEventListener('pointercancel', endPlateDrag);
  /** Depois de redimensionar: refaz a malha no novo tamanho (espessura da borda continua exata). */
  function rescaleAndUpdate(it) {
    mInfo('Ajustando o tamanho da peça…');
    setTimeout(() => {
      try { rebuildItem(it); montageChanged(); } catch (err) { console.error(err); mInfo('Erro: ' + err.message, 'err'); }
    }, 20);
  }
  plateCv.addEventListener('dblclick', (e) => { const h = plateHit(e); if (h && h.it) rotateItem(h.it, 90); });
  function rotateItem(it, deg) { it.angle = (((Math.round(it.angle + deg)) % 360) + 360) % 360; montageChanged(); }
  plateCv.addEventListener('keydown', (e) => {
    const it = montage.sel;
    if (!it) return;
    const step = e.shiftKey ? 10 : 1;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
    if (d) { e.preventDefault(); it.cx += d[0]; it.cy += d[1]; montageChanged(); }
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotateItem(it, e.shiftKey ? -15 : 15); }
    else if (e.key === '+' || e.key === '=' || e.key === '-') {
      e.preventDefault(); it.scale = Math.max(0.05, it.scale * (e.key === '-' ? 1 / 1.05 : 1.05)); rescaleAndUpdate(it);
    } else if (e.key === 'Escape') { montage.sel = null; drawPlate(); }
  });

  // ------------------------------------------------------------ pré-visualização 3D (canvas, sem bibliotecas)
  const view = { canvas: null, ctx: null, tris: null, n: 0, size: 1, zmax: 1, yaw: -0.6, pitch: 0.9, zoom: 1, dirty: false };

  function show3d(mesh, label, keepTab) {
    const box = $('preview3d');
    if (!keepTab) setTab('3d');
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
    $('meshInfo').textContent = `— ${label || 'peça atual'} · arraste para girar, role para zoom`;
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
  // ao entrar no site, só o card 1 (Imagem) fica aberto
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
    const apply = (collapsed) => {
      card.classList.toggle('collapsed', collapsed);
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.title = collapsed ? 'Mostrar' : 'Recolher';
      btn.setAttribute('aria-label', btn.title);
    };
    apply(idx !== 0);
    h2.addEventListener('click', () => {
      const c = !card.classList.contains('collapsed');
      apply(c);
      if (c) cancelToolsIn(card); // card recolhido: a ferramenta dele deixa de valer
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

  // trocar o menu (vertical/horizontal) muda o espaço das janelas
  window.addEventListener('nana-menu', () => { paneLayout(); layoutFrames(); render(); requestDraw(); });

  renderPieces();
  syncPolyUi();
  syncThrHint();
  updateInfo();
})();
