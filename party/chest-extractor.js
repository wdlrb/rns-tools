// In-browser Chest & Shop Screenshot Extractor for Rabbit & Steel (4P Party Draft & Chest Splitter).
// Automatically distinguishes chest vs shop screenshots (including full, windowed, cropped, and
// phone-letterboxed captures in any language), extracts chest items OR shop gems + Golden Potion +
// player low-HP (< 2 hearts), and auto-recognizes 4P party classes from the bottom HUD.
(function (root) {
  'use strict';

  const ICON_COLS = 20;
  const ICON_CELL = 64;
  const SZ = 24;
  const NPX = SZ * SZ;
  const NCH = NPX * 3;
  const BG_R = 22, BG_G = 20, BG_B = 28;

  const SHOP_CELL = 32;
  const SHOP_SZ = 20;
  const SHOP_NPX = SHOP_SZ * SHOP_SZ;
  const SHOP_NCH = SHOP_NPX * 3;

  const HEART_SZ = 12;
  const HEART_NPX = HEART_SZ * HEART_SZ;

  const CUR_CELL = 50;
  const CUR_SZ = 24;

  // Order matches loot/class-icons.png and party/shop-hud-atlas.png rows 0..13
  const CLASS_ORDER = [
    'spellsword', 'ancient', 'defender', 'druid', 'pyromancer', 'shadow', 'dancer',
    'assassin', 'grenadier', 'bruiser', 'heavyblade', 'hammermaid', 'wizard', 'sniper',
  ];
  const GEM_COLORS = ['opal', 'sapphire', 'ruby', 'garnet', 'emerald'];
  const GEM_SLOTS = ['primary', 'secondary', 'special', 'defensive'];
  const GOLDEN_POTION_FRAME = 9;
  const GOLDEN_POTION_ID = 690;
  const REGEN_POTION_FRAME = 6;

  // Precompute inner-circle pixel indices for 24x24 cursor portrait matching (r <= 0.36 * 24)
  // Excluding the outer circular ring separates real class faces from cosmetic symbols.
  const INNER_CIRCLE_IDX = [];
  (function () {
    const c = (CUR_SZ - 1) / 2;
    const r2 = (CUR_SZ * 0.36) * (CUR_SZ * 0.36);
    for (let y = 0; y < CUR_SZ; y++) {
      for (let x = 0; x < CUR_SZ; x++) {
        if ((x - c) * (x - c) + (y - c) * (y - c) <= r2) INNER_CIRCLE_IDX.push(y * CUR_SZ + x);
      }
    }
  })();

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

  function imageToRGBA(img) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const c = makeCanvas(w, h);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return { w, h, data: ctx.getImageData(0, 0, w, h).data };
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

  // Exact area-weighted downsampling of a square cell from an RGBA sprite sheet.
  function areaDownsampleCell(atlasData, atlasW, ox, oy, cellSize, dstSz, bgR, bgG, bgB) {
    const npx = dstSz * dstSz;
    const rgb = new Float32Array(npx * 3);
    const gray = new Float32Array(npx);
    const fg = new Uint8Array(npx);
    let fgCount = 0;

    for (let dy = 0; dy < dstSz; dy++) {
      const fy0 = (dy * cellSize) / dstSz;
      const fy1 = ((dy + 1) * cellSize) / dstSz;
      const yStart = Math.floor(fy0);
      const yEnd = Math.min(cellSize - 1, Math.ceil(fy1) - 1);

      for (let dx = 0; dx < dstSz; dx++) {
        const fx0 = (dx * cellSize) / dstSz;
        const fx1 = ((dx + 1) * cellSize) / dstSz;
        const xStart = Math.floor(fx0);
        const xEnd = Math.min(cellSize - 1, Math.ceil(fx1) - 1);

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
            sumR += (atlasData[off] * af + bgR * (1 - af)) * w;
            sumG += (atlasData[off + 1] * af + bgG * (1 - af)) * w;
            sumB += (atlasData[off + 2] * af + bgB * (1 - af)) * w;
            sumA += aa * w;
            sumW += w;
          }
        }
        const inv = sumW > 0 ? 1 / sumW : 0;
        const p = dy * dstSz + dx;
        const q = p * 3;
        const r = sumR * inv, g = sumG * inv, b = sumB * inv;
        rgb[q] = r;
        rgb[q + 1] = g;
        rgb[q + 2] = b;
        gray[p] = 0.299 * r + 0.587 * g + 0.114 * b;
        if (sumA * inv > 32) {
          fg[p] = 1;
          fgCount++;
        }
      }
    }
    return { rgb, gray, fg, fgCount: Math.max(1, fgCount) };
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

  // Exact box-averaged dstSz x dstSz RGB sample from an integral image patch.
  function samplePatchRGB(patch, scx, scy, ssz, dstSz, outFlat) {
    const { px0, py0, pw, ph, stride, satR, satG, satB } = patch;
    const xBase = scx - ssz / 2 - px0;
    const yBase = scy - ssz / 2 - py0;
    const step = ssz / dstSz;

    for (let dy = 0; dy < dstSz; dy++) {
      let y0 = Math.round(yBase + dy * step);
      let y1 = Math.round(yBase + (dy + 1) * step);
      if (y0 < 0) y0 = 0;
      if (y1 > ph) y1 = ph;
      if (y1 <= y0) y1 = Math.min(ph, y0 + 1);
      if (y0 >= y1) y0 = Math.max(0, y1 - 1);
      const r0 = y0 * stride;
      const r1 = y1 * stride;
      const h = y1 - y0;

      for (let dx = 0; dx < dstSz; dx++) {
        let x0 = Math.round(xBase + dx * step);
        let x1 = Math.round(xBase + (dx + 1) * step);
        if (x0 < 0) x0 = 0;
        if (x1 > pw) x1 = pw;
        if (x1 <= x0) x1 = Math.min(pw, x0 + 1);
        if (x0 >= x1) x0 = Math.max(0, x1 - 1);
        const area = h * (x1 - x0);
        const inv = area > 0 ? 1 / area : 0;

        const q = (dy * dstSz + dx) * 3;
        outFlat[q] = (satR[r1 + x1] - satR[r0 + x1] - satR[r1 + x0] + satR[r0 + x0]) * inv;
        outFlat[q + 1] = (satG[r1 + x1] - satG[r0 + x1] - satG[r1 + x0] + satG[r0 + x0]) * inv;
        outFlat[q + 2] = (satB[r1 + x1] - satB[r0 + x1] - satB[r1 + x0] + satB[r0 + x0]) * inv;
      }
    }
    return normalizeZeroMeanUnit(outFlat);
  }

  // Exact box-averaged dstSz x dstSz grayscale sample from an integral image patch.
  function samplePatchGray(patch, scx, scy, ssz, dstSz, outGray) {
    const { px0, py0, pw, ph, stride, satR, satG, satB } = patch;
    const xBase = scx - ssz / 2 - px0;
    const yBase = scy - ssz / 2 - py0;
    const step = ssz / dstSz;

    for (let dy = 0; dy < dstSz; dy++) {
      let y0 = Math.round(yBase + dy * step);
      let y1 = Math.round(yBase + (dy + 1) * step);
      if (y0 < 0) y0 = 0;
      if (y1 > ph) y1 = ph;
      if (y1 <= y0) y1 = Math.min(ph, y0 + 1);
      if (y0 >= y1) y0 = Math.max(0, y1 - 1);
      const r0 = y0 * stride;
      const r1 = y1 * stride;
      const h = y1 - y0;

      for (let dx = 0; dx < dstSz; dx++) {
        let x0 = Math.round(xBase + dx * step);
        let x1 = Math.round(xBase + (dx + 1) * step);
        if (x0 < 0) x0 = 0;
        if (x1 > pw) x1 = pw;
        if (x1 <= x0) x1 = Math.min(pw, x0 + 1);
        if (x0 >= x1) x0 = Math.max(0, x1 - 1);
        const area = h * (x1 - x0);
        const inv = area > 0 ? 1 / area : 0;

        const r = (satR[r1 + x1] - satR[r0 + x1] - satR[r1 + x0] + satR[r0 + x0]) * inv;
        const g = (satG[r1 + x1] - satG[r0 + x1] - satG[r1 + x0] + satG[r0 + x0]) * inv;
        const b = (satB[r1 + x1] - satB[r0 + x1] - satB[r1 + x0] + satB[r0 + x0]) * inv;
        outGray[dy * dstSz + dx] = 0.299 * r + 0.587 * g + 0.114 * b;
      }
    }
    return normalizeZeroMeanUnit(outGray);
  }

  function extractInnerCircleVec(grayArr) {
    const out = new Float32Array(INNER_CIRCLE_IDX.length);
    for (let i = 0; i < INNER_CIRCLE_IDX.length; i++) out[i] = grayArr[INNER_CIRCLE_IDX[i]];
    return normalizeZeroMeanUnit(out);
  }

  // Strips phone / Discord black letterboxing around an embedded 16:9 game screenshot.
  function detectGameViewport(srcData, w, h) {
    let vx = 0, vy = 0, vw = w, vh = h;

    // 1. Tall screenshots (e.g. Discord mobile captures with black bars top & bottom)
    if (h / Math.max(1, w) > 0.72) {
      const bands = [];
      const xStep = Math.max(1, Math.floor(w / 96));
      let inBand = false, bStart = 0, darkGap = 0;
      for (let y = 0; y < h; y++) {
        const rowOff = y * w;
        let lit = 0, tot = 0;
        for (let x = 0; x < w; x += xStep) {
          const off = (rowOff + x) * 4;
          const mx = Math.max(srcData[off], srcData[off + 1], srcData[off + 2]);
          if (mx > 18) lit++;
          tot++;
        }
        if (lit / Math.max(1, tot) > 0.04) {
          if (!inBand) { inBand = true; bStart = y; }
          darkGap = 0;
        } else if (inBand) {
          darkGap++;
          if (darkGap > 8) {
            bands.push([bStart, y - darkGap]);
            inBand = false;
          }
        }
      }
      if (inBand) bands.push([bStart, h - 1]);

      let bestBand = null, bestScore = -1;
      for (const [y0, y1] of bands) {
        const bh = y1 - y0 + 1;
        if (bh < h * 0.14) continue;
        const ar = w / bh;
        if (ar >= 1.25 && ar <= 2.30) {
          const score = bh * (1 / (1 + Math.abs(ar - 16 / 9) * 3));
          if (score > bestScore) { bestScore = score; bestBand = [y0, y1]; }
        }
      }
      if (bestBand) {
        vy = bestBand[0];
        vh = bestBand[1] - bestBand[0] + 1;
      }
    }

    // 2. Ultra-wide screenshots with pillarbox black bars left & right
    if (vw / Math.max(1, vh) > 1.98) {
      const yStep = Math.max(1, Math.floor(vh / 64));
      let x0 = vx, x1 = vx + vw - 1;
      while (x0 < x1) {
        let lit = 0, tot = 0;
        for (let y = vy; y < vy + vh; y += yStep) {
          const off = (y * w + x0) * 4;
          if (Math.max(srcData[off], srcData[off + 1], srcData[off + 2]) > 18) lit++;
          tot++;
        }
        if (lit / Math.max(1, tot) > 0.05) break;
        x0++;
      }
      while (x1 > x0) {
        let lit = 0, tot = 0;
        for (let y = vy; y < vy + vh; y += yStep) {
          const off = (y * w + x1) * 4;
          if (Math.max(srcData[off], srcData[off + 1], srcData[off + 2]) > 18) lit++;
          tot++;
        }
        if (lit / Math.max(1, tot) > 0.05) break;
        x1--;
      }
      if (x1 - x0 + 1 >= vw * 0.45) {
        vx = x0;
        vw = x1 - x0 + 1;
      }
    }

    return { vx, vy, vw, vh };
  }

  function createChestExtractor(opts = {}) {
    const iconsUrl = opts.iconsUrl || '../loot/icons.png';
    const shopAtlasUrl = opts.shopAtlasUrl || './shop-hud-atlas.png';
    const classIconsUrl = opts.classIconsUrl || '../loot/class-icons.png';
    let readyPromise = null;
    let assets = null;

    async function init() {
      if (assets) return assets;
      if (readyPromise) return readyPromise;
      readyPromise = (async () => {
        const itemText = root.RNS_ITEM_TEXT;
        if (!itemText) throw new Error('RNS_ITEM_TEXT must be loaded before extractor init');
        const [iconsImg, shopImg, classImg] = await Promise.all([
          loadImage(iconsUrl),
          loadImage(shopAtlasUrl).catch(() => null),
          loadImage(classIconsUrl).catch(() => null),
        ]);

        // 1. 280 chest item templates from loot/icons.png
        const itemIds = Object.keys(itemText).map(Number).sort((a, b) => a - b);
        const atlas = imageToRGBA(iconsImg);
        const itemTemplates = [];
        for (let i = 0; i < itemIds.length; i++) {
          const id = itemIds[i];
          const col = i % ICON_COLS;
          const row = Math.floor(i / ICON_COLS);
          const cell = areaDownsampleCell(atlas.data, atlas.w, col * ICON_CELL, row * ICON_CELL, ICON_CELL, SZ, BG_R, BG_G, BG_B);
          itemTemplates.push({
            id,
            rgb: cell.rgb,
            vec: normalizeZeroMeanUnit(cell.rgb),
            fg: cell.fg,
            fgCount: cell.fgCount,
          });
        }

        // 2. Shop gems, potions, class ability moves, and HP heart from party/shop-hud-atlas.png
        let moveTemplates = null;
        let gemTemplates = null;
        let potionTemplates = null;
        let heartTemplate = null;
        if (shopImg) {
          const sa = imageToRGBA(shopImg);
          moveTemplates = CLASS_ORDER.map((cls, r) => ({
            cls,
            vecs: [0, 1, 2, 3].map(c => {
              const cell = areaDownsampleCell(sa.data, sa.w, c * SHOP_CELL, r * SHOP_CELL, SHOP_CELL, SHOP_SZ, 18, 16, 22);
              return normalizeZeroMeanUnit(cell.gray);
            }),
          }));
          gemTemplates = [0, 1, 2, 3].map(slot =>
            GEM_COLORS.map((color, gIdx) => {
              const cell = areaDownsampleCell(sa.data, sa.w, slot * SHOP_CELL, (14 + gIdx) * SHOP_CELL, SHOP_CELL, SHOP_SZ, 18, 16, 22);
              return {
                color,
                slot,
                id: 697 + gIdx * 4 + slot,
                vec: normalizeZeroMeanUnit(cell.rgb),
              };
            })
          );
          potionTemplates = [];
          for (let k = 0; k < 16; k++) {
            const col = k % 4, row = 19 + Math.floor(k / 4);
            const cell = areaDownsampleCell(sa.data, sa.w, col * SHOP_CELL, row * SHOP_CELL, SHOP_CELL, SHOP_SZ, 18, 16, 22);
            potionTemplates.push({
              frame: k,
              vec: normalizeZeroMeanUnit(cell.rgb),
            });
          }
          const hCell = areaDownsampleCell(sa.data, sa.w, 0, 23 * SHOP_CELL, SHOP_CELL, HEART_SZ, 110, 110, 110);
          heartTemplate = normalizeZeroMeanUnit(hCell.gray);
        }

        // 3. Collapsed-HUD circular class portraits from loot/class-icons.png
        let cursorTemplates = null;
        if (classImg) {
          const ca = imageToRGBA(classImg);
          cursorTemplates = CLASS_ORDER.map((cls, idx) => {
            const cell = areaDownsampleCell(ca.data, ca.w, idx * CUR_CELL, 0, CUR_CELL, CUR_SZ, 18, 16, 22);
            return {
              cls,
              vec: extractInnerCircleVec(cell.gray),
            };
          });
        }

        assets = { itemTemplates, moveTemplates, gemTemplates, potionTemplates, heartTemplate, cursorTemplates };
        return assets;
      })();
      return readyPromise;
    }

    // Dynamically locates every chest item description card (dark box with bright border)
    // using max-pooling so thin 2px card borders never blur out.
    function detectChestBoxes(srcData, w, h, vp) {
      const { vx, vy, vw, vh } = vp;
      const scale = Math.min(1, 640 / Math.max(1, vw));
      const sw = Math.max(1, Math.round(vw * scale));
      const sh = Math.max(1, Math.round(vh * scale));
      const mc = new Uint8Array(sw * sh);

      for (let sy = 0; sy < sh; sy++) {
        const y0 = vy + Math.floor(sy / scale);
        const y1 = Math.min(vy + vh, Math.max(y0 + 1, vy + Math.floor((sy + 1) / scale)));
        const dstRow = sy * sw;
        for (let sx = 0; sx < sw; sx++) {
          const x0 = vx + Math.floor(sx / scale);
          const x1 = Math.min(vx + vw, Math.max(x0 + 1, vx + Math.floor((sx + 1) / scale)));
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
              x0: vx + lx / scale,
              y0: vy + ty0 / scale,
              x1: vx + rx / scale,
              y1: vy + by1 / scale,
            });
          }
        }
      }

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

    function matchChestSlot(srcData, srcW, srcH, cx, cy, baseSz, scalePx) {
      const templates = assets.itemTemplates;
      const halfExtent = Math.ceil(baseSz * 0.60 + 18 * scalePx);
      const patch = buildPatchIntegral(srcData, srcW, srcH, cx, cy, halfExtent);
      const flat = new Float32Array(NCH);

      const candSet = new Set();
      const coarseDys = [-12, -4, 4, 12];
      const coarseDxs = [-6, 0, 6];
      for (const dy of coarseDys) {
        for (const dx of coarseDxs) {
          const vec = samplePatchRGB(patch, cx + dx * scalePx, cy + dy * scalePx, baseSz, SZ, flat);
          const ranked = [];
          for (let ti = 0; ti < templates.length; ti++) {
            ranked.push([dot(vec, templates[ti].vec), ti]);
          }
          ranked.sort((a, b) => b[0] - a[0]);
          for (let k = 0; k < 10; k++) candSet.add(ranked[k][1]);
        }
      }
      const candIndices = [...candSet];

      const bestById = new Map();
      const szMults = [0.95, 1.00, 1.05];
      const fineDys = [-12, -8, -4, 0, 4, 8, 12];
      const fineDxs = [-6, -3, 0, 3, 6];
      for (const sm of szMults) {
        const ssz = baseSz * sm;
        for (const dy of fineDys) {
          for (const dx of fineDxs) {
            const vec = samplePatchRGB(patch, cx + dx * scalePx, cy + dy * scalePx, ssz, SZ, flat);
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

    // Detects 4P classes from the expanded Shop HUD (4 ability icons per player, grayscale NCC).
    function detectShopPartyClasses(srcData, w, h, vp) {
      if (!assets.moveTemplates) return [null, null, null, null];
      const { vx, vy, vw, vh } = vp;
      const out = [null, null, null, null];
      const isz = vh * 0.0967;
      const cyBase = vy + vh * 0.8781;
      const pStarts = [0.0620, 0.3043, 0.5489, 0.7924];
      const strideX = vw * 0.05217;
      const gray = new Float32Array(SHOP_NPX);
      const stepPx = Math.max(1, Math.round(vh * 0.005));

      for (let p = 0; p < 4; p++) {
        const cx0 = vx + vw * pStarts[p];
        const patches = [0, 1, 2, 3].map(m =>
          buildPatchIntegral(srcData, w, h, cx0 + m * strideX, cyBase, Math.ceil(isz * 0.65 + stepPx * 2))
        );
        const scores = [];
        for (const mt of assets.moveTemplates) {
          let bestAvg = -1;
          for (let dy = -stepPx; dy <= stepPx; dy += stepPx) {
            for (let dx = -stepPx; dx <= stepPx; dx += stepPx) {
              let sum = 0;
              for (let m = 0; m < 4; m++) {
                const v = samplePatchGray(patches[m], cx0 + m * strideX + dx, cyBase + dy, isz, SHOP_SZ, gray);
                sum += dot(v, mt.vecs[m]);
              }
              const avg = sum / 4;
              if (avg > bestAvg) bestAvg = avg;
            }
          }
          scores.push({ cls: mt.cls, score: bestAvg });
        }
        scores.sort((a, b) => b.score - a.score);
        const top = scores[0], sec = scores[1];
        if (top && top.score >= 0.42 && (!sec || top.score - sec.score >= 0.04)) {
          out[p] = { cls: top.cls, score: +top.score.toFixed(3), margin: +(top.score - (sec ? sec.score : 0)).toFixed(3) };
        }
      }
      return out;
    }

    // Counts filled HP hearts on the expanded Shop HUD (flags hp < 2 for Full Heal).
    // Filled hearts stick out taller vertically than the flat bar wings, giving exact counts.
    function detectShopPartyHp(srcData, w, h, vp) {
      const { vx, vy, vw, vh } = vp;
      const pStarts = [0.036, 0.280, 0.523, 0.767];
      const barW = Math.round(vw * 0.206);
      const yMin = Math.max(0, Math.floor(vy + vh * 0.794));
      const yMax = Math.min(h - 1, Math.ceil(vy + vh * 0.824));

      // Find shared bar row across all 4 player panels via median of each panel's brightest row
      const panelBestYs = [];
      for (let p = 0; p < 4; p++) {
        const x0 = Math.round(vx + vw * pStarts[p]);
        const x1 = Math.min(w, x0 + barW);
        let bestY = Math.round(vy + vh * 0.809), bestCnt = -1;
        for (let yy = yMin; yy <= yMax; yy++) {
          const rowOff = yy * w;
          let cnt = 0;
          for (let x = x0; x < x1; x++) {
            const off = (rowOff + x) * 4;
            if (Math.max(srcData[off], srcData[off + 1], srcData[off + 2]) > 95) cnt++;
          }
          if (cnt > bestCnt) { bestCnt = cnt; bestY = yy; }
        }
        if (bestCnt > barW * 0.12) panelBestYs.push(bestY);
      }
      if (!panelBestYs.length) return [null, null, null, null];
      panelBestYs.sort((a, b) => a - b);
      const sharedY = panelBestYs[Math.floor(panelBestYs.length / 2)];
      const maxSpanReach = Math.max(8, Math.round(vh * 0.025));
      const minBump = Math.max(2, Math.round(vh * 0.0035));
      const minClusterW = Math.max(2, Math.round(vw * 0.002));
      const mergeGap = vw * 0.014;

      const pixMax = (x, y) => {
        if (y < 0 || y >= h || x < 0 || x >= w) return 0;
        const off = (y * w + x) * 4;
        return Math.max(srcData[off], srcData[off + 1], srcData[off + 2]);
      };

      const out = [];
      for (let p = 0; p < 4; p++) {
        const x0 = Math.round(vx + vw * pStarts[p]);
        const x1 = Math.min(w, x0 + barW);
        const len = Math.max(1, x1 - x0);
        const spans = new Uint16Array(len);
        const nz = [];

        for (let i = 0; i < len; i++) {
          const x = x0 + i;
          if (Math.max(pixMax(x, sharedY - 1), pixMax(x, sharedY), pixMax(x, sharedY + 1)) <= 95) {
            continue;
          }
          let top = sharedY;
          while (top > sharedY - maxSpanReach && pixMax(x, top) > 85) top--;
          let bot = sharedY;
          while (bot < sharedY + maxSpanReach && pixMax(x, bot) > 85) bot++;
          const sp = Math.max(1, bot - top - 1);
          spans[i] = sp;
          nz.push(sp);
        }

        const filledFrac = nz.length / len;
        if (!nz.length) {
          out.push({ hp: 0, filledFrac: 0, lowHp: true });
          continue;
        }
        nz.sort((a, b) => a - b);
        const med = nz[Math.floor(nz.length / 2)];
        const thresh = med + minBump;

        const clusters = [];
        let inC = false, st = 0;
        for (let i = 0; i < len; i++) {
          if (spans[i] >= thresh) {
            if (!inC) { inC = true; st = i; }
          } else if (inC) {
            if (i - st >= minClusterW) clusters.push([st, i - st]);
            inC = false;
          }
        }
        if (inC && len - st >= minClusterW) clusters.push([st, len - st]);

        const hearts = [];
        for (const [s, ln] of clusters) {
          if (hearts.length && s - (hearts[hearts.length - 1][0] + hearts[hearts.length - 1][1]) < mergeGap) {
            hearts[hearts.length - 1][1] = (s + ln) - hearts[hearts.length - 1][0];
          } else {
            hearts.push([s, ln]);
          }
        }
        const hp = (hearts.length === 0 && filledFrac > 0.65) ? 3 : hearts.length;
        out.push({
          hp,
          filledFrac: +filledFrac.toFixed(2),
          lowHp: hp < 2,
        });
      }
      return out;
    }

    // Detects 4P classes on Chest screenshots from the collapsed HUD circular cursor portraits.
    // Cosmetic cursors (Triangle, Scissors, etc.) score low on inner-circle NCC and are skipped.
    function detectChestPartyClasses(srcData, w, h, vp) {
      if (!assets.cursorTemplates) return [null, null, null, null];
      const { vx, vy, vw, vh } = vp;
      // Skip if screenshot looks tightly cropped without the bottom HUD (aspect ratio > 2.05)
      if (vw / Math.max(1, vh) > 2.05) return [null, null, null, null];

      // Quick check: collapsed chest HUD has a dark band at y = 0.94..0.99
      const checkY = Math.min(h - 1, Math.round(vy + vh * 0.955));
      let darkPx = 0, totPx = 0;
      for (let x = vx + Math.round(vw * 0.05); x < vx + Math.round(vw * 0.95); x += Math.max(2, Math.round(vw / 120))) {
        const off = (checkY * w + x) * 4;
        if (Math.max(srcData[off], srcData[off + 1], srcData[off + 2]) < 45) darkPx++;
        totPx++;
      }
      if (!totPx || darkPx / totPx < 0.40) return [null, null, null, null];

      const out = [null, null, null, null];
      const fxList = [0.031, 0.271, 0.515, 0.757];
      const cyBase = vy + vh * 0.932;
      const gray = new Float32Array(CUR_SZ * CUR_SZ);
      const iszList = [vh * 0.045, vh * 0.049, vh * 0.053];
      const dStep = Math.max(1, Math.round(vh * 0.003));

      for (let p = 0; p < 4; p++) {
        const cxBase = vx + vw * fxList[p];
        const patch = buildPatchIntegral(srcData, w, h, cxBase, cyBase, Math.ceil(vh * 0.045));
        const scores = [];
        for (const ct of assets.cursorTemplates) {
          let bestSc = -1;
          for (const isz of iszList) {
            for (let dy = -dStep * 2; dy <= dStep * 2; dy += dStep) {
              for (let dx = -dStep * 2; dx <= dStep * 2; dx += dStep) {
                samplePatchGray(patch, cxBase + dx, cyBase + dy, isz, CUR_SZ, gray);
                const iv = extractInnerCircleVec(gray);
                const sc = dot(iv, ct.vec);
                if (sc > bestSc) bestSc = sc;
              }
            }
          }
          scores.push({ cls: ct.cls, score: bestSc });
        }
        scores.sort((a, b) => b.score - a.score);
        const top = scores[0], sec = scores[1];
        if (top && top.score >= 0.62 && (!sec || top.score - sec.score >= 0.025)) {
          out[p] = { cls: top.cls, score: +top.score.toFixed(3), margin: +(top.score - (sec ? sec.score : 0)).toFixed(3) };
        }
      }
      return out;
    }

    // Attempts to detect an in-game Shop screen (4 gems + Golden Potion + 4P classes + 4P HP).
    function tryExtractShop(srcData, w, h, vp) {
      if (!assets.gemTemplates || !assets.potionTemplates) return null;
      const { vx, vy, vw, vh } = vp;
      const ar = vw / Math.max(1, vh);
      if (ar < 1.35 || ar > 2.15) return null;

      const flat = new Float32Array(SHOP_NCH);
      const gemFx = [0.389, 0.552, 0.714, 0.877];
      const gemCy = vy + vh * 0.438;
      const baseSz = vh * 0.114;
      const xStep = Math.max(2, Math.round(vw * 0.004));
      const yStep = Math.max(2, Math.round(vh * 0.006));

      const gems = [];
      let strongCount = 0, nccSum = 0;
      for (let s = 0; s < 4; s++) {
        const cx0 = vx + vw * gemFx[s];
        const patch = buildPatchIntegral(srcData, w, h, cx0, gemCy, Math.ceil(baseSz * 0.85 + xStep * 4));
        const slotTmpls = assets.gemTemplates[s];
        const bestByColor = slotTmpls.map(t => ({ color: t.color, slot: s, id: t.id, score: -1 }));

        for (const sm of [0.94, 1.00, 1.06]) {
          const ssz = baseSz * sm;
          for (let dy = -yStep * 3; dy <= yStep * 3; dy += yStep) {
            for (let dx = -xStep * 3; dx <= xStep * 3; dx += xStep) {
              const vec = samplePatchRGB(patch, cx0 + dx, gemCy + dy, ssz, SHOP_SZ, flat);
              for (let c = 0; c < slotTmpls.length; c++) {
                const sc = dot(vec, slotTmpls[c].vec);
                if (sc > bestByColor[c].score) bestByColor[c].score = sc;
              }
            }
          }
        }
        bestByColor.sort((a, b) => b.score - a.score);
        const top = bestByColor[0], sec = bestByColor[1];
        if (top.score >= 0.55) strongCount++;
        nccSum += top.score;
        gems.push({
          slot: s,
          slotName: GEM_SLOTS[s],
          color: top.color,
          id: top.id,
          ncc: +top.score.toFixed(3),
          margin: +(top.score - sec.score).toFixed(3),
          runnerUp: { color: sec.color, id: sec.id, ncc: +sec.score.toFixed(3) },
        });
      }

      // Require clear shop gem match so chest screenshots never misclassify as shops
      if (strongCount < 3 || nccSum / 4 < 0.60) return null;

      // Scan 3 potion slots on top row right (specifically detecting Golden Potion = frame 9)
      const potFx = [0.622, 0.780, 0.937];
      const potCy = vy + vh * 0.231;
      const potions = [];
      let hasGoldenPotion = false;
      let hasRegenPotion = false;

      for (let pi = 0; pi < 3; pi++) {
        const cx0 = vx + vw * potFx[pi];
        const patch = buildPatchIntegral(srcData, w, h, cx0, potCy, Math.ceil(baseSz * 0.85 + xStep * 4));
        const bestByFrame = assets.potionTemplates.map(t => ({ frame: t.frame, score: -1 }));
        for (const sm of [0.94, 1.00, 1.06]) {
          const ssz = baseSz * sm;
          for (let dy = -yStep * 3; dy <= yStep * 3; dy += yStep) {
            for (let dx = -xStep * 3; dx <= xStep * 3; dx += xStep) {
              const vec = samplePatchRGB(patch, cx0 + dx, potCy + dy, ssz, SHOP_SZ, flat);
              for (let k = 0; k < assets.potionTemplates.length; k++) {
                const sc = dot(vec, assets.potionTemplates[k].vec);
                if (sc > bestByFrame[k].score) bestByFrame[k].score = sc;
              }
            }
          }
        }
        bestByFrame.sort((a, b) => b.score - a.score);
        const top = bestByFrame[0], sec = bestByFrame[1];
        const margin = top.score - sec.score;
        if (top.frame === GOLDEN_POTION_FRAME && top.score >= 0.55 && margin >= 0.03) {
          hasGoldenPotion = true;
        }
        if (top.frame === REGEN_POTION_FRAME && top.score >= 0.55) {
          hasRegenPotion = true;
        }
        potions.push({
          slot: pi,
          frame: top.frame,
          isGolden: top.frame === GOLDEN_POTION_FRAME && top.score >= 0.55 && margin >= 0.03,
          ncc: +top.score.toFixed(3),
          margin: +margin.toFixed(3),
        });
      }

      const detectedClasses = detectShopPartyClasses(srcData, w, h, vp);
      const playerHp = detectShopPartyHp(srcData, w, h, vp);

      return {
        kind: 'shop',
        gems,
        potions,
        hasGoldenPotion,
        goldenPotionId: GOLDEN_POTION_ID,
        hasRegenPotion,
        detectedClasses,
        playerHp,
        viewport: vp,
      };
    }

    function extractFromImage(img) {
      if (!assets) throw new Error('Call chestExtractor.init() before extractFromImage()');
      const t0 = performance.now();
      const { w, h, data: srcData } = imageToRGBA(img);
      const vp = detectGameViewport(srcData, w, h);

      // 1. Try Shop extraction first (strong 4-gem signature distinguishes shops cleanly from chests)
      const shop = tryExtractShop(srcData, w, h, vp);
      if (shop) {
        shop.elapsedMs = Math.round(performance.now() - t0);
        return shop;
      }

      // 2. Otherwise extract Chest drops (+ optional collapsed-HUD class auto-detection)
      const boxes = detectChestBoxes(srcData, w, h, vp);
      const slots = [];
      let usedBoxDetection = false;

      if (boxes.length >= 1 && boxes.length <= 6) {
        usedBoxDetection = true;
        for (const b of boxes) {
          const bw = b.x1 - b.x0;
          const sc = bw / 456;
          const cx = (b.x0 + b.x1) / 2;
          const cy = b.y1 + 82 * sc;
          if (cy + 30 * sc <= vp.vy + vp.vh + 10) {
            slots.push({ cx, cy, sz: 108 * sc, scalePx: sc });
          }
        }
      }

      if (!slots.length) {
        const sx = vp.vw / 1920, sy = vp.vh / 1080;
        const sc = Math.min(sx, sy);
        const canonical = [
          [360, 422], [360, 820], [960, 735], [1560, 422], [1560, 820], [960, 422],
        ];
        for (const [cx0, cy0] of canonical) {
          slots.push({ cx: vp.vx + cx0 * sx, cy: vp.vy + cy0 * sy, sz: 108 * sc, scalePx: sc, isFallback: true });
        }
      }

      const rawMatches = [];
      for (const sl of slots) {
        const m = matchChestSlot(srcData, w, h, sl.cx, sl.cy, sl.sz, sl.scalePx);
        if (!m) continue;
        const minScore = sl.isFallback ? 0.78 : 0.42;
        const minNcc = sl.isFallback ? 0.62 : 0.45;
        if (m.score >= minScore && m.inNcc >= minNcc) {
          rawMatches.push(m);
        }
      }

      const byId = new Map();
      for (const m of rawMatches) {
        const prev = byId.get(m.id);
        if (!prev || m.score > prev.score) byId.set(m.id, m);
      }
      const items = [...byId.values()].slice(0, 5);
      const detectedClasses = detectChestPartyClasses(srcData, w, h, vp);

      return {
        kind: 'chest',
        items,
        detectedClasses,
        usedBoxDetection,
        boxCount: boxes.length,
        viewport: vp,
        elapsedMs: Math.round(performance.now() - t0),
      };
    }

    return { init, extractFromImage };
  }

  root.RNS_CHEST_EXTRACTOR = { createChestExtractor };
})(typeof self !== 'undefined' ? self : globalThis);
