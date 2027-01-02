// In-browser End-of-Run Screenshot Extractor & Multi-Mode Seed Matcher for Rabbit & Steel.
// Supports Random Kingdom, Random Extra, True Random, Chaotic Random, and all 8 Chosen Starting Areas
// across 1P-4P screenshots at any resolution (fullscreen, windowed, or cropped).
(function (root) {
  'use strict';

  const CHEST_STRIDE = 36; // 65,536 chest layouts x 36 bytes (shared across all 12 route modes)
  const ICON_COLS = 20;
  const ICON_CELL = 64;
  const ITEM_SZ = 32;
  const AREA_SZ = 32;
  const MOVE_SZ = 32;
  const DIG_W = 16;
  const DIG_H = 20;

  // Day & Night items transform during combat, so either half may appear on the end-of-run screen.
  const DAY_NIGHT_PARTNER = {
    631: 632, 632: 631,
    633: 634, 634: 633,
    635: 636, 636: 635,
    637: 638, 638: 637,
  };
  const RAINBOW_CAPE_ID = 661;

  const GEM_COLOURS = ['opal', 'sapphire', 'ruby', 'garnet', 'emerald'];
  const GEM_SLOTS = ['P', 'S', 'Sp', 'D'];
  const GEM_CENTROIDS = [
    ['opal',     112,  68, 208],
    ['sapphire',  80, 115, 222],
    ['ruby',     232,  81, 128],
    ['garnet',   234, 173, 150],
    ['emerald',   75, 228, 172],
  ];

  const AREA_NAMES = {
    0:  'Kingdom Outskirts',
    1:  "Scholar's Nest",
    2:  "King's Arsenal",
    3:  'Red Darkhouse',
    4:  'Churchmouse Streets',
    5:  'Emerald Lakeside',
    6:  'The Pale Keep',
    7:  'Crack in the Geode',
    8:  'Subterra Sanctum',
    9:  'Darkhouse Depths',
    10: 'Atelier Aurum',
    11: 'Looping Hallway',
  };

  const CHOSEN_BY_AREA1 = {
    1:  'nest',
    2:  'arsenal',
    3:  'lighthouse',
    4:  'streets',
    5:  'lakeside',
    8:  'sanct',
    9:  'depths',
    10: 'aurum',
  };

  function readBits(buf, bitPos, bits) {
    let val = 0;
    for (let i = 0; i < bits; i++) {
      const bp = bitPos + i;
      if ((buf[bp >> 3] >>> (bp & 7)) & 1) val |= (1 << i);
    }
    return val >>> 0;
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to load image: ' + url));
      img.src = url;
    });
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  function normalizeZeroMeanUnit(arr) {
    const n = arr.length;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += arr[i];
    const mean = sum / n;
    const out = new Float32Array(n);
    let sq = 0;
    for (let i = 0; i < n; i++) {
      const v = arr[i] - mean;
      out[i] = v;
      sq += v * v;
    }
    const inv = sq > 1e-9 ? 1 / Math.sqrt(sq) : 0;
    for (let i = 0; i < n; i++) out[i] *= inv;
    return out;
  }

  function dot(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  function l1Dist(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }

  function createExtractor(opts = {}) {
    const baseUrl = opts.baseUrl || './';
    const lootUrl = opts.lootUrl || '../loot/';
    let readyPromise = null;
    let state = null;

    async function init(onProgress) {
      if (state) return state;
      if (readyPromise) return readyPromise;
      readyPromise = (async () => {
        const prog = (msg) => { if (onProgress) onProgress(msg); };
        prog('Loading sprite templates & 65,536-layout chest index…');

        const rnssp = root.RNS_RNSSP;
        if (!rnssp) throw new Error('rnssp-wasm.js must be loaded before extractor.init()');

        const [
          metaRes,
          movesImg,
          areasImg,
          digitsImg,
          gemsImg,
          iconsImg,
          chestsBufRes,
        ] = await Promise.all([
          fetch(baseUrl + 'templates-meta.json').then(r => r.json()),
          loadImage(baseUrl + 'sprites-moves.png'),
          loadImage(baseUrl + 'sprites-areas.png'),
          loadImage(baseUrl + 'sprites-digits.png'),
          loadImage(baseUrl + 'sprites-gems.png').catch(() => null),
          loadImage(lootUrl + 'icons.png'),
          fetch(baseUrl + 'seeds-chests.bin').then(r => r.arrayBuffer()),
        ]);

        const chestsBuf = new Uint8Array(chestsBufRes);
        if (chestsBuf.length !== 65536 * CHEST_STRIDE) {
          throw new Error('Unexpected seeds-chests.bin size: ' + chestsBuf.length);
        }

        // Build move templates: 14 classes x 4 moves (32x32 grayscale zero-mean unit vectors)
        const mCanvas = makeCanvas(movesImg.width, movesImg.height);
        const mCtx = mCanvas.getContext('2d', { willReadFrequently: true });
        mCtx.drawImage(movesImg, 0, 0);
        const moveTemplates = [];
        for (let ci = 0; ci < metaRes.classes.length; ci++) {
          const vecs = [];
          for (let mi = 0; mi < 4; mi++) {
            const imgData = mCtx.getImageData(mi * MOVE_SZ, ci * MOVE_SZ, MOVE_SZ, MOVE_SZ).data;
            const g = new Float32Array(MOVE_SZ * MOVE_SZ);
            for (let p = 0; p < g.length; p++) g[p] = imgData[p * 4];
            vecs.push(normalizeZeroMeanUnit(g));
          }
          moveTemplates.push({ cls: metaRes.classes[ci], vecs });
        }

        // Build area templates: all 12 Kingdom + Extra areas (32x32 RGB composited on dark header bg)
        const areaTemplates = [];
        const aCell = metaRes.areaSize;
        const aCanvas = makeCanvas(AREA_SZ, AREA_SZ);
        const aCtx = aCanvas.getContext('2d', { willReadFrequently: true });
        for (let ai = 0; ai < metaRes.areas.length; ai++) {
          aCtx.fillStyle = 'rgb(14, 12, 26)';
          aCtx.fillRect(0, 0, AREA_SZ, AREA_SZ);
          aCtx.drawImage(areasImg, ai * aCell, 0, aCell, aCell, 0, 0, AREA_SZ, AREA_SZ);
          const d = aCtx.getImageData(0, 0, AREA_SZ, AREA_SZ).data;
          const rgb = new Float32Array(AREA_SZ * AREA_SZ * 3);
          for (let p = 0, q = 0; p < d.length; p += 4) {
            rgb[q++] = d[p]; rgb[q++] = d[p + 1]; rgb[q++] = d[p + 2];
          }
          areaTemplates.push({ id: metaRes.areas[ai].id, name: metaRes.areas[ai].name, vec: normalizeZeroMeanUnit(rgb) });
        }

        // Build digit templates: tight-cropped 16x20 grayscale normalized vectors
        const [dCellW, dCellH] = metaRes.digitCell;
        const dSrcCanvas = makeCanvas(digitsImg.width, digitsImg.height);
        const dSrcCtx = dSrcCanvas.getContext('2d', { willReadFrequently: true });
        dSrcCtx.drawImage(digitsImg, 0, 0);
        const dNormCanvas = makeCanvas(DIG_W, DIG_H);
        const dNormCtx = dNormCanvas.getContext('2d', { willReadFrequently: true });
        const digitTemplates = [];
        for (let d = 0; d < 10; d++) {
          const raw = dSrcCtx.getImageData(d * dCellW, 0, dCellW, dCellH).data;
          let x0 = dCellW, y0 = dCellH, x1 = 0, y1 = 0;
          for (let y = 0; y < dCellH; y++) {
            for (let x = 0; x < dCellW; x++) {
              if (raw[(y * dCellW + x) * 4] > 16) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
              }
            }
          }
          dNormCtx.fillStyle = '#000';
          dNormCtx.fillRect(0, 0, DIG_W, DIG_H);
          dNormCtx.drawImage(dSrcCanvas, d * dCellW + x0, y0, x1 - x0 + 1, y1 - y0 + 1, 0, 0, DIG_W, DIG_H);
          const nd = dNormCtx.getImageData(0, 0, DIG_W, DIG_H).data;
          const g = new Float32Array(DIG_W * DIG_H);
          for (let p = 0; p < g.length; p++) g[p] = nd[p * 4];
          const dm = metaRes.digits[d];
          digitTemplates.push({
            digit: d,
            vec: normalizeZeroMeanUnit(g),
            aspect: dm.w / Math.max(1, dm.h),
          });
        }

        // Build gem badge templates: 5 colors x 20x20 foreground-masked RGB via exact area averaging
        const gemTemplates = [];
        if (gemsImg) {
          const gCell = metaRes.gemSize || 50;
          const gCols = metaRes.gems || GEM_COLOURS;
          const gSrcC = makeCanvas(gemsImg.width, gemsImg.height);
          const gSrcCtx = gSrcC.getContext('2d', { willReadFrequently: true });
          gSrcCtx.drawImage(gemsImg, 0, 0);
          const gAtlas = gSrcCtx.getImageData(0, 0, gemsImg.width, gemsImg.height).data;
          const gAtlasW = gemsImg.width;
          const GSZ = 20;
          for (let gi = 0; gi < gCols.length; gi++) {
            const ox = gi * gCell;
            const fgIdx = [];
            const fgRgb = [];
            for (let dy = 0; dy < GSZ; dy++) {
              const fy0 = (dy * gCell) / GSZ, fy1 = ((dy + 1) * gCell) / GSZ;
              const yS = Math.floor(fy0), yE = Math.min(gCell - 1, Math.ceil(fy1) - 1);
              for (let dx = 0; dx < GSZ; dx++) {
                const fx0 = (dx * gCell) / GSZ, fx1 = ((dx + 1) * gCell) / GSZ;
                const xS = Math.floor(fx0), xE = Math.min(gCell - 1, Math.ceil(fx1) - 1);
                let sR = 0, sG = 0, sB = 0, sA = 0, sW = 0;
                for (let sy = yS; sy <= yE; sy++) {
                  const wy = Math.min(fy1, sy + 1) - Math.max(fy0, sy);
                  if (wy <= 0) continue;
                  const rowOff = sy * gAtlasW;
                  for (let sx = xS; sx <= xE; sx++) {
                    const wx = Math.min(fx1, sx + 1) - Math.max(fx0, sx);
                    if (wx <= 0) continue;
                    const w = wx * wy;
                    const off = (rowOff + ox + sx) * 4;
                    sR += gAtlas[off] * w;
                    sG += gAtlas[off + 1] * w;
                    sB += gAtlas[off + 2] * w;
                    sA += gAtlas[off + 3] * w;
                    sW += w;
                  }
                }
                const inv = sW > 0 ? 1 / sW : 0;
                if (sA * inv > 128) {
                  fgIdx.push(dy * GSZ + dx);
                  fgRgb.push(sR * inv, sG * inv, sB * inv);
                }
              }
            }
            const rgbArr = new Float32Array(fgRgb);
            gemTemplates.push({
              col: gCols[gi],
              sz: GSZ,
              fgIdx: new Uint16Array(fgIdx),
              rgb: rgbArr,
              vec: normalizeZeroMeanUnit(rgbArr),
            });
          }
        }

        // Build item templates from ../loot/icons.png using exact area-averaged downsampling
        // (avoids Canvas2D bilinear aliasing on thin-outline items like necklaces and wands).
        const itemText = root.RNS_ITEM_TEXT;
        if (!itemText) throw new Error('RNS_ITEM_TEXT must be loaded before extractor.init()');
        const itemIds = Object.keys(itemText).map(Number).sort((a, b) => a - b);
        const iAtlasC = makeCanvas(iconsImg.width, iconsImg.height);
        const iAtlasCtx = iAtlasC.getContext('2d', { willReadFrequently: true });
        iAtlasCtx.drawImage(iconsImg, 0, 0);
        const iAtlas = iAtlasCtx.getImageData(0, 0, iconsImg.width, iconsImg.height).data;
        const iAtlasW = iconsImg.width;
        const itemTemplates = [];
        for (let i = 0; i < itemIds.length; i++) {
          const id = itemIds[i];
          const ox = (i % ICON_COLS) * ICON_CELL;
          const oy = Math.floor(i / ICON_COLS) * ICON_CELL;
          const rgb = new Uint8Array(ITEM_SZ * ITEM_SZ * 3);
          const rgbF = new Float32Array(ITEM_SZ * ITEM_SZ * 3);
          for (let dy = 0; dy < ITEM_SZ; dy++) {
            const fy0 = (dy * ICON_CELL) / ITEM_SZ, fy1 = ((dy + 1) * ICON_CELL) / ITEM_SZ;
            const yS = Math.floor(fy0), yE = Math.min(ICON_CELL - 1, Math.ceil(fy1) - 1);
            for (let dx = 0; dx < ITEM_SZ; dx++) {
              const fx0 = (dx * ICON_CELL) / ITEM_SZ, fx1 = ((dx + 1) * ICON_CELL) / ITEM_SZ;
              const xS = Math.floor(fx0), xE = Math.min(ICON_CELL - 1, Math.ceil(fx1) - 1);
              let sR = 0, sG = 0, sB = 0, sW = 0;
              for (let sy = yS; sy <= yE; sy++) {
                const wy = Math.min(fy1, sy + 1) - Math.max(fy0, sy);
                if (wy <= 0) continue;
                const rowOff = (oy + sy) * iAtlasW;
                for (let sx = xS; sx <= xE; sx++) {
                  const wx = Math.min(fx1, sx + 1) - Math.max(fx0, sx);
                  if (wx <= 0) continue;
                  const wt = wx * wy;
                  const off = (rowOff + ox + sx) * 4;
                  const af = iAtlas[off + 3] / 255;
                  sR += (iAtlas[off] * af + 7 * (1 - af)) * wt;
                  sG += (iAtlas[off + 1] * af + 8 * (1 - af)) * wt;
                  sB += (iAtlas[off + 2] * af + 11 * (1 - af)) * wt;
                  sW += wt;
                }
              }
              const inv = sW > 0 ? 1 / sW : 0;
              const q = (dy * ITEM_SZ + dx) * 3;
              const r = sR * inv, g = sG * inv, b = sB * inv;
              rgb[q] = Math.round(r); rgbF[q] = r;
              rgb[q + 1] = Math.round(g); rgbF[q + 1] = g;
              rgb[q + 2] = Math.round(b); rgbF[q + 2] = b;
            }
          }
          itemTemplates.push({ id, rgb, vec: normalizeZeroMeanUnit(rgbF) });
        }

        state = {
          meta: metaRes,
          rnssp,
          chestsBuf,
          moveTemplates,
          areaTemplates,
          digitTemplates,
          gemTemplates,
          itemTemplates,
        };
        prog('Ready.');
        return state;
      })();
      return readyPromise;
    }

    function detectPanel(imgData, w, h) {
      const d = imgData.data;
      const isWhite = (x, y) => {
        const i = (y * w + x) * 4;
        return d[i] > 210 && d[i + 1] > 210 && d[i + 2] > 210;
      };

      const hLines = [];
      for (let y = 0; y < h; y++) {
        let count = 0;
        for (let x = 0; x < w; x += 2) if (isWhite(x, y)) count++;
        if (count > w * 0.25) hLines.push(y);
      }
      const vLines = [];
      for (let x = 0; x < w; x++) {
        let count = 0;
        for (let y = 0; y < h; y += 2) if (isWhite(x, y)) count++;
        if (count > h * 0.22) vLines.push(x);
      }

      const cluster = (arr, gap) => {
        const out = [];
        for (const v of arr) {
          if (!out.length || v > out[out.length - 1][1] + gap) out.push([v, v]);
          else out[out.length - 1][1] = v;
        }
        return out.map(c => (c[0] + c[1]) / 2);
      };
      const hc = cluster(hLines, 4);
      const vc = cluster(vLines, 4);

      // 1. Primary: all 4 white Victory panel borders (including tightly cropped shots right on the edge)
      let best = null;
      for (let i = 0; i < hc.length; i++) {
        for (let j = i + 1; j < hc.length; j++) {
          const ph = hc[j] - hc[i];
          if (ph < h * 0.35 || ph > h) continue;
          for (let a = 0; a < vc.length; a++) {
            for (let b = a + 1; b < vc.length; b++) {
              const pw = vc[b] - vc[a];
              if (pw < w * 0.50) continue;
              const aspect = pw / ph;
              const err = Math.abs(aspect - (1780 / 780));
              if (err < 0.14 && (!best || err < best.err)) {
                best = { x0: vc[a], y0: hc[i], x1: vc[b], y1: hc[j], err };
              }
            }
          }
        }
      }

      if (best) {
        const sx = (best.x1 - best.x0) / 1780;
        const sy = (best.y1 - best.y0) / 780;
        return {
          x0: best.x0, y0: best.y0, x1: best.x1, y1: best.y1,
          sx, sy,
          originX: best.x0 - 70 * sx,
          originY: best.y0 - 100 * sy,
          detectedByBorder: true,
        };
      }

      // 2. Fallback for asymmetric crops that cut off 1 outer border: match top border + header divider (dy = 140)
      //    paired with left/right vertical border(s) or full width.
      if (hc.length >= 2 && vc.length >= 1) {
        let bestHalf = null;
        for (let i = 0; i < hc.length; i++) {
          for (let j = i + 1; j < hc.length; j++) {
            const dy = hc[j] - hc[i];
            const sy = dy / 140;
            const estPh = 780 * sy;
            if (estPh < h * 0.45 || estPh > h * 1.45) continue;
            // Prefer matching a pair of vertical borders whose width matches 1780 * sy
            if (vc.length >= 2) {
              for (let a = 0; a < vc.length; a++) {
                for (let b = a + 1; b < vc.length; b++) {
                  const pw = vc[b] - vc[a];
                  const sx = pw / 1780;
                  const err = Math.abs(sx - sy) / Math.max(sx, sy);
                  if (err < 0.08 && (!bestHalf || err < bestHalf.err)) {
                    bestHalf = { x0: vc[a], y0: hc[i], x1: vc[b], y1: hc[i] + 780 * sy, sx, sy, err };
                  }
                }
              }
            }
            // Or single left/right border with square aspect sx = sy
            if (!bestHalf) {
              const sx = sy;
              const leftV = vc[0] < w * 0.25 ? vc[0] : null;
              const rightV = vc[vc.length - 1] > w * 0.75 ? vc[vc.length - 1] : null;
              if (leftV != null || rightV != null) {
                const x0 = leftV != null ? leftV : rightV - 1780 * sx;
                const x1 = x0 + 1780 * sx;
                bestHalf = { x0, y0: hc[i], x1, y1: hc[i] + 780 * sy, sx, sy, err: 0.09 };
              }
            }
          }
        }
        if (bestHalf) {
          return {
            x0: bestHalf.x0, y0: bestHalf.y0, x1: bestHalf.x1, y1: bestHalf.y1,
            sx: bestHalf.sx, sy: bestHalf.sy,
            originX: bestHalf.x0 - 70 * bestHalf.sx,
            originY: bestHalf.y0 - 100 * bestHalf.sy,
            detectedByBorder: true,
          };
        }
      }

      const sx = w / 1920, sy = h / 1080;
      return {
        x0: 70 * sx, y0: 100 * sy, x1: 1850 * sx, y1: 880 * sy,
        sx, sy, originX: 0, originY: 0, detectedByBorder: false,
      };
    }

    function scoreCardAtCx(src, mCtx, panel, baseCx) {
      const moveDxs = [-141, -47, 47, 141];
      let bestScore = -1;
      let bestCx = baseCx;
      let bestMinStd = 0;
      for (const dx of [-4, 0, 4]) {
        const cx = baseCx + dx;
        const moveVecs = [];
        let minStd = 1e9;
        for (let mi = 0; mi < 4; mi++) {
          const boxX = panel.originX + (cx + moveDxs[mi] - 42) * panel.sx;
          const boxY = panel.originY + (370 - 42) * panel.sy;
          const bw = 84 * panel.sx, bh = 84 * panel.sy;
          mCtx.drawImage(src, boxX + bw * 0.10, boxY + bh * 0.10, bw * 0.75, bh * 0.75, 0, 0, MOVE_SZ, MOVE_SZ);
          const d = mCtx.getImageData(0, 0, MOVE_SZ, MOVE_SZ).data;
          const g = new Float32Array(MOVE_SZ * MOVE_SZ);
          let sum = 0;
          for (let p = 0; p < g.length; p++) {
            const v = 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
            g[p] = v;
            sum += v;
          }
          const mean = sum / g.length;
          let sq = 0;
          for (let p = 0; p < g.length; p++) { const dv = g[p] - mean; sq += dv * dv; }
          const std = Math.sqrt(sq / g.length);
          if (std < minStd) minStd = std;
          moveVecs.push(normalizeZeroMeanUnit(g));
        }
        let topClsScore = -1;
        for (let ci = 0; ci < state.moveTemplates.length; ci++) {
          const mt = state.moveTemplates[ci];
          let tot = 0;
          for (let mi = 0; mi < 4; mi++) tot += dot(moveVecs[mi], mt.vecs[mi]);
          const sc = tot / 4;
          if (sc > topClsScore) topClsScore = sc;
        }
        if (topClsScore > bestScore) {
          bestScore = topClsScore;
          bestCx = cx;
          bestMinStd = minStd;
        }
      }
      return { cx: bestCx, score: bestScore, minStd: bestMinStd };
    }

    function detectPlayerCards(src, imgData, w, h, panel) {
      // Primary: palette-invariant move-template detection across canonical 1P/2P/3P/4P card grids
      // (works for every character color palette, including light/white/pastel card interiors)
      const mWork = makeCanvas(MOVE_SZ, MOVE_SZ);
      const mCtx = mWork.getContext('2d', { willReadFrequently: true });
      const evenSlots = [312, 744, 1176, 1608].map(cx => scoreCardAtCx(src, mCtx, panel, cx));
      const oddSlots = [528, 960, 1392].map(cx => scoreCardAtCx(src, mCtx, panel, cx));
      const evenHits = evenSlots.filter(s => s.score >= 0.25 && s.minStd >= 12);
      const oddHits = oddSlots.filter(s => s.score >= 0.25 && s.minStd >= 12);
      const evenSum = evenHits.reduce((a, b) => a + b.score, 0);
      const oddSum = oddHits.reduce((a, b) => a + b.score, 0);
      if (evenHits.length || oddHits.length) {
        const chosen = evenSum >= oddSum ? evenHits : oddHits;
        return chosen.map(s => s.cx);
      }

      // Fallback: relaxed dark-column scan (handles custom/cropped layouts)
      const d = imgData.data;
      const yA = Math.max(0, Math.round(panel.originY + 660 * panel.sy));
      const yB = Math.min(h - 1, Math.round(panel.originY + 760 * panel.sy));
      const xStart = Math.max(0, Math.round(panel.originX + 85 * panel.sx));
      const xEnd = Math.min(w - 1, Math.round(panel.originX + 1835 * panel.sx));
      const spanY = Math.max(1, yB - yA);

      const darkCol = new Uint8Array(w);
      for (let x = xStart; x < xEnd; x++) {
        let dark = 0;
        for (let y = yA; y < yB; y += 2) {
          const i = (y * w + x) * 4;
          if (d[i] < 48 && d[i + 1] < 48 && d[i + 2] < 54) dark++;
        }
        if (dark / (spanY / 2) > 0.72) darkCol[x] = 1;
      }

      const cards = [];
      let inRun = false, s = 0;
      for (let x = xStart; x <= xEnd; x++) {
        if (darkCol[x] && !inRun) { inRun = true; s = x; }
        else if (!darkCol[x] && inRun) {
          inRun = false;
          const runW1080 = (x - s) / panel.sx;
          if (runW1080 >= 300 && runW1080 <= 460) {
            cards.push(((s + x) / 2 - panel.originX) / panel.sx);
          }
        }
      }

      return (cards.length >= 1 && cards.length <= 4) ? cards : [312, 744, 1176, 1608];
    }

    function readDigitsFromCanvas(srcCanvas, x0, y0, x1, y1, panel) {
      const rx0 = Math.max(0, Math.floor(panel.originX + x0 * panel.sx));
      const ry0 = Math.max(0, Math.floor(panel.originY + y0 * panel.sy));
      const rx1 = Math.min(srcCanvas.width, Math.ceil(panel.originX + x1 * panel.sx));
      const ry1 = Math.min(srcCanvas.height, Math.ceil(panel.originY + y1 * panel.sy));
      const cw = rx1 - rx0, ch = ry1 - ry0;
      if (cw < 4 || ch < 4) return null;

      const c = makeCanvas(cw, ch);
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(srcCanvas, rx0, ry0, cw, ch, 0, 0, cw, ch);
      const d = ctx.getImageData(0, 0, cw, ch).data;

      const gray = new Uint8Array(cw * ch);
      const colHas = new Uint16Array(cw);
      for (let y = 0; y < ch; y++) {
        for (let x = 0; x < cw; x++) {
          const i = (y * cw + x) * 4;
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const mn = Math.min(r, g, b), mx = Math.max(r, g, b);
          if (mn > 120 && (mx - mn) < 55) {
            gray[y * cw + x] = mn;
            if (mn > 155) colHas[x]++;
          }
        }
      }

      const runs = [];
      let inR = false, s = 0;
      for (let x = 0; x < cw; x++) {
        if (colHas[x] > 0 && !inR) { inR = true; s = x; }
        else if (colHas[x] === 0 && inR) { inR = false; runs.push([s, x]); }
      }
      if (inR) runs.push([s, cw]);
      if (!runs.length) return null;

      const gapThresh = Math.max(2, Math.round(4.5 * panel.sx));
      const words = [[runs[0]]];
      for (let i = 1; i < runs.length; i++) {
        if (runs[i][0] - words[words.length - 1][words[words.length - 1].length - 1][1] > gapThresh) {
          words.push([runs[i]]);
        } else {
          words[words.length - 1].push(runs[i]);
        }
      }
      const numRuns = words[words.length - 1];

      const splitRuns = [];
      for (const [a, b] of numRuns) {
        let ryMin = ch, ryMax = 0;
        for (let y = 0; y < ch; y++) {
          for (let x = a; x < b; x++) {
            if (gray[y * cw + x] > 125) {
              if (y < ryMin) ryMin = y;
              if (y > ryMax) ryMax = y;
            }
          }
        }
        const gh = ryMax - ryMin + 1;
        const gw = b - a;
        if (gh > 5 && gw / gh > 1.05) {
          const midA = Math.floor(a + gw * 0.30);
          const midB = Math.ceil(a + gw * 0.70);
          let bestX = Math.floor((a + b) / 2), bestSum = 1e9;
          for (let x = midA; x <= midB; x++) {
            let cs = 0;
            for (let y = ryMin; y <= ryMax; y++) cs += gray[y * cw + x];
            if (cs < bestSum) { bestSum = cs; bestX = x; }
          }
          if (bestX > a + 1 && bestX < b - 1) {
            splitRuns.push([a, bestX], [bestX, b]);
            continue;
          }
        }
        splitRuns.push([a, b]);
      }

      const normC = makeCanvas(DIG_W, DIG_H);
      const normCtx = normC.getContext('2d', { willReadFrequently: true });
      const subC = makeCanvas(cw, ch);
      const subCtx = subC.getContext('2d', { willReadFrequently: true });
      const subImg = subCtx.createImageData(cw, ch);
      for (let p = 0; p < cw * ch; p++) {
        const v = gray[p];
        subImg.data[p * 4] = v;
        subImg.data[p * 4 + 1] = v;
        subImg.data[p * 4 + 2] = v;
        subImg.data[p * 4 + 3] = 255;
      }
      subCtx.putImageData(subImg, 0, 0);

      let digitsStr = '';
      for (const [a, b] of splitRuns) {
        let ryMin = ch, ryMax = 0;
        for (let y = 0; y < ch; y++) {
          for (let x = a; x < b; x++) {
            if (gray[y * cw + x] > 125) {
              if (y < ryMin) ryMin = y;
              if (y > ryMax) ryMax = y;
            }
          }
        }
        const gw = b - a, gh = ryMax - ryMin + 1;
        if (gw < 2 || gh < 5) continue;
        normCtx.fillStyle = '#000';
        normCtx.fillRect(0, 0, DIG_W, DIG_H);
        normCtx.drawImage(subC, a, ryMin, gw, gh, 0, 0, DIG_W, DIG_H);
        const nd = normCtx.getImageData(0, 0, DIG_W, DIG_H).data;
        const g = new Float32Array(DIG_W * DIG_H);
        for (let p = 0; p < g.length; p++) g[p] = nd[p * 4];
        const cv = normalizeZeroMeanUnit(g);
        const asp = gw / Math.max(1, gh);

        let bestScore = -1e9, bestDig = 0;
        for (const dt of state.digitTemplates) {
          const sc = dot(cv, dt.vec) - 0.35 * Math.abs(asp - dt.aspect);
          if (sc > bestScore) { bestScore = sc; bestDig = dt.digit; }
        }
        digitsStr += String(bestDig);
      }
      if (!digitsStr) return null;
      const num = parseInt(digitsStr, 10);
      return Number.isFinite(num) ? num : null;
    }

    function extractFromImage(img) {
      if (!state) throw new Error('Call extractor.init() before extractFromImage()');
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const src = makeCanvas(w, h);
      const sCtx = src.getContext('2d', { willReadFrequently: true });
      sCtx.drawImage(img, 0, 0);
      const fullData = sCtx.getImageData(0, 0, w, h);

      const panel = detectPanel(fullData, w, h);
      const cardCxs = detectPlayerCards(src, fullData, w, h, panel);

      // 1. Extract 5 area icons at top right (all 12 Kingdom + Extra areas, with tiny dx tolerance)
      const aWork = makeCanvas(AREA_SZ, AREA_SZ);
      const aCtx = aWork.getContext('2d', { willReadFrequently: true });
      const areas = [];
      for (const acx of [810, 1010, 1210, 1410, 1610]) {
        const bestById = new Map();
        for (const dx of [-6, 0, 6]) {
          const x0 = panel.originX + (acx + dx - 60) * panel.sx;
          const y0 = panel.originY + (170 - 60) * panel.sy;
          aCtx.clearRect(0, 0, AREA_SZ, AREA_SZ);
          aCtx.drawImage(src, x0, y0, 120 * panel.sx, 120 * panel.sy, 0, 0, AREA_SZ, AREA_SZ);
          const d = aCtx.getImageData(0, 0, AREA_SZ, AREA_SZ).data;
          const rgb = new Float32Array(AREA_SZ * AREA_SZ * 3);
          for (let p = 0, q = 0; p < d.length; p += 4) {
            rgb[q++] = d[p]; rgb[q++] = d[p + 1]; rgb[q++] = d[p + 2];
          }
          const cv = normalizeZeroMeanUnit(rgb);
          for (const t of state.areaTemplates) {
            const sc = dot(cv, t.vec);
            const prev = bestById.get(t.id);
            if (!prev || sc > prev.score) bestById.set(t.id, { id: t.id, name: t.name, score: sc });
          }
        }
        const scored = [...bestById.values()].sort((a, b) => b.score - a.score);
        areas.push({
          id: scored[0].id,
          name: scored[0].name,
          score: +scored[0].score.toFixed(3),
          secondId: scored[1].id,
          secondScore: +scored[1].score.toFixed(3),
        });
      }

      // 2. Extract each player card: class, 4 gems, 6 loot items, level, max DPS, name crop
      const mWork = makeCanvas(MOVE_SZ, MOVE_SZ);
      const mCtx = mWork.getContext('2d', { willReadFrequently: true });
      const iWork = makeCanvas(ITEM_SZ, ITEM_SZ);
      const iCtx = iWork.getContext('2d', { willReadFrequently: true });
      const gWork = makeCanvas(28, 28);
      const gCtx = gWork.getContext('2d', { willReadFrequently: true });

      const players = [];
      for (let pi = 0; pi < cardCxs.length; pi++) {
        const cx = cardCxs[pi];

        const moveDxs = [-141, -47, 47, 141];
        const moveVecs = [];
        for (let mi = 0; mi < 4; mi++) {
          const boxX = panel.originX + (cx + moveDxs[mi] - 42) * panel.sx;
          const boxY = panel.originY + (370 - 42) * panel.sy;
          const bw = 84 * panel.sx, bh = 84 * panel.sy;
          mCtx.drawImage(src, boxX + bw * 0.10, boxY + bh * 0.10, bw * 0.75, bh * 0.75, 0, 0, MOVE_SZ, MOVE_SZ);
          const d = mCtx.getImageData(0, 0, MOVE_SZ, MOVE_SZ).data;
          const g = new Float32Array(MOVE_SZ * MOVE_SZ);
          for (let p = 0; p < g.length; p++) g[p] = 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
          moveVecs.push(normalizeZeroMeanUnit(g));
        }
        const clsScores = state.moveTemplates.map(mt => {
          let tot = 0;
          for (let mi = 0; mi < 4; mi++) tot += dot(moveVecs[mi], mt.vecs[mi]);
          return { cls: mt.cls, score: tot / 4 };
        }).sort((a, b) => b.score - a.score);

        const gems = {};
        if (state.gemTemplates && state.gemTemplates.length) {
          const GSZ = state.gemTemplates[0].sz;
          const gemDxs = [-120, -25, 70, 165];
          const gemY = 392.5;
          const bsz = 36.5;
          const srcRgba = fullData.data;
          const cropRgb = new Float32Array(GSZ * GSZ * 3);

          const sampleAreaGem = (scx, scy, sw, sh) => {
            const xBase = scx - sw / 2;
            const yBase = scy - sh / 2;
            for (let dy = 0; dy < GSZ; dy++) {
              const fy0 = yBase + (dy * sh) / GSZ;
              const fy1 = yBase + ((dy + 1) * sh) / GSZ;
              const yS = Math.max(0, Math.floor(fy0));
              const yE = Math.min(h - 1, Math.ceil(fy1) - 1);
              for (let dx = 0; dx < GSZ; dx++) {
                const fx0 = xBase + (dx * sw) / GSZ;
                const fx1 = xBase + ((dx + 1) * sw) / GSZ;
                const xS = Math.max(0, Math.floor(fx0));
                const xE = Math.min(w - 1, Math.ceil(fx1) - 1);
                let sR = 0, sG = 0, sB = 0, sW = 0;
                for (let sy = yS; sy <= yE; sy++) {
                  const wy = Math.min(fy1, sy + 1) - Math.max(fy0, sy);
                  if (wy <= 0) continue;
                  const rowOff = sy * w;
                  for (let sx = xS; sx <= xE; sx++) {
                    const wx = Math.min(fx1, sx + 1) - Math.max(fx0, sx);
                    if (wx <= 0) continue;
                    const wt = wx * wy;
                    const off = (rowOff + sx) * 4;
                    sR += srcRgba[off] * wt;
                    sG += srcRgba[off + 1] * wt;
                    sB += srcRgba[off + 2] * wt;
                    sW += wt;
                  }
                }
                const inv = sW > 0 ? 1 / sW : 0;
                const q = (dy * GSZ + dx) * 3;
                cropRgb[q] = sR * inv;
                cropRgb[q + 1] = sG * inv;
                cropRgb[q + 2] = sB * inv;
              }
            }
          };

          const evalGemAt = (gx, gy, sw, sh) => {
            sampleAreaGem(gx, gy, sw, sh);
            let bestSc = -1e9, bestCol = 'none', bestNcc = -1, bestL1 = 999;
            for (let ti = 0; ti < state.gemTemplates.length; ti++) {
              const gt = state.gemTemplates[ti];
              const fg = gt.fgIdx;
              const nFg = fg.length;
              const nCh = nFg * 3;
              let sum = 0;
              for (let k = 0; k < nFg; k++) {
                const q = fg[k] * 3;
                sum += cropRgb[q] + cropRgb[q + 1] + cropRgb[q + 2];
              }
              const mean = sum / nCh;
              let dv = 0, nc = 0, l1Sum = 0;
              const tr = gt.rgb, tv = gt.vec;
              for (let k = 0, cIdx = 0; k < nFg; k++) {
                const q = fg[k] * 3;
                const r = cropRgb[q], g = cropRgb[q + 1], b = cropRgb[q + 2];
                const ar = r - mean, ag = g - mean, ab = b - mean;
                dv += ar * tv[cIdx] + ag * tv[cIdx + 1] + ab * tv[cIdx + 2];
                nc += ar * ar + ag * ag + ab * ab;
                l1Sum += Math.abs(r - tr[cIdx]) + Math.abs(g - tr[cIdx + 1]) + Math.abs(b - tr[cIdx + 2]);
                cIdx += 3;
              }
              const ncc = nc > 1e-9 ? dv / Math.sqrt(nc) : -1;
              const l1 = l1Sum / nCh;
              const sc = ncc - l1 / 85;
              if (sc > bestSc) {
                bestSc = sc; bestCol = gt.col; bestNcc = ncc; bestL1 = l1;
              }
            }
            return { sc: bestSc, col: bestCol, ncc: bestNcc, l1: bestL1 };
          };

          for (let mi = 0; mi < 4; mi++) {
            let best = { sc: -1e9, col: 'none', ncc: -1, l1: 999 };
            let bestOdx = 0, bestOdy = 0;
            const sw = bsz * panel.sx, sh = bsz * panel.sy;
            // Pass 1: coarse 2px grid covering ±6px horizontally (absorbs ±4px card-center snap) and ±4px vertically
            for (const ody of [-4, -2, 0, 2, 4]) {
              for (const odx of [-6, -4, -2, 0, 2, 4, 6]) {
                const gx = panel.originX + (cx + gemDxs[mi] + odx) * panel.sx;
                const gy = panel.originY + (gemY + ody) * panel.sy;
                const r = evalGemAt(gx, gy, sw, sh);
                if (r.sc > best.sc) { best = r; bestOdx = odx; bestOdy = ody; }
              }
            }
            // Pass 2: fine ±1px refinement around the coarse winner so narrow badges (Emerald/Opal) lock to the exact pixel
            for (let dy = -1; dy <= 1; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const gx = panel.originX + (cx + gemDxs[mi] + bestOdx + dx) * panel.sx;
                const gy = panel.originY + (gemY + bestOdy + dy) * panel.sy;
                const r = evalGemAt(gx, gy, sw, sh);
                if (r.sc > best.sc) best = r;
              }
            }
            gems[GEM_SLOTS[mi]] = (best.sc > -0.20 && best.l1 < 62 && best.ncc > 0.40) ? best.col : 'none';
          }
        } else {
          for (let mi = 0; mi < 4; mi++) {
            const gx0 = panel.originX + (cx + moveDxs[mi] + 12) * panel.sx;
            const gy0 = panel.originY + (370 + 12) * panel.sy;
            gCtx.drawImage(src, gx0, gy0, 26 * panel.sx, 26 * panel.sy, 0, 0, 28, 28);
            const d = gCtx.getImageData(0, 0, 28, 28).data;
            let whiteCnt = 0, satCnt = 0, sr = 0, sg = 0, sb = 0;
            for (let p = 0; p < d.length; p += 4) {
              const r = d[p], g = d[p + 1], b = d[p + 2];
              const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
              if (r > 180 && g > 180 && b > 180) whiteCnt++;
              if (mx - mn > 55 && mx > 95) {
                satCnt++; sr += r; sg += g; sb += b;
              }
            }
            if (whiteCnt >= 14 && satCnt >= 80) {
              const ar = sr / satCnt, ag = sg / satCnt, ab = sb / satCnt;
              let bestCol = 'opal', bestDist = 1e9;
              for (const [col, cr, cg, cb] of GEM_CENTROIDS) {
                const dist = Math.hypot(ar - cr, ag - cg, ab - cb);
                if (dist < bestDist) { bestDist = dist; bestCol = col; }
              }
              gems[GEM_SLOTS[mi]] = bestCol;
            } else {
              gems[GEM_SLOTS[mi]] = 'none';
            }
          }
        }

        const bgPx = Math.max(0, Math.min(w - 1, Math.round(panel.originX + cx * panel.sx)));
        const bgPy = Math.max(0, Math.min(h - 1, Math.round(panel.originY + 700 * panel.sy)));
        const bgOff = (bgPy * w + bgPx) * 4;
        const bgR = fullData.data[bgOff], bgG = fullData.data[bgOff + 1], bgB = fullData.data[bgOff + 2];

        const items = [];
        const rowYs = [505, 585];
        const colDxs = [-100, 0, 100];
        const itemSrcData = fullData.data;
        const sampleItemArea = (ix0, iy0, isw, ish, rgb, rgbF) => {
          let fgPx = 0;
          for (let dy = 0; dy < ITEM_SZ; dy++) {
            const fy0 = iy0 + (dy * ish) / ITEM_SZ;
            const fy1 = iy0 + ((dy + 1) * ish) / ITEM_SZ;
            const yS = Math.max(0, Math.floor(fy0));
            const yE = Math.min(h - 1, Math.ceil(fy1) - 1);
            for (let dx = 0; dx < ITEM_SZ; dx++) {
              const fx0 = ix0 + (dx * isw) / ITEM_SZ;
              const fx1 = ix0 + ((dx + 1) * isw) / ITEM_SZ;
              const xS = Math.max(0, Math.floor(fx0));
              const xE = Math.min(w - 1, Math.ceil(fx1) - 1);
              let sR = 0, sG = 0, sB = 0, sW = 0;
              for (let sy = yS; sy <= yE; sy++) {
                const wy = Math.min(fy1, sy + 1) - Math.max(fy0, sy);
                if (wy <= 0) continue;
                const rowOff = sy * w;
                for (let sx = xS; sx <= xE; sx++) {
                  const wx = Math.min(fx1, sx + 1) - Math.max(fx0, sx);
                  if (wx <= 0) continue;
                  const wt = wx * wy;
                  const off = (rowOff + sx) * 4;
                  sR += itemSrcData[off] * wt;
                  sG += itemSrcData[off + 1] * wt;
                  sB += itemSrcData[off + 2] * wt;
                  sW += wt;
                }
              }
              const inv = sW > 0 ? 1 / sW : 0;
              const r = sR * inv, g = sG * inv, b = sB * inv;
              const q = (dy * ITEM_SZ + dx) * 3;
              rgb[q] = Math.round(r); rgbF[q] = r;
              rgb[q + 1] = Math.round(g); rgbF[q + 1] = g;
              rgb[q + 2] = Math.round(b); rgbF[q + 2] = b;
              if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 48) fgPx++;
            }
          }
          return fgPx;
        };

        const rgb = new Uint8Array(ITEM_SZ * ITEM_SZ * 3);
        const rgbF = new Float32Array(ITEM_SZ * ITEM_SZ * 3);
        for (let ri = 0; ri < 2; ri++) {
          for (let ci = 0; ci < 3; ci++) {
            const baseIx0 = panel.originX + (cx + colDxs[ci] - 40) * panel.sx;
            const baseIy0 = panel.originY + (rowYs[ri] - 40) * panel.sy;
            const isw = 80 * panel.sx, ish = 80 * panel.sy;
            const fgPx = sampleItemArea(baseIx0, baseIy0, isw, ish, rgb, rgbF);
            if (fgPx < 18) {
              items.push({ id: null, empty: true, score: 0, top3: [] });
              continue;
            }
            const cvec = normalizeZeroMeanUnit(rgbF);
            // Pass 1: rank all 280 templates at center to shortlist top 10 candidates
            const prelim = [];
            for (let ti = 0; ti < state.itemTemplates.length; ti++) {
              const tmpl = state.itemTemplates[ti];
              const ncc = dot(cvec, tmpl.vec);
              const l1 = l1Dist(rgb, tmpl.rgb);
              prelim.push({ ti, id: tmpl.id, score: ncc - l1 / 85, l1, ncc });
            }
            prelim.sort((a, b) => b.score - a.score);
            const cands = prelim.slice(0, 10);

            // Pass 2: fine ±2px alignment sweep on shortlisted candidates (handles 1-2px panel/card rounding)
            for (const ody of [-2, 0, 2]) {
              for (const odx of [-2, 0, 2]) {
                if (odx === 0 && ody === 0) continue;
                sampleItemArea(baseIx0 + odx * panel.sx, baseIy0 + ody * panel.sy, isw, ish, rgb, rgbF);
                const sv = normalizeZeroMeanUnit(rgbF);
                for (let k = 0; k < cands.length; k++) {
                  const tmpl = state.itemTemplates[cands[k].ti];
                  const ncc = dot(sv, tmpl.vec);
                  const l1 = l1Dist(rgb, tmpl.rgb);
                  const sc = ncc - l1 / 85;
                  if (sc > cands[k].score) {
                    cands[k].score = sc;
                    cands[k].l1 = l1;
                    cands[k].ncc = ncc;
                  }
                }
              }
            }
            cands.sort((a, b) => b.score - a.score);
            const top = cands.slice(0, 3);
            items.push({
              id: top[0].id,
              empty: false,
              score: +top[0].score.toFixed(3),
              l1: +top[0].l1.toFixed(1),
              ncc: +top[0].ncc.toFixed(3),
              top3: top.map(x => ({ id: x.id, score: +x.score.toFixed(3), l1: +x.l1.toFixed(1) })),
            });
          }
        }

        const level = readDigitsFromCanvas(src, cx + 80, 293, cx + 182, 319, panel);
        const maxDps = readDigitsFromCanvas(src, cx - 155, 794, cx + 155, 830, panel);

        const nw = Math.max(40, Math.round(230 * panel.sx));
        const nh = Math.max(18, Math.round(34 * panel.sy));
        const nCan = makeCanvas(nw, nh);
        const nCtx = nCan.getContext('2d');
        nCtx.drawImage(
          src,
          panel.originX + (cx - 175) * panel.sx,
          panel.originY + 291 * panel.sy,
          230 * panel.sx,
          34 * panel.sy,
          0, 0, nw, nh
        );
        const nameImg = nCan.toDataURL('image/png');

        players.push({
          seat: pi,
          cardX: Math.round(cx),
          cls: clsScores[0].cls,
          clsScore: +clsScores[0].score.toFixed(3),
          clsSecond: clsScores[1].cls,
          clsSecondScore: +clsScores[1].score.toFixed(3),
          level,
          maxDps,
          nameImg,
          gems,
          items,
        });
      }

      return { imageWidth: w, imageHeight: h, panel, areas, players };
    }

    function sameOrDayNight(a, b) {
      return a === b || DAY_NIGHT_PARTNER[a] === b;
    }

    function modesForFilter(routeFilter, extAreas) {
      const rnssp = state.rnssp;
      if (routeFilter && routeFilter !== 'auto') {
        if (routeFilter === 'chosen') {
          return rnssp.MODES.filter(m => m.add === 0);
        }
        const m = rnssp.MODE_BY_KEY[routeFilter];
        return m ? [m] : [rnssp.MODE_BY_KEY.kingdom];
      }
      // Auto mode: include all 4 random modes + the chosen starting area matching extAreas[1] (if valid)
      const list = [
        rnssp.MODE_BY_KEY.kingdom,
        rnssp.MODE_BY_KEY.extra,
        rnssp.MODE_BY_KEY.true,
        rnssp.MODE_BY_KEY.chaotic,
      ];
      const chosenKey = extAreas && CHOSEN_BY_AREA1[extAreas[1]];
      if (chosenKey && rnssp.MODE_BY_KEY[chosenKey]) {
        list.push(rnssp.MODE_BY_KEY[chosenKey]);
      }
      return list;
    }

    function alignPlayerItemsToChests(pItems, chests, playerIdx) {
      // Collect non-empty visible items in left-to-right pickup order (skips shift later items left in-game)
      const vis = [];
      for (let s = 0; s < 6; s++) {
        const it = pItems[s];
        const id = (typeof it === 'number') ? it : (it && !it.empty ? it.id : null);
        if (!id) continue;
        const alt2 = (it && it.top3 && it.top3[1] && it.top3[1].id !== id) ? it.top3[1].id : null;
        vis.push({ slot: s, id, alt2 });
      }
      const k = vis.length;
      const resolved = [null, null, null, null, null, null];
      const notes = [];
      if (k === 0) {
        return { resolved, notes, skipped: [0, 1, 2, 3, 4, 5], matched: 0, score: 0 };
      }

      const evalCell = (i, c) => {
        const v = vis[i];
        const chList = chests[c].items;
        const id = v.id;
        const dn = DAY_NIGHT_PARTNER[id];
        const prevId = i > 0 ? vis[i - 1].id : null;
        if (chList.includes(id)) {
          return { sc: 10, resId: id, matched: 1, note: null };
        }
        if (dn && chList.includes(dn)) {
          return { sc: 9, resId: dn, matched: 1, note: { player: playerIdx, chest: c, shownId: id, chestId: dn, reason: 'Day & Night transform' } };
        }
        if (prevId && sameOrDayNight(id, prevId) && chList.includes(RAINBOW_CAPE_ID)) {
          return { sc: 8, resId: RAINBOW_CAPE_ID, matched: 1, note: { player: playerIdx, chest: c, shownId: id, chestId: RAINBOW_CAPE_ID, reason: 'Rainbow Cape copy' } };
        }
        if (v.alt2 && chList.includes(v.alt2)) {
          return { sc: 6, resId: v.alt2, matched: 1, note: { player: playerIdx, chest: c, shownId: id, chestId: v.alt2, reason: '2nd icon match' } };
        }
        // Fallback when unmatched: small tie-breaker keeps original slot order
        return { sc: c === v.slot ? 0.01 : 0, resId: id, matched: 0, note: null };
      };

      // DP: dp[i][c] = best score placing vis[0..i-1] into strictly increasing subset of chests [0..c-1]
      const NEG = -1e9;
      const dp = Array.from({ length: k + 1 }, () => new Float64Array(7).fill(NEG));
      const take = Array.from({ length: k + 1 }, () => new Uint8Array(7));
      const cellCache = Array.from({ length: k }, (_, i) => Array.from({ length: 6 }, (_, c) => evalCell(i, c)));

      for (let c = 0; c <= 6; c++) dp[0][c] = 0;
      for (let i = 1; i <= k; i++) {
        for (let c = i; c <= 6; c++) {
          // Option 1: skip chest c-1 (leave it empty for this player)
          let best = dp[i][c - 1];
          let didTake = 0;
          // Option 2: assign vis[i-1] to chest c-1
          const cand = dp[i - 1][c - 1] + cellCache[i - 1][c - 1].sc;
          if (cand > best + 1e-9) {
            best = cand;
            didTake = 1;
          }
          dp[i][c] = best;
          take[i][c] = didTake;
        }
      }

      // Backtrack optimal chest assignment
      let i = k, c = 6;
      const assignedChests = new Array(k);
      while (i > 0 && c > 0) {
        if (take[i][c]) {
          assignedChests[i - 1] = c - 1;
          i--;
          c--;
        } else {
          c--;
        }
      }

      let matched = 0;
      let score = 0;
      const usedSet = new Set();
      for (let idx = 0; idx < k; idx++) {
        const chIdx = assignedChests[idx];
        usedSet.add(chIdx);
        const info = cellCache[idx][chIdx];
        resolved[chIdx] = info.resId;
        if (info.matched) {
          matched++;
          score += info.sc;
          if (info.note) notes.push(info.note);
        } else {
          // Check if it appeared in any other chest (e.g. out-of-order manual edit)
          const id = vis[idx].id;
          const dn = DAY_NIGHT_PARTNER[id];
          for (let os = 0; os < 6; os++) {
            if (chests[os].items.includes(id) || (dn && chests[os].items.includes(dn))) {
              matched++;
              score += 3;
              break;
            }
          }
        }
      }

      const skipped = [];
      for (let chIdx = 0; chIdx < 6; chIdx++) {
        if (!usedSet.has(chIdx)) skipped.push(chIdx);
      }
      return { resolved, notes, skipped, matched, score: Math.round(score) };
    }

    function matchSeed(extracted, matchOpts = {}) {
      if (!state) throw new Error('Call extractor.init() before matchSeed()');
      const { chestsBuf, rnssp } = state;
      const routeFilter = matchOpts.routeFilter || 'auto';
      const highDiff = matchOpts.highDiff !== false;
      const players = extracted.players || [];
      const nPlayers = Math.max(1, Math.min(4, players.length || 4));

      // Build per-item records with exact allowed chest window [minC .. maxC] accounting for skipped chests
      const allNonEmpty = [];
      for (let p = 0; p < players.length; p++) {
        const pItems = players[p].items || [];
        const vis = [];
        for (let s = 0; s < 6; s++) {
          const it = pItems[s];
          const id = (typeof it === 'number') ? it : (it && !it.empty ? it.id : null);
          if (!id) continue;
          const alt2 = (it && it.top3 && it.top3[1] && it.top3[1].id !== id) ? it.top3[1].id : null;
          vis.push({ s, id, alt2 });
        }
        const maxShift = 6 - vis.length;
        for (let vi = 0; vi < vis.length; vi++) {
          const v = vis[vi];
          const prevId = vi > 0 ? vis[vi - 1].id : null;
          allNonEmpty.push({
            p,
            minC: vi,
            maxC: vi + maxShift,
            id: v.id,
            dn: DAY_NIGHT_PARTNER[v.id] || 0,
            alt2: v.alt2 || 0,
            alt2Dn: v.alt2 ? (DAY_NIGHT_PARTNER[v.alt2] || 0) : 0,
            isDupOfPrev: !!(prevId && sameOrDayNight(v.id, prevId)),
          });
        }
      }

      // Stage 1: Score all 65,536 chest layouts (shared identically across ALL 12 modes!)
      const TOP_K = 24;
      const topKeys = [];
      let minTopScore = -1e9;

      const chItems = new Int16Array(30);
      const nRecs = allNonEmpty.length;
      for (let k = 0; k < 65536; k++) {
        let bp = k * CHEST_STRIDE * 8 + 18;
        for (let i = 0; i < 30; i++) { chItems[i] = readBits(chestsBuf, bp, 9) + 399; bp += 9; }

        let score = 0;
        let exactHits = 0;
        for (let r = 0; r < nRecs; r++) {
          const rec = allNonEmpty[r];
          const id = rec.id;
          const dn = rec.dn;
          let bestRecSc = 0;
          for (let c = rec.minC; c <= rec.maxC; c++) {
            const base = c * 5;
            const c0 = chItems[base], c1 = chItems[base + 1], c2 = chItems[base + 2], c3 = chItems[base + 3], c4 = chItems[base + 4];
            if (id === c0 || id === c1 || id === c2 || id === c3 || id === c4) {
              bestRecSc = 10;
              break;
            }
            if (dn && bestRecSc < 9 && (dn === c0 || dn === c1 || dn === c2 || dn === c3 || dn === c4)) {
              bestRecSc = 9;
            } else if (rec.isDupOfPrev && bestRecSc < 8 && (c0 === RAINBOW_CAPE_ID || c1 === RAINBOW_CAPE_ID || c2 === RAINBOW_CAPE_ID || c3 === RAINBOW_CAPE_ID || c4 === RAINBOW_CAPE_ID)) {
              bestRecSc = 8;
            } else if (rec.alt2 && bestRecSc < 6) {
              const a2 = rec.alt2, a2dn = rec.alt2Dn;
              if (a2 === c0 || a2 === c1 || a2 === c2 || a2 === c3 || a2 === c4 ||
                  (a2dn && (a2dn === c0 || a2dn === c1 || a2dn === c2 || a2dn === c3 || a2dn === c4))) {
                bestRecSc = 6;
              }
            }
          }
          if (bestRecSc > 0) {
            score += bestRecSc;
            exactHits++;
          }
        }

        if (exactHits < nRecs && score >= minTopScore - 30) {
          let anyHits = 0;
          for (let r = 0; r < nRecs; r++) {
            const id = allNonEmpty[r].id;
            const dn = allNonEmpty[r].dn;
            for (let i = 0; i < 30; i++) {
              if (chItems[i] === id || (dn && chItems[i] === dn)) { anyHits++; break; }
            }
          }
          score += Math.max(0, anyHits - exactHits) * 3;
        }

        if (topKeys.length < TOP_K || score > minTopScore) {
          topKeys.push({ k, score, exactHits });
          if (topKeys.length > TOP_K) {
            topKeys.sort((a, b) => b.score - a.score || a.k - b.k);
            topKeys.length = TOP_K;
            minTopScore = topKeys[TOP_K - 1].score;
          }
        }
      }

      // Stage 2: Predict exact runs via rnssp WASM across candidate modes & both seed halves per itemKey
      const extAreas = (extracted.areas || []).map(a => (typeof a === 'number' ? a : a.id));
      const modesToTest = modesForFilter(routeFilter, extAreas);
      const playerGems = [];
      for (let p = 0; p < players.length; p++) {
        const g = players[p].gems || {};
        for (let gi = 0; gi < 4; gi++) {
          const sl = GEM_SLOTS[gi];
          const col = g[sl];
          if (col && col !== 'none') playerGems.push({ p, slotIdx: gi, slot: sl, colour: col });
        }
      }

      const candidates = [];
      for (const tk of topKeys) {
        // Cache two smallest seeds per `add` offset for this itemKey
        const seedsByAdd = {};
        for (const modeInfo of modesToTest) {
          if (!seedsByAdd[modeInfo.add]) {
            seedsByAdd[modeInfo.add] = rnssp.findTwoSeeds(tk.k, modeInfo.add);
          }
          const pair = seedsByAdd[modeInfo.add];
          for (let sub = 0; sub < 2; sub++) {
            const seed = pair[sub];
            const run = rnssp.predict(seed, nPlayers, highDiff, modeInfo.id);

            // Exact 5-area route matching (slot 0 = Outskirts/Geode, 1..3 = mid areas, 4 = Keep/Darkhall)
            let areaMatches = 0;
            for (let ai = 0; ai < 5; ai++) {
              if (extAreas[ai] !== undefined && run.areas[ai] === extAreas[ai]) areaMatches++;
            }

            // Shop gem consistency
            let gemValid = 0, gemInvalid = 0;
            for (const pg of playerGems) {
              const offered = run.shops.some(sh => sh.gems[pg.slotIdx].colour === pg.colour);
              if (offered) gemValid++; else gemInvalid++;
            }

            // Order-preserving DP chest alignment onto Chests 1..6 (handles skipped chests, Day&Night, Rainbow Cape, 1P-4P chest sizes)
            const resolvedItemsByPlayer = [];
            const transformedNotes = [];
            const skippedNotes = [];
            let matchedItemCount = 0;
            let exactItemScore = 0;
            for (let p = 0; p < players.length; p++) {
              const aligned = alignPlayerItemsToChests(players[p].items || [], run.chests, p);
              resolvedItemsByPlayer.push(aligned.resolved);
              matchedItemCount += aligned.matched;
              exactItemScore += aligned.score;
              for (const n of aligned.notes) transformedNotes.push(n);
              for (const chIdx of aligned.skipped) skippedNotes.push({ player: p, chest: chIdx });
            }

            // Prefer random modes very slightly (+1) on exact ties over fixed start, and Kingdom/Extra (+0.5) over True/Chaotic on pure-pool ties
            const modeBonus = modeInfo.add > 0 ? (modeInfo.pool !== 'mixed' ? 1.5 : 1.0) : 0;
            const totalScore = exactItemScore + areaMatches * 14 + gemValid * 6 - gemInvalid * 14 + modeBonus;

            candidates.push({
              seed: run.seed,
              itemKey: tk.k,
              sub,
              modeId: modeInfo.id,
              modeKey: modeInfo.key,
              modeLabel: modeInfo.label,
              startGold: modeInfo.startGold,
              totalScore,
              itemScore: exactItemScore,
              itemMatches: matchedItemCount,
              itemTotal: allNonEmpty.length,
              areaMatches,
              areaTotal: 5,
              gemValid,
              gemInvalid,
              gemTotal: playerGems.length,
              resolvedItemsByPlayer,
              transformedNotes,
              skippedNotes,
              run,
            });
          }
        }
      }

      candidates.sort((a, b) =>
        b.totalScore - a.totalScore ||
        b.itemMatches - a.itemMatches ||
        b.areaMatches - a.areaMatches ||
        a.seed - b.seed
      );
      return {
        best: candidates[0] || null,
        candidates: candidates.slice(0, 10),
      };
    }

    function getRunBySeed(seedNum, modeKey = 'kingdom', players = 4, highDiff = true) {
      if (!state) throw new Error('Call extractor.init() before getRunBySeed()');
      const m = state.rnssp.MODE_BY_KEY[modeKey] || state.rnssp.MODE_BY_KEY.kingdom;
      return {
        modeId: m.id,
        modeKey: m.key,
        modeLabel: m.label,
        startGold: m.startGold,
        run: state.rnssp.predict(Number(seedNum) >>> 0, players, highDiff, m.id),
      };
    }

    return {
      init,
      extractFromImage,
      matchSeed,
      getRunBySeed,
      AREA_NAMES,
      GEM_COLOURS,
      GEM_SLOTS,
      DAY_NIGHT_PARTNER,
    };
  }

  root.RNS_SEED_EXTRACTOR = { createExtractor, AREA_NAMES, GEM_COLOURS, GEM_SLOTS, DAY_NIGHT_PARTNER };
})(typeof self !== 'undefined' ? self : globalThis);
