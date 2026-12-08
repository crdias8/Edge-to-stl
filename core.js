/*
 * core.js — processamento de imagem e geração de STL (sem dependências de UI).
 * Não depende de nenhuma biblioteca externa (funciona offline).
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- imagem

  /** Converte ImageData em tons de cinza (Float32, 0..255). Pixels transparentes viram branco. */
  function toGray(imgData) {
    const { data, width, height } = imgData;
    const g = new Float32Array(width * height);
    for (let i = 0, p = 0; i < g.length; i++, p += 4) {
      const a = data[p + 3] / 255;
      const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      g[i] = lum * a + 255 * (1 - a);
    }
    return g;
  }

  /** Desfoque de caixa separável, aplicado 3x (aproxima um gaussiano). */
  function blur(src, w, h, radius) {
    if (radius <= 0) return Float32Array.from(src);
    let a = Float32Array.from(src);
    let b = new Float32Array(src.length);
    const r = Math.max(1, Math.round(radius));
    for (let pass = 0; pass < 3; pass++) {
      // horizontal
      for (let y = 0; y < h; y++) {
        const row = y * w;
        let acc = 0;
        for (let x = -r; x <= r; x++) acc += a[row + Math.min(w - 1, Math.max(0, x))];
        for (let x = 0; x < w; x++) {
          b[row + x] = acc / (2 * r + 1);
          acc += a[row + Math.min(w - 1, x + r + 1)] - a[row + Math.max(0, x - r)];
        }
      }
      // vertical
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let y = -r; y <= r; y++) acc += b[Math.min(h - 1, Math.max(0, y)) * w + x];
        for (let y = 0; y < h; y++) {
          a[y * w + x] = acc / (2 * r + 1);
          acc += b[Math.min(h - 1, y + r + 1) * w + x] - b[Math.max(0, y - r) * w + x];
        }
      }
    }
    return a;
  }

  /** Limiar automático de Otsu. */
  function otsu(gray) {
    const hist = new Float64Array(256);
    for (let i = 0; i < gray.length; i++) hist[Math.min(255, Math.max(0, gray[i] | 0))]++;
    const total = gray.length;
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, bestT = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; bestT = t; }
    }
    return bestT;
  }

  /** Máscara binária: 1 = objeto. Por padrão o objeto é o que for mais escuro que o limiar. */
  function threshold(gray, t, invert) {
    const m = new Uint8Array(gray.length);
    for (let i = 0; i < gray.length; i++) m[i] = (invert ? gray[i] > t : gray[i] <= t) ? 1 : 0;
    return m;
  }

  /** Rotula componentes conectados (vizinhança 4) com valor `value`. */
  function components(mask, w, h, value = 1) {
    const labels = new Int32Array(w * h).fill(-1);
    const sizes = [];
    const stack = new Int32Array(w * h);
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] !== value || labels[i] !== -1) continue;
      const id = sizes.length;
      let sp = 0, n = 0;
      stack[sp++] = i;
      labels[i] = id;
      while (sp) {
        const p = stack[--sp];
        n++;
        const x = p % w, y = (p - x) / w;
        if (x > 0 && mask[p - 1] === value && labels[p - 1] === -1) { labels[p - 1] = id; stack[sp++] = p - 1; }
        if (x < w - 1 && mask[p + 1] === value && labels[p + 1] === -1) { labels[p + 1] = id; stack[sp++] = p + 1; }
        if (y > 0 && mask[p - w] === value && labels[p - w] === -1) { labels[p - w] = id; stack[sp++] = p - w; }
        if (y < h - 1 && mask[p + w] === value && labels[p + w] === -1) { labels[p + w] = id; stack[sp++] = p + w; }
      }
      sizes.push(n);
    }
    return { labels, sizes };
  }

  /** Remove objetos menores que minArea pixels. */
  function removeSmall(mask, w, h, minArea) {
    if (minArea <= 1) return mask;
    const { labels, sizes } = components(mask, w, h, 1);
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) if (labels[i] >= 0 && sizes[labels[i]] >= minArea) out[i] = 1;
    return out;
  }

  /** Mantém apenas o maior objeto. */
  function keepLargest(mask, w, h) {
    const { labels, sizes } = components(mask, w, h, 1);
    if (!sizes.length) return mask;
    let best = 0;
    for (let i = 1; i < sizes.length; i++) if (sizes[i] > sizes[best]) best = i;
    const out = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) if (labels[i] === best) out[i] = 1;
    return out;
  }

  /** Preenche furos: todo fundo não alcançável a partir da borda da imagem vira objeto. */
  function fillHoles(mask, w, h) {
    const out = Uint8Array.from(mask);
    const seen = new Uint8Array(w * h);
    const stack = new Int32Array(w * h);
    let sp = 0;
    const push = (p) => { if (!mask[p] && !seen[p]) { seen[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp];
      const x = p % w, y = (p - x) / w;
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (y > 0) push(p - w);
      if (y < h - 1) push(p + w);
    }
    for (let i = 0; i < out.length; i++) if (!mask[i] && !seen[i]) out[i] = 1;
    return out;
  }

  /** Pinta (valor 1) um polígono na máscara — regra par/ímpar, amostrando no centro dos pixels. */
  function fillPolygon(mask, w, h, pts, value = 1) {
    const n = pts.length;
    if (n < 3) return;
    for (let y = 0; y < h; y++) {
      const cy = y + 0.5;
      const xs = [];
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > cy) !== (yj > cy)) xs.push(xi + ((cy - yi) / (yj - yi)) * (xj - xi));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const x0 = Math.max(0, Math.ceil(xs[k] - 0.5));
        const x1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
        for (let x = x0; x <= x1; x++) mask[y * w + x] = value;
      }
    }
  }

  // ------------------------------------------------- borda da imagem / polígono

  /** Projeta um ponto no ponto mais próximo da borda do retângulo [0,w]x[0,h]. */
  function snapToBorder(x, y, w, h) {
    x = Math.min(w, Math.max(0, x));
    y = Math.min(h, Math.max(0, y));
    const d = [x, w - x, y, h - y];
    const m = Math.min(...d);
    if (m === d[0]) return [0, y];
    if (m === d[1]) return [w, y];
    if (m === d[2]) return [x, 0];
    return [x, h];
  }

  /** Distância de um ponto até a borda da imagem. */
  function borderDistance(x, y, w, h) {
    return Math.min(x, w - x, y, h - y);
  }

  /** Parâmetro de perímetro (sentido horário na tela) de um ponto que está na borda. */
  function perimParam(p, w, h) {
    const [x, y] = p, eps = 1e-6;
    if (y <= eps) return x;
    if (x >= w - eps) return w + y;
    if (y >= h - eps) return w + h + (w - x);
    return 2 * w + h + (h - y);
  }

  /**
   * Fecha um polígono cujo primeiro e último pontos estão na borda, seguindo a borda da imagem.
   * flip=false usa o caminho mais curto pela borda; flip=true usa o outro lado.
   */
  function closeAlongBorder(pts, w, h, flip) {
    const L = 2 * (w + h);
    const corners = [[w, 0, w], [w, h, w + h], [0, h, 2 * w + h], [0, 0, 0]];
    const tEnd = perimParam(pts[pts.length - 1], w, h);
    const tStart = perimParam(pts[0], w, h);
    const fwd = ((tStart - tEnd) % L + L) % L; // andando no sentido horário de tEnd até tStart
    let clockwise = fwd <= L - fwd;
    if (flip) clockwise = !clockwise;
    const extra = [];
    const dist = clockwise ? fwd : L - fwd;
    const cs = corners
      .map(([x, y, t]) => {
        const d = clockwise ? ((t - tEnd) % L + L) % L : ((tEnd - t) % L + L) % L;
        return { x, y, d };
      })
      .filter((c) => c.d > 1e-9 && c.d < dist - 1e-9)
      .sort((a, b) => a.d - b.d);
    for (const c of cs) extra.push([c.x, c.y]);
    return pts.concat(extra);
  }

  // ------------------------------------------------- remoção de fundo

  const MAX_RGB_DIST = Math.sqrt(3) * 255;
  /** Distância de cor (0..100 %) entre o pixel i de `data` (RGBA) e a cor c=[r,g,b]. */
  function colorDistPct(data, i, c) {
    const p = 4 * i;
    const dr = data[p] - c[0], dg = data[p + 1] - c[1], db = data[p + 2] - c[2];
    return (Math.sqrt(dr * dr + dg * dg + db * db) / MAX_RGB_DIST) * 100;
  }

  function pixelColor(imgData, x, y) {
    const p = 4 * (Math.min(imgData.height - 1, Math.max(0, y | 0)) * imgData.width + Math.min(imgData.width - 1, Math.max(0, x | 0)));
    const d = imgData.data;
    return [d[p], d[p + 1], d[p + 2]];
  }

  /** Cor predominante (mediana por canal) dos pixels da borda da imagem. */
  function borderColor(imgData) {
    const { width: w, height: h, data } = imgData;
    const r = [], g = [], b = [];
    const add = (x, y) => { const p = 4 * (y * w + x); r.push(data[p]); g.push(data[p + 1]); b.push(data[p + 2]); };
    for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { add(0, y); add(w - 1, y); }
    const med = (a) => { a.sort((u, v) => u - v); return a[a.length >> 1]; };
    return [med(r), med(g), med(b)];
  }

  /**
   * Calcula o mapa de fundo (1 = fundo, removido).
   * entries: [{type:'seed', x, y, color} | {type:'color', color} | {type:'border', color}]
   * keep:    [{x, y, color}] — pontos do que deve ficar.
   * opts:    { tol (%), contiguous }
   * Um pixel só é fundo se estiver dentro da tolerância de uma cor de fundo E mais perto dela do que
   * de qualquer cor marcada como "fica". Se houver pontos "fica", só sobram as regiões que os contêm.
   */
  function backgroundMask(imgData, entries, keep, opts) {
    const { width: w, height: h, data } = imgData;
    const N = w * h;
    const bg = new Uint8Array(N);
    if (!entries.length) return bg;
    const tol = opts.tol;
    const keepColors = keep.map((k) => k.color);
    const keepDist = (i) => {
      let m = Infinity;
      for (const c of keepColors) { const d = colorDistPct(data, i, c); if (d < m) m = d; }
      return m;
    };
    const isBg = (i, c) => { const d = colorDistPct(data, i, c); return d <= tol && d < keepDist(i); };

    const stack = new Int32Array(N);
    for (const e of entries) {
      const c = e.color;
      if (e.type === 'color' || !opts.contiguous) {
        for (let i = 0; i < N; i++) if (!bg[i] && isBg(i, c)) bg[i] = 1;
        continue;
      }
      // preenchimento por inundação a partir das sementes
      const seen = new Uint8Array(N);
      let sp = 0;
      const push = (i) => { if (!seen[i]) { seen[i] = 1; if (isBg(i, c)) { bg[i] = 1; stack[sp++] = i; } } };
      if (e.type === 'border') {
        for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
        for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
      } else {
        const i0 = (Math.min(h - 1, Math.max(0, e.y | 0))) * w + Math.min(w - 1, Math.max(0, e.x | 0));
        seen[i0] = 1; bg[i0] = 1; stack[sp++] = i0; // o pixel clicado é sempre fundo
      }
      while (sp) {
        const p = stack[--sp];
        const x = p % w, y = (p - x) / w;
        if (x > 0) push(p - 1);
        if (x < w - 1) push(p + 1);
        if (y > 0) push(p - w);
        if (y < h - 1) push(p + w);
      }
    }

    if (keep.length) {
      // mantém só as regiões (não-fundo) que contêm um ponto "fica"
      const fg = new Uint8Array(N);
      for (let i = 0; i < N; i++) fg[i] = bg[i] ? 0 : 1;
      const { labels } = components(fg, w, h, 1);
      const wanted = new Set();
      for (const k of keep) {
        const i = (Math.min(h - 1, Math.max(0, k.y | 0))) * w + Math.min(w - 1, Math.max(0, k.x | 0));
        if (labels[i] >= 0) wanted.add(labels[i]);
      }
      for (let i = 0; i < N; i++) if (!bg[i] && !wanted.has(labels[i])) bg[i] = 1;
    }
    return bg;
  }

  // ------------------------------------------------- contorno do objeto / polígono

  /** Laços do contorno da máscara (a "linha vermelha"), em coordenadas de pixel da máscara. */
  function contourLoops(mask, w, h) {
    const W = w + 2, H = h + 2;
    const f = new Float32Array(W * H).fill(-1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) f[(y + 1) * W + x + 1] = 1;
    return marchingSquares(f, W, H, 0).map((l) => l.map(([x, y]) => [x - 1, y - 1]));
  }

  /** Ponto mais próximo do contorno: { x, y, loop, seg, t, d } ou null. */
  function nearestOnLoops(loops, px, py) {
    let best = null;
    for (let li = 0; li < loops.length; li++) {
      const L = loops[li], n = L.length;
      for (let i = 0; i < n; i++) {
        const a = L[i], b = L[(i + 1) % n];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const len2 = dx * dx + dy * dy;
        let t = len2 ? ((px - a[0]) * dx + (py - a[1]) * dy) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const x = a[0] + t * dx, y = a[1] + t * dy;
        const d = Math.hypot(px - x, py - y);
        if (!best || d < best.d) best = { x, y, loop: li, seg: i, t, d };
      }
    }
    return best;
  }

  /**
   * Fecha um polígono que começa (sRef) e termina (eRef) no contorno, voltando pelo próprio contorno.
   * Retorna [caminhoMaisCurto, caminhoDoOutroLado]. Se os pontos estiverem em contornos diferentes,
   * fecha com uma reta.
   */
  function closeAlongLoop(pts, sRef, eRef, loops) {
    if (!sRef || !eRef || sRef.loop !== eRef.loop) return [pts.slice(), pts.slice()];
    const L = loops[sRef.loop], n = L.length;
    const cum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      const a = L[i], b = L[(i + 1) % n];
      cum[i + 1] = cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const P = cum[n];
    const param = (r) => cum[r.seg] + r.t * (cum[r.seg + 1] - cum[r.seg]);
    const sS = param(sRef), sE = param(eRef);
    const dist = ((sS - sE) % P + P) % P; // andando "para frente" no laço, de E até S
    const fwd = [], back = [];
    for (let k = 0; k < n; k++) {
      const df = ((cum[k] - sE) % P + P) % P;
      if (df > 1e-9 && df < dist - 1e-9) fwd.push([df, L[k]]);
      const db = ((sE - cum[k]) % P + P) % P;
      if (db > 1e-9 && db < P - dist - 1e-9) back.push([db, L[k]]);
    }
    fwd.sort((a, b) => a[0] - b[0]);
    back.sort((a, b) => a[0] - b[0]);
    const A = pts.concat(fwd.map((v) => v[1])), B = pts.concat(back.map((v) => v[1]));
    return dist <= P - dist ? [A, B] : [B, A];
  }

  // ------------------------------------------------- distância / campo

  /** Transformada de distância euclidiana (Felzenszwalb & Huttenlocher). Retorna distância (não ao quadrado). */
  function edt(feature, w, h) {
    const INF = 1e20;
    const f = new Float64Array(Math.max(w, h));
    const d = new Float64Array(Math.max(w, h));
    const v = new Int32Array(Math.max(w, h));
    const z = new Float64Array(Math.max(w, h) + 1);
    const grid = new Float64Array(w * h);
    for (let i = 0; i < grid.length; i++) grid[i] = feature[i] ? 0 : INF;

    function dt1(n) {
      let k = 0;
      v[0] = 0; z[0] = -INF; z[1] = INF;
      for (let q = 1; q < n; q++) {
        let s;
        while (true) {
          const r = v[k];
          s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
          if (s <= z[k] && k > 0) k--; else break;
        }
        if (s <= z[k]) { // k == 0
          v[0] = q; z[0] = -INF; z[1] = INF; continue;
        }
        k++; v[k] = q; z[k] = s; z[k + 1] = INF;
      }
      k = 0;
      for (let q = 0; q < n; q++) {
        while (z[k + 1] < q) k++;
        const r = v[k];
        d[q] = (q - r) * (q - r) + f[r];
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
      dt1(h);
      for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
      dt1(w);
      for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
    }
    return out;
  }

  /** Distância com sinal em pixels: positiva dentro do objeto, negativa fora. */
  function signedDistance(mask, w, h) {
    const outside = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) outside[i] = mask[i] ? 0 : 1;
    const dIn = edt(outside, w, h); // dentro: distância até o fundo
    const dOut = edt(mask, w, h);   // fora: distância até o objeto
    const s = new Float32Array(mask.length);
    for (let i = 0; i < s.length; i++) s[i] = mask[i] ? dIn[i] - 0.5 : -(dOut[i] - 0.5);
    return s;
  }

  /**
   * Troca, perto das linhas (|distância| ≤ band), a distância aproximada (pixels) pela distância exata
   * até os segmentos dos laços. Sem isso, o campo herda os "degraus" da rasterização e as paredes
   * saem com pequenos desvios; com a distância exata, as linhas da parede ficam contínuas.
   * `s` = campo com sinal (positivo dentro), amostrado no centro dos pixels; é alterado no lugar.
   */
  function refineDistance(s, loops, W, H, band) {
    const cell = Math.max(4, Math.ceil(band));
    const GW = Math.ceil(W / cell) + 1, GH = Math.ceil(H / cell) + 1;
    const grid = new Map();
    const segs = [];
    for (const L of loops) {
      for (let i = 0; i < L.length; i++) {
        const a = L[i], b = L[(i + 1) % L.length];
        const id = segs.length;
        segs.push([a[0], a[1], b[0], b[1]]);
        const x0 = Math.floor(Math.min(a[0], b[0]) / cell), x1 = Math.floor(Math.max(a[0], b[0]) / cell);
        const y0 = Math.floor(Math.min(a[1], b[1]) / cell), y1 = Math.floor(Math.max(a[1], b[1]) / cell);
        for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) {
          const key = gy * GW + gx;
          let list = grid.get(key);
          if (!list) grid.set(key, (list = []));
          list.push(id);
        }
      }
    }
    const lim = band + 1.5;
    for (let y = 0; y < H; y++) {
      const py = y + 0.5;
      for (let x = 0; x < W; x++) {
        const i = y * W + x, v = s[i];
        if (v > lim || v < -lim) continue;
        const px = x + 0.5;
        const gx0 = Math.floor((px - lim) / cell), gx1 = Math.floor((px + lim) / cell);
        const gy0 = Math.floor((py - lim) / cell), gy1 = Math.floor((py + lim) / cell);
        let best = Infinity;
        for (let gy = gy0; gy <= gy1; gy++) for (let gx = gx0; gx <= gx1; gx++) {
          const list = grid.get(gy * GW + gx);
          if (!list) continue;
          for (const id of list) {
            const [ax, ay, bx, by] = segs[id];
            const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
            let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
            t = t < 0 ? 0 : t > 1 ? 1 : t;
            const ex = ax + t * dx - px, ey = ay + t * dy - py, d2 = ex * ex + ey * ey;
            if (d2 < best) best = d2;
          }
        }
        if (best < Infinity) { const d = Math.sqrt(best); if (d <= lim + 1) s[i] = v >= 0 ? d : -d; }
      }
    }
    return s;
  }

  // ------------------------------------------------- contornos

  /**
   * Marching squares sobre um campo escalar (amostras nos centros dos pixels).
   * Retorna laços fechados em coordenadas de pixel [[x,y],...]. Região "dentro" = valor > iso.
   * A borda do campo deve estar abaixo de iso para que todos os laços fechem.
   */
  function marchingSquares(field, w, h, iso = 0) {
    const pos = new Map();   // id da aresta -> [x, y]
    const nbr = new Map();   // id da aresta -> [vizinho1, vizinho2]
    const inside = (i) => field[i] > iso;

    function edgePoint(id) {
      if (pos.has(id)) return;
      const cell = id >> 1;
      const x = cell % w, y = (cell - x) / w;
      let x2 = x, y2 = y;
      if (id & 1) y2 = y + 1; else x2 = x + 1;
      const v0 = field[y * w + x], v1 = field[y2 * w + x2];
      const t = (iso - v0) / (v1 - v0);
      pos.set(id, [x + 0.5 + t * (x2 - x), y + 0.5 + t * (y2 - y)]);
    }
    function link(a, b) {
      edgePoint(a); edgePoint(b);
      let la = nbr.get(a); if (!la) nbr.set(a, (la = []));
      let lb = nbr.get(b); if (!lb) nbr.set(b, (lb = []));
      la.push(b); lb.push(a);
    }

    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const ia = y * w + x, ib = ia + 1, id = ia + w, ic = id + 1;
        const a = inside(ia), b = inside(ib), c = inside(ic), d = inside(id);
        const code = (a ? 8 : 0) | (b ? 4 : 0) | (c ? 2 : 0) | (d ? 1 : 0);
        if (code === 0 || code === 15) continue;
        const T = 2 * ia;              // topo: aresta horizontal (x,y)
        const R = 2 * ib + 1;          // direita: aresta vertical (x+1,y)
        const B = 2 * id;              // base: aresta horizontal (x,y+1)
        const L = 2 * ia + 1;          // esquerda: aresta vertical (x,y)
        switch (code) {
          case 1: case 14: link(L, B); break;
          case 2: case 13: link(B, R); break;
          case 3: case 12: link(L, R); break;
          case 4: case 11: link(T, R); break;
          case 6: case 9: link(T, B); break;
          case 7: case 8: link(L, T); break;
          case 5: case 10: {
            const center = (field[ia] + field[ib] + field[ic] + field[id]) / 4 > iso;
            // code 10: a e c dentro; code 5: b e d dentro
            const separateBD = (code === 10) === center;
            if (separateBD) { link(T, R); link(B, L); } else { link(L, T); link(R, B); }
            break;
          }
        }
      }
    }

    const visited = new Set();
    const loops = [];
    for (const start of nbr.keys()) {
      if (visited.has(start)) continue;
      const loop = [];
      let prev = -1, cur = start;
      while (!visited.has(cur)) {
        visited.add(cur);
        loop.push(pos.get(cur));
        const ns = nbr.get(cur);
        const next = ns[0] !== prev ? ns[0] : ns[1];
        prev = cur; cur = next;
      }
      if (loop.length >= 3) loops.push(loop);
    }
    return loops;
  }

  /** Douglas–Peucker para laço fechado. */
  function simplifyClosed(pts, tol) {
    const n = pts.length;
    if (n < 8 || tol <= 0) return pts;
    // ponto mais distante do primeiro
    let far = 0, fd = -1;
    for (let i = 1; i < n; i++) {
      const dx = pts[i][0] - pts[0][0], dy = pts[i][1] - pts[0][1];
      const dd = dx * dx + dy * dy;
      if (dd > fd) { fd = dd; far = i; }
    }
    const keep = new Uint8Array(n);
    keep[0] = keep[far] = 1;
    const tol2 = tol * tol;
    const stack = [[0, far], [far, n]];
    while (stack.length) {
      const [s, e] = stack.pop();
      const P = pts[s], Q = pts[e % n];
      const dx = Q[0] - P[0], dy = Q[1] - P[1];
      const len2 = dx * dx + dy * dy;
      let best = -1, bi = -1;
      for (let i = s + 1; i < e; i++) {
        const px = pts[i][0] - P[0], py = pts[i][1] - P[1];
        let d2;
        if (len2 === 0) d2 = px * px + py * py;
        else { const c = px * dy - py * dx; d2 = (c * c) / len2; }
        if (d2 > best) { best = d2; bi = i; }
      }
      if (bi >= 0 && best > tol2) { keep[bi] = 1; stack.push([s, bi], [bi, e]); }
    }
    const out = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i]);
    return out.length >= 3 ? out : pts;
  }

  function signedArea(pts) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    return a / 2;
  }

  function pointInPolygon(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  function bbox(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return [x0, y0, x1, y1];
  }

  /**
   * Organiza laços em polígonos com furos. Coordenadas com Y para cima.
   * Retorna [{outer, holes: [...]}] com contorno externo anti-horário e furos horários.
   */
  function nestLoops(loops) {
    const info = loops.map((pts) => ({ pts, area: Math.abs(signedArea(pts)), box: bbox(pts), depth: 0, parent: -1 }));
    for (let i = 0; i < info.length; i++) {
      const [px, py] = info[i].pts[0];
      let parentArea = Infinity;
      for (let j = 0; j < info.length; j++) {
        if (i === j || info[j].area <= info[i].area) continue;
        const b = info[j].box;
        if (px < b[0] || px > b[2] || py < b[1] || py > b[3]) continue;
        if (pointInPolygon(px, py, info[j].pts)) {
          info[i].depth++;
          if (info[j].area < parentArea) { parentArea = info[j].area; info[i].parent = j; }
        }
      }
    }
    const polys = new Map();
    info.forEach((l, i) => {
      if (l.depth % 2 === 0) {
        const outer = signedArea(l.pts) > 0 ? l.pts : Object.assign(l.pts.slice().reverse(), { src: l.pts.src });
        polys.set(i, { outer, holes: [] });
      }
    });
    info.forEach((l) => {
      if (l.depth % 2 === 1 && polys.has(l.parent)) {
        const hole = signedArea(l.pts) < 0 ? l.pts : Object.assign(l.pts.slice().reverse(), { src: l.pts.src });
        polys.get(l.parent).holes.push(hole);
      }
    });
    return [...polys.values()];
  }

  // ------------------------------------------------- triangulação (ear clipping com furos)

  function makeNode(i, x, y, last) {
    const n = { i, x, y, prev: null, next: null };
    if (!last) { n.prev = n; n.next = n; }
    else { n.next = last.next; n.prev = last; last.next.prev = n; last.next = n; }
    return n;
  }
  const triArea = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x); // >0 = anti-horário
  const sameXY = (a, b) => a.x === b.x && a.y === b.y;
  function inTri(a, b, c, p) {
    return triArea(a, b, p) >= 0 && triArea(b, c, p) >= 0 && triArea(c, a, p) >= 0;
  }

  /** Liga um furo ao contorno externo por uma "ponte" (método de Eberly). */
  function bridgeHole(holeStart, outer) {
    // vértice mais à direita do furo
    let m = holeStart, p = holeStart;
    do { if (p.x > m.x || (p.x === m.x && p.y < m.y)) m = p; p = p.next; } while (p !== holeStart);
    // raio para +x: aresta mais próxima do contorno
    let best = null, bestX = Infinity;
    p = outer;
    do {
      const a = p, b = p.next;
      if ((a.y <= m.y && b.y >= m.y || b.y <= m.y && a.y >= m.y) && a.y !== b.y) {
        const x = a.x + ((m.y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (x >= m.x && x < bestX) { bestX = x; best = a.x > b.x ? a : b; if (x === m.x) break; }
      }
      p = p.next;
    } while (p !== outer);
    if (!best) return outer;
    // vértice reflexo dentro do triângulo (m, interseção, best) com menor ângulo
    const I = { x: bestX, y: m.y };
    let cand = best, minTan = Infinity;
    p = outer;
    do {
      if (p !== best && p.x > m.x && p.x <= best.x && !sameXY(p, best) &&
          (inTri(m, I, best, p) || inTri(m, best, I, p)) && triArea(p.prev, p, p.next) < 0) {
        const tan = Math.abs(p.y - m.y) / (p.x - m.x);
        if (tan < minTan || (tan === minTan && p.x > cand.x)) { minTan = tan; cand = p; }
      }
      p = p.next;
    } while (p !== outer);
    // une: cand -> m ... (furo) ... m' -> cand'
    const a2 = { i: cand.i, x: cand.x, y: cand.y, prev: null, next: null };
    const b2 = { i: m.i, x: m.x, y: m.y, prev: null, next: null };
    const an = cand.next, bp = m.prev;
    cand.next = m; m.prev = cand;
    a2.next = an; an.prev = a2;
    b2.next = a2; a2.prev = b2;
    bp.next = b2; b2.prev = bp;
    return outer;
  }

  function isEar(ear, strict) {
    const a = ear.prev, b = ear, c = ear.next;
    const ar = triArea(a, b, c);
    if (ar < 0 || (strict && ar === 0)) return false;
    const minX = Math.min(a.x, b.x, c.x), maxX = Math.max(a.x, b.x, c.x);
    const minY = Math.min(a.y, b.y, c.y), maxY = Math.max(a.y, b.y, c.y);
    let p = c.next;
    while (p !== a) {
      if (p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY &&
          !sameXY(p, a) && !sameXY(p, b) && !sameXY(p, c) &&
          inTri(a, b, c, p) && triArea(p.prev, p, p.next) <= 0) return false;
      p = p.next;
    }
    return true;
  }

  /**
   * Triangula um polígono com furos. outer: anti-horário; holes: horários. Coordenadas [x,y].
   * Retorna índices (em triplas) relativos à lista concatenada [outer, ...holes].
   */
  function triangulate(outer, holes = []) {
    let idx = 0;
    const ringList = (pts) => {
      let last = null;
      for (const [x, y] of pts) last = makeNode(idx++, x, y, last);
      return last.next;
    };
    let start = ringList(outer);
    const hs = holes.map(ringList).map((h) => {
      let m = h, p = h;
      do { if (p.x > m.x) m = p; p = p.next; } while (p !== h);
      return { node: h, maxX: m.x };
    }).sort((a, b) => b.maxX - a.maxX);
    for (const h of hs) start = bridgeHole(h.node, start);

    let count = 1;
    for (let p = start.next; p !== start; p = p.next) count++;
    const tris = [];
    let ear = start, stop = ear, pass = 0;
    while (count > 2) {
      const prev = ear.prev, next = ear.next;
      let ok;
      if (pass === 0) ok = isEar(ear, true);
      else if (pass === 1) ok = isEar(ear, false);
      else if (pass === 2) ok = triArea(prev, ear, next) >= 0;
      else ok = true;
      if (ok) {
        tris.push(prev.i, ear.i, next.i);
        prev.next = next; next.prev = prev;
        count--;
        ear = next; stop = next; pass = 0;
        continue;
      }
      ear = next;
      if (ear === stop) pass++; // deu a volta sem achar orelha: afrouxa o critério
    }
    return tris;
  }

  // ------------------------------------------------- STL

  /** Reamostra um laço fechado com pontos igualmente espaçados (passo `ds`). */
  function resampleClosed(pts, ds) {
    const n = pts.length;
    let per = 0;
    for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; per += Math.hypot(b[0] - a[0], b[1] - a[1]); }
    const m = Math.max(8, Math.round(per / ds));
    const step = per / m, out = [];
    let i = 0, acc = 0, segStart = 0; // acc = comprimento até o início do segmento i
    for (let k = 0; k < m; k++) {
      const t = k * step;
      while (i < n) {
        const a = pts[i], b = pts[(i + 1) % n];
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (acc + L >= t || i === n - 1) {
          const f = L > 0 ? Math.min(1, Math.max(0, (t - acc) / L)) : 0;
          out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
          break;
        }
        acc += L; i++;
      }
    }
    return out;
  }

  /**
   * Suaviza um laço fechado (filtro gaussiano ao longo do contorno, desvio `sigma` nas mesmas unidades
   * dos pontos). Tira o "serrilhado" dos pixels sem mudar a forma: curvas ficam contínuas.
   */
  function smoothClosed(pts, sigma, ds = 0.5) {
    if (!(sigma > 0) || pts.length < 4) return pts;
    const p = resampleClosed(pts, Math.min(ds, sigma / 2));
    const n = p.length, step = (() => { const a = p[0], b = p[1]; return Math.hypot(b[0] - a[0], b[1] - a[1]) || ds; })();
    // 3 passadas de média móvel ≈ gaussiana: sigma² = r(r+1) (em amostras)
    const sS = sigma / step;
    let r = Math.max(1, Math.round(Math.sqrt(sS * sS + 0.25) - 0.5));
    r = Math.min(r, Math.floor((n - 1) / 4));
    if (r < 1) return p;
    let xs = Float64Array.from(p, (q) => q[0]), ys = Float64Array.from(p, (q) => q[1]);
    const win = 2 * r + 1;
    for (let pass = 0; pass < 3; pass++) {
      const nx = new Float64Array(n), ny = new Float64Array(n);
      let sx = 0, sy = 0;
      for (let j = -r; j <= r; j++) { const q = ((j % n) + n) % n; sx += xs[q]; sy += ys[q]; }
      for (let i = 0; i < n; i++) {
        nx[i] = sx / win; ny[i] = sy / win;
        const add = (i + r + 1) % n, rem = ((i - r) % n + n) % n;
        sx += xs[add] - xs[rem]; sy += ys[add] - ys[rem];
      }
      xs = nx; ys = ny;
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = [xs[i], ys[i]];
    return out;
  }

  /** Rasteriza laços fechados (regra par/ímpar) numa máscara W×H, amostrando no centro dos pixels. */
  function rasterizeLoops(loops, W, H) {
    const rows = Array.from({ length: H }, () => []);
    for (const L of loops) {
      const n = L.length;
      for (let i = 0; i < n; i++) {
        const [x0, y0] = L[i], [x1, y1] = L[(i + 1) % n];
        if (y0 === y1) continue;
        const ya = Math.min(y0, y1), yb = Math.max(y0, y1);
        const r0 = Math.max(0, Math.ceil(ya - 0.5)), r1 = Math.min(H - 1, Math.ceil(yb - 0.5) - 1);
        for (let r = r0; r <= r1; r++) {
          const yc = r + 0.5;
          rows[r].push(x0 + ((yc - y0) / (y1 - y0)) * (x1 - x0));
        }
      }
    }
    const out = new Uint8Array(W * H);
    for (let r = 0; r < H; r++) {
      const xs = rows[r];
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(0, Math.ceil(xs[k] - 0.5)), b = Math.min(W - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
        for (let x = a; x <= b; x++) out[r * W + x] = 1;
      }
    }
    return out;
  }

  /**
   * Contorno liso da máscara em pixels (sub-pixel): marching squares sobre a máscara levemente
   * desfocada, depois suavização gaussiana ao longo do contorno (sigma em px).
   */
  function smoothContours(mask, w, h, sigma) {
    const soft = blur(Float32Array.from(mask), w, h, 1);
    const W = w + 2, H = h + 2, f = new Float32Array(W * H);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[(y + 1) * W + x + 1] = soft[y * w + x];
    return marchingSquares(f, W, H, 0.5)
      .map((l) => smoothClosed(l.map(([x, y]) => [x - 1, y - 1]), sigma)) // desfaz a moldura de 1 px
      .filter((l) => l.length >= 3 && Math.abs(signedArea(l)) > 0.5);
  }

  /**
   * Gera a malha 3D a partir da máscara.
   * opts: { mmPerPx, thickness (mm), height (mm), mode: 'wall'|'solid', side: 'inner'|'outer'|'center',
   *         smooth (px da máscara: suavização das linhas; 0 = linhas como os pixels),
   *         baseThick (mm, espessura total da base engrossada só para fora; 0 = sem), baseHeight (mm) }
   * Retorna { tris: Float32Array (9 floats por triângulo), count, polys, bounds }.
   */
  function buildMesh(mask, w, h, opts) {
    const { mmPerPx, thickness, height, mode = 'wall', side = 'inner' } = opts;
    const smooth = opts.smooth == null ? 2 : Math.max(0, +opts.smooth || 0);
    const tPx = thickness / mmPerPx; // espessura em pixels da máscara

    // fator de ampliação para que a parede tenha resolução suficiente
    let k = mode === 'wall' ? Math.ceil(6 / Math.max(tPx, 1e-6)) : 2;
    k = Math.max(2, Math.min(8, k));
    const maxCells = 9e6;
    while (k > 1 && (w * k) * (h * k) > maxCells) k--;
    const T = tPx * k; // espessura em pixels de trabalho

    // Níveis do campo de distância (px de trabalho, positivo dentro do contorno):
    //   dIn = face interna da parede; lvB = face externa da parede; lvC = face externa da base engrossada.
    // Parede = entre lvB e dIn (do chão ao topo). Base engrossada (só para fora) = entre lvC e lvB, do chão
    // até baseH. As duas partes dividem a mesma linha lvB, então formam um único sólido fechado.
    const dIn = mode === 'solid' ? Infinity : side === 'inner' ? T : side === 'outer' ? 0 : T / 2;
    const lvB = mode === 'solid' ? 0 : dIn - T;
    const baseTot = Math.max(0, +opts.baseThick || 0);              // espessura total da base (mm)
    const baseH = Math.min(Math.max(0, +opts.baseHeight || 0), height);
    const flange = mode === 'wall' && baseTot > thickness + 1e-6 && baseH > 1e-6 && baseH < height - 1e-6;
    const lvC = flange ? dIn - (baseTot / mmPerPx) * k : lvB;
    const pad = Math.ceil(Math.max(0, -lvB, -lvC) + 4);
    const W = w * k + 2 * pad, H = h * k + 2 * pad;

    // contorno da máscara já liso (sub-pixel + suavização ao longo da linha), rasterizado ampliado:
    // a parede é calculada sobre essa forma lisa, e não sobre os "degraus" dos pixels
    const base = smoothContours(mask, w, h, smooth);
    const baseWork = base.map((l) => l.map(([x, y]) => [x * k + pad, y * k + pad]));
    const big = rasterizeLoops(baseWork, W, H);
    const band = Math.max(mode === 'wall' ? T : 0, -lvC, 0) + 2;
    const s = refineDistance(signedDistance(big, W, H), baseWork, W, H, band);
    // garante que a moldura externa está "fora" em qualquer nível
    for (let x = 0; x < W; x++) { s[x] = -1e9; s[(H - 1) * W + x] = -1e9; }
    for (let y = 0; y < H; y++) { s[y * W] = -1e9; s[y * W + W - 1] = -1e9; }

    const toMM = (p) => [((p[0] - pad) / k) * mmPerPx, (h - (p[1] - pad) / k) * mmPerPx];
    // os degraus que sobram são de 1 pixel de trabalho: uma suavização leve (≤ 1/6 da parede) os remove.
    // Depois simplifica com tolerância fixa em mm (0,01 mm): linhas contínuas, sem pontos à toa.
    const sigmaWork = smooth > 0 ? Math.min(1, mode === 'wall' ? T / 6 : 1) : 0;
    const tolPx = Math.max(0.2, (0.01 / mmPerPx) * k);
    const minAreaMM = Math.pow(Math.max(0.5, 2 / k) * mmPerPx, 2);
    const iso = (level, tag) => marchingSquares(s, W, H, level)
      .map((l) => simplifyClosed(smoothClosed(l, sigmaWork), tolPx).map(toMM))
      .filter((l) => l.length >= 3 && Math.abs(signedArea(l)) > minAreaMM)
      .map((l) => Object.assign(l, { src: tag }));
    const A = mode === 'wall' ? iso(dIn, 'A') : [];
    const B = iso(lvB, 'B');
    const Cl = flange ? iso(lvC, 'C') : [];
    const polysW = nestLoops([...A, ...B]);
    const polysF = flange ? nestLoops([...B, ...Cl]) : [];

    const out = [];
    const pushTri = (a, b, c) => out.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    /** Tampas (z0 embaixo, z1 em cima) e paredes laterais; `sideZ(ring)` diz de onde até onde vai a lateral. */
    function emit(polys, z0, z1, sideZ) {
      for (const poly of polys) {
        const rings = [poly.outer, ...poly.holes];
        const flat = [];
        for (const ring of rings) {
          for (const [x, y] of ring) {
            flat.push(x, y);
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
          }
        }
        const idx = triangulate(poly.outer, poly.holes); // triângulos anti-horários
        for (let i = 0; i < idx.length; i += 3) {
          const a = idx[i], b = idx[i + 1], c = idx[i + 2];
          const P = (j, z) => [flat[2 * j], flat[2 * j + 1], z];
          pushTri(P(a, z1), P(b, z1), P(c, z1)); // tampa superior (normal +Z)
          pushTri(P(a, z0), P(c, z0), P(b, z0)); // tampa inferior (normal -Z)
        }
        for (const ring of rings) {
          const zz = sideZ(ring);
          if (!zz) continue;
          const [za, zb] = zz;
          for (let i = 0; i < ring.length; i++) {
            const p = ring[i], q = ring[(i + 1) % ring.length];
            const a0 = [p[0], p[1], za], b0 = [q[0], q[1], za], b1 = [q[0], q[1], zb], a1 = [p[0], p[1], zb];
            pushTri(a0, b0, b1);
            pushTri(a0, b1, a1);
          }
        }
      }
    }
    // parede: do chão ao topo (a face externa começa acima da base engrossada, se houver)
    emit(polysW, 0, height, (r) => (flange && r.src === 'B' ? [baseH, height] : [0, height]));
    // base engrossada: do chão até baseH; só a borda externa (C) tem lateral própria
    if (flange) emit(polysF, 0, baseH, (r) => (r.src === 'C' ? [0, baseH] : null));

    // silhueta (vista de cima) para a mesa de montagem
    const polys = flange ? nestLoops([...A, ...Cl]) : polysW;
    const tris = new Float32Array(out);
    return { tris, count: tris.length / 9, polys, bounds: { minX, minY, maxX, maxY } };
  }

  /** Serializa triângulos em STL binário. */
  function toBinarySTL(tris) {
    const count = tris.length / 9;
    const buf = new ArrayBuffer(84 + count * 50);
    const dv = new DataView(buf);
    const header = 'Edge-to-STL';
    for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
    dv.setUint32(80, count, true);
    let o = 84;
    for (let t = 0; t < count; t++) {
      const i = t * 9;
      const ux = tris[i + 3] - tris[i], uy = tris[i + 4] - tris[i + 1], uz = tris[i + 5] - tris[i + 2];
      const vx = tris[i + 6] - tris[i], vy = tris[i + 7] - tris[i + 1], vz = tris[i + 8] - tris[i + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
      o += 12;
      for (let k = 0; k < 9; k++) { dv.setFloat32(o, tris[i + k], true); o += 4; }
      dv.setUint16(o, 0, true); o += 2;
    }
    return buf;
  }

  // ------------------------------------------------- ZIP (sem compressão)

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /** Cria um .zip (método "store") a partir de [{name, data: Uint8Array}]. */
  function makeZip(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name), data = f.data, crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true);
      lh.setUint16(26, name.length, true);
      parts.push(new Uint8Array(lh.buffer), name, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true);
      ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
      central.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + data.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
    let o = 0;
    for (const a of all) { out.set(a, o); o += a.length; }
    return out;
  }

  /**
   * Fecha falhas de até ~2r px no traço (fechamento morfológico: dilata r, depois erode r).
   * Só acrescenta pixels; assim um contorno com pequenas aberturas volta a ter interior.
   */
  function closeGaps(mask, w, h, r) {
    if (!(r > 0)) return mask;
    const d1 = edt(mask, w, h);
    const outside = new Uint8Array(mask.length);
    for (let i = 0; i < mask.length; i++) outside[i] = d1[i] > r ? 1 : 0;
    const d2 = edt(outside, w, h);
    const out = Uint8Array.from(mask);
    for (let i = 0; i < mask.length; i++) if (d2[i] > r) out[i] = 1;
    return out;
  }

  /** Remove pontos a menos de `minDist` do anterior (o último ponto é mantido). */
  function decimate(pts, minDist) {
    if (pts.length < 3) return pts.slice();
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = out[out.length - 1], p = pts[i];
      if (Math.hypot(p[0] - a[0], p[1] - a[1]) >= minDist) out.push(p);
    }
    const last = pts[pts.length - 1], a = out[out.length - 1];
    if (out.length > 1 && Math.hypot(last[0] - a[0], last[1] - a[1]) < minDist * 0.5) out.pop();
    out.push(last);
    return out;
  }

  /**
   * Arredonda os vértices de uma linha aberta (Chaikin), mantendo o primeiro e o último ponto.
   * amount 0..1: 0 = sem arredondar; 1 = curva bem suave.
   */
  function smoothPath(pts, amount) {
    if (!(amount > 0) || pts.length < 3) return pts.slice();
    const r = 0.25 * Math.min(1, amount);
    let p = pts;
    for (let it = 0; it < 5; it++) {
      const n = p.length, q = [p[0]];
      for (let i = 0; i < n - 1; i++) {
        const a = p[i], b = p[i + 1];
        if (i > 0) q.push([a[0] + (b[0] - a[0]) * r, a[1] + (b[1] - a[1]) * r]);
        if (i < n - 2) q.push([b[0] + (a[0] - b[0]) * r, b[1] + (a[1] - b[1]) * r]);
      }
      q.push(p[n - 1]);
      p = q;
      if (p.length > 20000) break;
    }
    return p;
  }

  const api = {
    toGray, blur, otsu, threshold, components, removeSmall, keepLargest, fillHoles, fillPolygon,
    pixelColor, borderColor, backgroundMask, snapToBorder, borderDistance, closeAlongBorder, contourLoops, nearestOnLoops, closeAlongLoop, edt, closeGaps, decimate, smoothPath, smoothClosed, smoothContours, rasterizeLoops, signedDistance, marchingSquares,
    simplifyClosed, signedArea, nestLoops, triangulate, buildMesh, toBinarySTL, makeZip,
  };
  root.EdgeCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
