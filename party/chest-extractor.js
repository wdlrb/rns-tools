// In-browser Chest Screenshot Extractor for Rabbit & Steel (4P Party Draft & Chest Splitter).
// Detects 1P-4P chest item drops directly from full, windowed, or cropped in-game screenshots
// in any language using browser-independent exact area-averaged template matching against ../loot/icons.png.
(function (root) {
  'use strict';

  const ICON_COLS = 20;
  const ICON_CELL = 64;
  const SZ = 24;
  const NPX = SZ * SZ;
  const NCH = NPX * 3;
  const BG_R = 22, BG_G = 20, BG_B = 28;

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

  // Exact area-weighted downsampling of a 64x64 RGBA icon cell into SZxSZ composited on dark BG.
  // Avoids Canvas2D low-quality bilinear aliasing on thin pixel-art sprites.
  function buildTemplateFromAtlas(atlasData, atlasW, col, row, id) {
    const ox = col * ICON_CELL;
    const oy = row * ICON_CELL;
    const rgb = new Float32Array(NCH);
    const fg = new Uint8Array(NPX);
    let fgCount = 0;

    for (let dy = 0; dy < SZ; dy++) {
      const fy0 = (dy * ICON_CELL) / SZ;
      const fy1 = ((dy + 1) * ICON_CELL) / SZ;
      const yStart = Math.floor(fy0);
      const yEnd = Math.min(ICON_CELL - 1, Math.ceil(fy1) - 1);

      for (let dx = 0; dx < SZ; dx++) {
        const fx0 = (dx * ICON_CELL) / SZ;
        const fx1 = ((dx + 1) * ICON_CELL) / SZ;
        const xStart = Math.floor(fx0);
        const xEnd = Math.min(ICON_CELL - 1, Math.ceil(fx1) - 1);

        let sumR = 0, sumG = 0, sumB = 0, sumA = 0, sumW = 0;
        for (let sy = yStart; sy <= yEnd; sy++) {
          const wy = Math.min(fy1, sy + 1) - Math.max(fy0, sy);
          if (wy <= 0) continue;
          const rowOff = (oy + sy) * atlasW;
          for (let sx = xStart; sx <= xEnd; sx++) {
            const wx = Math.min(fx1, sx + 1) - Math.max(fx0, sx);
            if (wx <= 0) continue;
            const w = wx * wy;
            const off = (rowOff + ox + sx) * 4;
            const aa = atlasData[off + 3];
            const af = aa / 255;
            // Composite pixel onto dark chest backdrop before averaging
            sumR += (atlasData[off] * af + BG_R * (1 - af)) * w;
            sumG += (atlasData[off + 1] * af + BG_G * (1 - af)) * w;
            sumB += (atlasData[off + 2] * af + BG_B * (1 - af)) * w;
            sumA += aa * w;
            sumW += w;
          }
        }
        const inv = sumW > 0 ? 1 / sumW : 0;
        const p = dy * SZ + dx;
        const q = p * 3;
        rgb[q] = sumR * inv;
        rgb[q + 1] = sumG * inv;
        rgb[q + 2] = sumB * inv;
        if (sumA * inv > 32) {
          fg[p] = 1;
          fgCount++;
        }
      }
    }

    return {
      id,
      rgb,
      vec: normalizeZeroMeanUnit(rgb),
      fg,
      fgCount: Math.max(1, fgCount),
    };
  }

  // Builds 2D integral images (summed-area tables) for R, G, B on a local patch around (cx, cy).
  function buildPatchIntegral(srcData, srcW, srcH, cx, cy, halfExtent) {
    const px0 = Math.max(0, Math.floor(cx - halfExtent));
    const py0 = Math.max(0, Math.floor(cy - halfExtent));
    const px1 = Math.min(srcW, Math.ceil(cx + halfExtent));
    const py1 = Math.min(srcH, Math.ceil(cy + halfExtent));
    const pw = Math.max(1, px1 - px0);
    const ph = Math.max(1, py1 - py0);
    const stride = pw + 1;
    const size = stride * (ph + 1);
    const satR = new Int32Array(size);
    const satG = new Int32Array(size);
    const satB = new Int32Array(size);

    for (let y = 0; y < ph; y++) {
      let rowR = 0, rowG = 0, rowB = 0;
      const srcRow = (py0 + y) * srcW;
      const curRow = (y + 1) * stride;
      const prevRow = y * stride;
      for (let x = 0; x < pw; x++) {
        const off = (srcRow + px0 + x) * 4;
        rowR += srcData[off];
        rowG += srcData[off + 1];
        rowB += srcData[off + 2];
        satR[curRow + x + 1] = satR[prevRow + x + 1] + rowR;
        satG[curRow + x + 1] = satG[prevRow + x + 1] + rowG;
        satB[curRow + x + 1] = satB[prevRow + x + 1] + rowB;
      }
    }
    return { px0, py0, pw, ph, stride, satR, satG, satB };
  }

  // Samples an exact box-averaged SZxSZ RGB patch centered at (scx, scy) with width ssz.
  function samplePatchArea(patch, scx, scy, ssz, outFlat) {
    const { px0, py0, pw, ph, stride, satR, satG, satB } = patch;
    const xBase = scx - ssz / 2 - px0;
    const yBase = scy - ssz / 2 - py0;
    const step = ssz / SZ;

    for (let dy = 0; dy < SZ; dy++) {
      let y0 = Math.round(yBase + dy * step);
      let y1 = Math.round(yBase + (dy + 1) * step);
      if (y0 < 0) y0 = 0;
      if (y1 > ph) y1 = ph;
      if (y1 <= y0) y1 = Math.min(ph, y0 + 1);
      if (y0 >= y1) y0 = Math.max(0, y1 - 1);
      const r0 = y0 * stride;
      const r1 = y1 * stride;
      const h = y1 - y0;

      for (let dx = 0; dx < SZ; dx++) {
        let x0 = Math.round(xBase + dx * step);
        let x1 = Math.round(xBase + (dx + 1) * step);
        if (x0 < 0) x0 = 0;
        if (x1 > pw) x1 = pw;
        if (x1 <= x0) x1 = Math.min(pw, x0 + 1);
        if (x0 >= x1) x0 = Math.max(0, x1 - 1);
        const area = h * (x1 - x0);
        const inv = area > 0 ? 1 / area : 0;

        const q = (dy * SZ + dx) * 3;
        outFlat[q] = (satR[r1 + x1] - satR[r0 + x1] - satR[r1 + x0] + satR[r0 + x0]) * inv;
        outFlat[q + 1] = (satG[r1 + x1] - satG[r0 + x1] - satG[r1 + x0] + satG[r0 + x0]) * inv;
        outFlat[q + 2] = (satB[r1 + x1] - satB[r0 + x1] - satB[r1 + x0] + satB[r0 + x0]) * inv;
      }
    }
    return normalizeZeroMeanUnit(outFlat);
  }

  function createChestExtractor(opts = {}) {
    const iconsUrl = opts.iconsUrl || '../loot/icons.png';
    let readyPromise = null;
    let templates = null;

    async function init() {
      if (templates) return templates;
      if (readyPromise) return readyPromise;
      readyPromise = (async () => {
        const itemText = root.RNS_ITEM_TEXT;
        if (!itemText) throw new Error('RNS_ITEM_TEXT must be loaded before chest extractor init');
        const iconsImg = await loadImage(iconsUrl);
        const itemIds = Object.keys(itemText).map(Number).sort((a, b) => a - b);

        const aw = iconsImg.naturalWidth || iconsImg.width;
        const ah = iconsImg.naturalHeight || iconsImg.height;
        const atlasC = makeCanvas(aw, ah);
        const atlasCtx = atlasC.getContext('2d', { willReadFrequently: true });
        atlasCtx.drawImage(iconsImg, 0, 0);
        const atlasData = atlasCtx.getImageData(0, 0, aw, ah).data;

        const list = [];
        for (let i = 0; i < itemIds.length; i++) {
          const id = itemIds[i];
          const col = i % ICON_COLS;
          const row = Math.floor(i / ICON_COLS);
          list.push(buildTemplateFromAtlas(atlasData, aw, col, row, id));
        }
        templates = list;
        return templates;
      })();
      return readyPromise;
    }

    // Dynamically locates every item description card (dark flat box with bright/colored border)
    // using max-pooling so thin 2px card borders never blur out on full, windowed, or cropped shots.
    function detectChestBoxes(srcData, w, h) {
      const scale = Math.min(1, 640 / Math.max(1, w));
      const sw = Math.max(1, Math.round(w * scale));
      const sh = Math.max(1, Math.round(h * scale));
      const mc = new Uint8Array(sw * sh);

      for (let sy = 0; sy < sh; sy++) {
        const y0 = Math.floor(sy / scale);
        const y1 = Math.min(h, Math.max(y0 + 1, Math.floor((sy + 1) / scale)));
        const dstRow = sy * sw;
        for (let sx = 0; sx < sw; sx++) {
          const x0 = Math.floor(sx / scale);
          const x1 = Math.min(w, Math.max(x0 + 1, Math.floor((sx + 1) / scale)));
          let mx = 0;
          for (let yy = y0; yy < y1; yy++) {
            const srcRow = yy * w;
            for (let xx = x0; xx < x1; xx++) {
              const off = (srcRow + xx) * 4;
              const r = srcData[off], g = srcData[off + 1], b = srcData[off + 2];
              const v = r >= g ? (r >= b ? r : b) : (g >= b ? g : b);
              if (v > mx) mx = v;
            }
          }
          mc[dstRow + sx] = mx;
        }
      }

      const minRun = Math.max(55, Math.floor(sw * 0.14));
      const hRuns = [];
      for (let y = 1; y < sh - 1; y++) {
        const rowOff = y * sw;
        let inR = false, s = 0, gap = 0;
        for (let x = 0; x < sw; x++) {
          if (mc[rowOff + x] > 55) {
            if (!inR) { inR = true; s = x; }
            gap = 0;
          } else if (inR) {
            gap++;
            if (gap > 2) {
              if ((x - gap - s) >= minRun) hRuns.push([y, s, x - gap]);
              inR = false;
            }
          }
        }
        if (inR && (sw - s) >= minRun) hRuns.push([y, s, sw]);
      }

      const lines = [];
      for (let k = 0; k < hRuns.length; k++) {
        const [y, x0, x1] = hRuns[k];
        let merged = false;
        for (let m = 0; m < lines.length; m++) {
          const L = lines[m];
          if (Math.abs(y - L[1]) <= 2 && Math.abs(x0 - L[2]) <= 8 && Math.abs(x1 - L[3]) <= 8) {
            L[1] = y;
            if (x0 < L[2]) L[2] = x0;
            if (x1 > L[3]) L[3] = x1;
            merged = true;
            break;
          }
        }
        if (!merged) lines.push([y, y, x0, x1]);
      }

      const boxes = [];
      for (let i = 0; i < lines.length; i++) {
        const [ty0, ty1, tx0, tx1] = lines[i];
        const tw = tx1 - tx0;
        for (let j = i + 1; j < lines.length; j++) {
          const [by0, by1, bx0, bx1] = lines[j];
          const bh = by0 - ty1;
          if (bh < tw * 0.27 || bh > tw * 0.44) continue;
          if (Math.abs(tx0 - bx0) > 10 || Math.abs(tx1 - bx1) > 10) continue;

          const lx = Math.max(1, Math.min(tx0, bx0));
          const rx = Math.min(sw - 2, Math.max(tx1, bx1));
          let vOk = 0, vTot = 0;
          for (let yy = ty1 + 3; yy < by0 - 3; yy += 2) {
            const rowOff = yy * sw;
            let lHi = 0, rHi = 0;
            for (let xx = Math.max(0, lx - 2); xx < Math.min(sw, lx + 4); xx++) {
              const v = mc[rowOff + xx];
              if (v > lHi) lHi = v;
            }
            for (let xx = Math.max(0, rx - 4); xx < Math.min(sw, rx + 3); xx++) {
              const v = mc[rowOff + xx];
              if (v > rHi) rHi = v;
            }
            if (lHi > 52 && rHi > 52) vOk++;
            vTot++;
          }
          if (!vTot || vOk / vTot < 0.65) continue;

          const ix0 = lx + 6, ix1 = rx - 6, iy0 = ty1 + 4, iy1 = by0 - 4;
          if (ix1 <= ix0 || iy1 <= iy0) continue;
          let dark = 0, tot = 0;
          for (let yy = iy0; yy < iy1; yy += 2) {
            const rowOff = yy * sw;
            for (let xx = ix0; xx < ix1; xx += 3) {
              if (mc[rowOff + xx] < 48) dark++;
              tot++;
            }
          }
          if (tot > 0 && dark / tot > 0.55) {
            boxes.push({
              x0: lx / scale,
              y0: ty0 / scale,
              x1: rx / scale,
              y1: by1 / scale,
            });
          }
        }
      }

      // Sort cleanly left-to-right, top-to-bottom and deduplicate overlapping boxes
      boxes.sort((a, b) => (Math.round(a.x0 / 60) - Math.round(b.x0 / 60)) || (a.y0 - b.y0));
      const uniq = [];
      for (const b of boxes) {
        const bcx = (b.x0 + b.x1) / 2, bcy = (b.y0 + b.y1) / 2;
        const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
        const dup = uniq.some(u => {
          const ucx = (u.x0 + u.x1) / 2, ucy = (u.y0 + u.y1) / 2;
          return Math.abs(bcx - ucx) < bw * 0.4 && Math.abs(bcy - ucy) < bh * 0.5;
        });
        if (!dup) uniq.push(b);
      }
      return uniq;
    }

    function scoreCropAgainstTemplate(flat, rawNcc, tmpl) {
      const tflat = tmpl.rgb;
      const tfg = tmpl.fg;
      let fgHit = 0;
      let inCount = 0;
      let l1In = 0;
      let sumC = 0, sumT = 0;
      const inlierIdx = new Uint16Array(NPX);

      for (let p = 0; p < NPX; p++) {
        const q = p * 3;
        const dr = Math.abs(flat[q] - tflat[q]);
        const dg = Math.abs(flat[q + 1] - tflat[q + 1]);
        const db = Math.abs(flat[q + 2] - tflat[q + 2]);
        const dist = (dr + dg + db) / 3;
        if (tfg[p] && dist < 32) fgHit++;
        if (dist < 65) {
          inlierIdx[inCount++] = p;
          l1In += dist;
          sumC += flat[q] + flat[q + 1] + flat[q + 2];
          sumT += tflat[q] + tflat[q + 1] + tflat[q + 2];
        }
      }

      const inFrac = inCount / NPX;
      let inNcc = rawNcc;
      if (inCount >= NPX * 0.60) {
        const mc = sumC / (inCount * 3);
        const mt = sumT / (inCount * 3);
        let dv = 0, nc = 0, nt = 0;
        for (let k = 0; k < inCount; k++) {
          const q = inlierIdx[k] * 3;
          const a0 = flat[q] - mc, b0 = tflat[q] - mt;
          const a1 = flat[q + 1] - mc, b1 = tflat[q + 1] - mt;
          const a2 = flat[q + 2] - mc, b2 = tflat[q + 2] - mt;
          dv += a0 * b0 + a1 * b1 + a2 * b2;
          nc += a0 * a0 + a1 * a1 + a2 * a2;
          nt += b0 * b0 + b1 * b1 + b2 * b2;
        }
        inNcc = (nc > 1e-9 && nt > 1e-9) ? dv / Math.sqrt(nc * nt) : rawNcc;
      }

      const fgRate = fgHit / tmpl.fgCount;
      const meanL1 = l1In / Math.max(1, inCount);
      const score = 0.65 * inNcc + 0.35 * rawNcc + 0.70 * fgRate + 0.30 * inFrac - meanL1 / 45;
      return { score, inNcc, rawNcc, fgRate, inFrac };
    }

    function matchSlot(srcData, srcW, srcH, cx, cy, baseSz, scalePx) {
      const halfExtent = Math.ceil(baseSz * 0.60 + 18 * scalePx);
      const patch = buildPatchIntegral(srcData, srcW, srcH, cx, cy, halfExtent);
      const flat = new Float32Array(NCH);

      // Pass 1: coarse (dx, dy) scan across all 280 templates via fast NCC to gather top candidates
      const candSet = new Set();
      const coarseDys = [-12, -4, 4, 12];
      const coarseDxs = [-6, 0, 6];
      for (const dy of coarseDys) {
        for (const dx of coarseDxs) {
          const vec = samplePatchArea(patch, cx + dx * scalePx, cy + dy * scalePx, baseSz, flat);
          const ranked = [];
          for (let ti = 0; ti < templates.length; ti++) {
            ranked.push([dot(vec, templates[ti].vec), ti]);
          }
          ranked.sort((a, b) => b[0] - a[0]);
          for (let k = 0; k < 10; k++) candSet.add(ranked[k][1]);
        }
      }
      const candIndices = [...candSet];

      // Pass 2: fine occlusion-robust refinement across slight scale & bobbing offsets
      const bestById = new Map();
      const szMults = [0.95, 1.00, 1.05];
      const fineDys = [-12, -8, -4, 0, 4, 8, 12];
      const fineDxs = [-6, -3, 0, 3, 6];
      for (const sm of szMults) {
        const ssz = baseSz * sm;
        for (const dy of fineDys) {
          for (const dx of fineDxs) {
            const vec = samplePatchArea(patch, cx + dx * scalePx, cy + dy * scalePx, ssz, flat);
            for (let ci = 0; ci < candIndices.length; ci++) {
              const tmpl = templates[candIndices[ci]];
              const rawNcc = dot(vec, tmpl.vec);
              if (rawNcc < 0.22) continue;
              const res = scoreCropAgainstTemplate(flat, rawNcc, tmpl);
              const prev = bestById.get(tmpl.id);
              if (!prev || res.score > prev.score) {
                bestById.set(tmpl.id, {
                  id: tmpl.id,
                  score: res.score,
                  inNcc: res.inNcc,
                  fgRate: res.fgRate,
                  inFrac: res.inFrac,
                });
              }
            }
          }
        }
      }

      const sorted = [...bestById.values()].sort((a, b) => b.score - a.score);
      if (!sorted.length) return null;
      const top = sorted[0];
      const second = sorted[1] || null;
      return {
        id: top.id,
        score: +top.score.toFixed(3),
        inNcc: +top.inNcc.toFixed(3),
        fgRate: +top.fgRate.toFixed(2),
        margin: second ? +(top.score - second.score).toFixed(3) : +top.score.toFixed(3),
        top3: sorted.slice(0, 3).map(x => ({ id: x.id, score: +x.score.toFixed(3), inNcc: +x.inNcc.toFixed(3) })),
        cx: Math.round(cx),
        cy: Math.round(cy),
      };
    }

    function extractFromImage(img) {
      if (!templates) throw new Error('Call chestExtractor.init() before extractFromImage()');
      const t0 = performance.now();
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      const src = makeCanvas(w, h);
      const sCtx = src.getContext('2d', { willReadFrequently: true });
      sCtx.drawImage(img, 0, 0);
      const srcData = sCtx.getImageData(0, 0, w, h).data;

      const boxes = detectChestBoxes(srcData, w, h);
      const slots = [];
      let usedBoxDetection = false;

      if (boxes.length >= 1 && boxes.length <= 6) {
        usedBoxDetection = true;
        for (const b of boxes) {
          const bw = b.x1 - b.x0;
          const sc = bw / 456;
          const cx = (b.x0 + b.x1) / 2;
          const cy = b.y1 + 82 * sc;
          if (cy + 30 * sc <= h + 10) {
            slots.push({ cx, cy, sz: 108 * sc, scalePx: sc });
          }
        }
      }

      // Fallback to canonical 1920x1080 chest drop coordinates if description boxes weren't found
      if (!slots.length) {
        const sx = w / 1920, sy = h / 1080;
        const sc = Math.min(sx, sy);
        const canonical = [
          [360, 422], [360, 820], [960, 735], [1560, 422], [1560, 820], [960, 422],
        ];
        for (const [cx0, cy0] of canonical) {
          slots.push({ cx: cx0 * sx, cy: cy0 * sy, sz: 108 * sc, scalePx: sc, isFallback: true });
        }
      }

      const rawMatches = [];
      for (const sl of slots) {
        const m = matchSlot(srcData, w, h, sl.cx, sl.cy, sl.sz, sl.scalePx);
        if (!m) continue;
        // Require stronger confidence on fallback slots since some canonical positions may be empty
        const minScore = sl.isFallback ? 0.78 : 0.42;
        const minNcc = sl.isFallback ? 0.62 : 0.45;
        if (m.score >= minScore && m.inNcc >= minNcc) {
          rawMatches.push(m);
        }
      }

      // Deduplicate identical item IDs (keeping the stronger slot) and cap at 5 drops
      const byId = new Map();
      for (const m of rawMatches) {
        const prev = byId.get(m.id);
        if (!prev || m.score > prev.score) byId.set(m.id, m);
      }
      const items = [...byId.values()].slice(0, 5);

      return {
        items,
        usedBoxDetection,
        boxCount: boxes.length,
        elapsedMs: Math.round(performance.now() - t0),
      };
    }

    return { init, extractFromImage };
  }

  root.RNS_CHEST_EXTRACTOR = { createChestExtractor };
})(typeof self !== 'undefined' ? self : globalThis);
