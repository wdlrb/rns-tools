// In-browser End-of-Run Screenshot Extractor & 131,072-Seed Matcher for Rabbit & Steel.
// Works on 1P-4P end-of-run screenshots at any resolution (fullscreen, windowed, or cropped).
(function (root) {
  'use strict';

  const CHEST_STRIDE = 36; // 65,536 chest layouts x 36 bytes
  const RUN_STRIDE = 25;   // 131,072 runs x 25 bytes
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

  // 60 permutations of the 3 middle Kingdom areas [1..5], matching scripts/build-seed-extractor.js
  const AREA_PERMS = [];
  for (let a = 1; a <= 5; a++) {
    for (let b = 1; b <= 5; b++) {
      if (b === a) continue;
      for (let c = 1; c <= 5; c++) {
        if (c === a || c === b) continue;
        AREA_PERMS.push([a, b, c]);
      }
    }
  }

  const GEM_COLOURS = ['opal', 'sapphire', 'ruby', 'garnet', 'emerald'];
  const GEM_SLOTS = ['P', 'S', 'Sp', 'D'];
  // Calibrated RGB centroids of saturated pixels inside each equipped gem badge
  const GEM_CENTROIDS = [
    ['opal',     112,  68, 208],
    ['sapphire',  80, 115, 222],
    ['ruby',     232,  81, 128],
    ['garnet',   234, 173, 150],
    ['emerald',   75, 228, 172],
  ];

  const AREA_NAMES = {
    0: 'Kingdom Outskirts',
    1: "Scholar's Nest",
    2: "King's Arsenal",
    3: 'Red Darkhouse',
    4: 'Churchmouse Streets',
    5: 'Emerald Lakeside',
    6: 'The Pale Keep',
  };

  function readBits(buf, bitPos, bits) {
    let val = 0;
    for (let i = 0; i < bits; i++) {
      const bp = bitPos + i;
      if ((buf[bp >> 3] >>> (bp & 7)) & 1) val |= (1 << i);
    }
    return val >>> 0;
  }

  function decodeChestLayout(chestsBuf, k) {
    let bp = k * CHEST_STRIDE * 8;
    const colours = new Int8Array(6);
    for (let c = 0; c < 6; c++) { colours[c] = readBits(chestsBuf, bp, 3) + 2; bp += 3; }
    const items = new Int16Array(30);
    for (let i = 0; i < 30; i++) { items[i] = readBits(chestsBuf, bp, 9) + 399; bp += 9; }
    return { colours, items };
  }

  function decodeRunMeta(runsBuf, runIdx) {
    let bp = runIdx * RUN_STRIDE * 8;
    const seed = readBits(runsBuf, bp, 21); bp += 21;
    const permIdx = readBits(runsBuf, bp, 6); bp += 6;
    bp += 5; // pad
    const perm = AREA_PERMS[permIdx];
    const areas = [0, perm[0], perm[1], perm[2], 6];
    const shops = [];
    for (let s = 0; s < 4; s++) {
      const potIds = [0, 0, 0], potPrices = [0, 0, 0];
      for (let p = 0; p < 3; p++) { potIds[p] = readBits(runsBuf, bp, 4) + 681; bp += 4; }
      for (let p = 0; p < 3; p++) { potPrices[p] = readBits(runsBuf, bp, 2) + 7; bp += 2; }
      const gemCols = [0, 0, 0, 0], gemPrices = [0, 0, 0, 0];
      for (let g = 0; g < 4; g++) { gemCols[g] = readBits(runsBuf, bp, 3); bp += 3; }
      for (let g = 0; g < 4; g++) { gemPrices[g] = readBits(runsBuf, bp, 3) + 23; bp += 3; }
      shops.push({
        potions: potIds.map((id, i) => ({ id, price: potPrices[i] })),
        gems: gemCols.map((colIdx, g) => ({ id: 697 + 4 * colIdx + g, price: gemPrices[g], slot: GEM_SLOTS[g], colour: GEM_COLOURS[colIdx] })),
      });
    }
    return { seed, areas, shops };
  }

  function decodeFullRun(chestsBuf, runsBuf, k, sub) {
    const ch = decodeChestLayout(chestsBuf, k);
    const meta = decodeRunMeta(runsBuf, k * 2 + sub);
    const chests = [];
    for (let c = 0; c < 6; c++) {
      chests.push({
        colour: ch.colours[c],
        items: [ch.items[c * 5], ch.items[c * 5 + 1], ch.items[c * 5 + 2], ch.items[c * 5 + 3], ch.items[c * 5 + 4]],
      });
    }
    return { seed: meta.seed, areas: meta.areas, chests, shops: meta.shops };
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
        prog('Loading sprite templates & seed database…');

        const [
          metaRes,
          movesImg,
          areasImg,
          digitsImg,
          iconsImg,
          chestsBufRes,
          runsBufRes,
        ] = await Promise.all([
          fetch(baseUrl + 'templates-meta.json').then(r => r.json()),
          loadImage(baseUrl + 'sprites-moves.png'),
          loadImage(baseUrl + 'sprites-areas.png'),
          loadImage(baseUrl + 'sprites-digits.png'),
          loadImage(lootUrl + 'icons.png'),
          fetch(baseUrl + 'seeds-chests.bin').then(r => r.arrayBuffer()),
          fetch(baseUrl + 'seeds-runs.bin').then(r => r.arrayBuffer()),
        ]);

        const chestsBuf = new Uint8Array(chestsBufRes);
        const runsBuf = new Uint8Array(runsBufRes);
        if (chestsBuf.length !== 65536 * CHEST_STRIDE) {
          throw new Error('Unexpected seeds-chests.bin size: ' + chestsBuf.length);
        }
        if (runsBuf.length !== 131072 * RUN_STRIDE) {
          throw new Error('Unexpected seeds-runs.bin size: ' + runsBuf.length);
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

        // Build area templates: 7 Kingdom areas (32x32 RGB composited on navy header bg)
        const areaTemplates = [];
        const aCell = metaRes.areaSize;
        const aCanvas = makeCanvas(AREA_SZ, AREA_SZ);
        const aCtx = aCanvas.getContext('2d', { willReadFrequently: true });
        for (let ai = 0; ai < metaRes.areas.length; ai++) {
          aCtx.fillStyle = 'rgb(32, 26, 62)';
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

        // Build item templates from ../loot/icons.png using window.RNS_ITEM_TEXT numeric ID order
        const itemText = root.RNS_ITEM_TEXT;
        if (!itemText) throw new Error('RNS_ITEM_TEXT must be loaded before extractor.init()');
        const itemIds = Object.keys(itemText).map(Number).sort((a, b) => a - b);
        const iCanvas = makeCanvas(ITEM_SZ, ITEM_SZ);
        const iCtx = iCanvas.getContext('2d', { willReadFrequently: true });
        const itemTemplates = [];
        for (let i = 0; i < itemIds.length; i++) {
          const id = itemIds[i];
          const col = i % ICON_COLS;
          const row = Math.floor(i / ICON_COLS);
          iCtx.fillStyle = 'rgb(7, 8, 11)';
          iCtx.fillRect(0, 0, ITEM_SZ, ITEM_SZ);
          iCtx.drawImage(iconsImg, col * ICON_CELL, row * ICON_CELL, ICON_CELL, ICON_CELL, 0, 0, ITEM_SZ, ITEM_SZ);
          const d = iCtx.getImageData(0, 0, ITEM_SZ, ITEM_SZ).data;
          const rgb = new Uint8Array(ITEM_SZ * ITEM_SZ * 3);
          const rgbF = new Float32Array(ITEM_SZ * ITEM_SZ * 3);
          for (let p = 0, q = 0; p < d.length; p += 4) {
            rgb[q] = d[p]; rgbF[q] = d[p]; q++;
            rgb[q] = d[p + 1]; rgbF[q] = d[p + 1]; q++;
            rgb[q] = d[p + 2]; rgbF[q] = d[p + 2]; q++;
          }
          itemTemplates.push({ id, rgb, vec: normalizeZeroMeanUnit(rgbF) });
        }

        // Build fast seed -> (k, sub) lookup map for direct seed queries
        const seedToLoc = new Map();
        for (let idx = 0; idx < 131072; idx++) {
          const seed = readBits(runsBuf, idx * RUN_STRIDE * 8, 21);
          seedToLoc.set(seed, idx);
        }

        state = {
          meta: metaRes,
          chestsBuf,
          runsBuf,
          seedToLoc,
          moveTemplates,
          areaTemplates,
          digitTemplates,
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
        return d[i] > 220 && d[i + 1] > 220 && d[i + 2] > 220;
      };

      const hLines = [];
      for (let y = Math.floor(h * 0.02); y < Math.floor(h * 0.96); y++) {
        let count = 0;
        for (let x = 0; x < w; x += 2) if (isWhite(x, y)) count++;
        if (count > w * 0.25) hLines.push(y);
      }
      const vLines = [];
      for (let x = 0; x < w; x++) {
        let count = 0;
        for (let y = Math.floor(h * 0.05); y < Math.floor(h * 0.92); y += 2) if (isWhite(x, y)) count++;
        if (count > h * 0.22) vLines.push(x);
      }

      // Group nearby lines into clusters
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

      // Find best (yTop, yBot) and (xLeft, xRight) matching the victory panel aspect (~1780 / 780 = 2.282)
      let best = null;
      for (let i = 0; i < hc.length; i++) {
        for (let j = i + 1; j < hc.length; j++) {
          const ph = hc[j] - hc[i];
          if (ph < h * 0.45 || ph > h * 0.90) continue;
          for (let a = 0; a < vc.length; a++) {
            for (let b = a + 1; b < vc.length; b++) {
              const pw = vc[b] - vc[a];
              if (pw < w * 0.60) continue;
              const aspect = pw / ph;
              const err = Math.abs(aspect - (1780 / 780));
              if (err < 0.12 && (!best || err < best.err)) {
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
      const sx = w / 1920, sy = h / 1080;
      return {
        x0: 70 * sx, y0: 100 * sy, x1: 1850 * sx, y1: 880 * sy,
        sx, sy, originX: 0, originY: 0, detectedByBorder: false,
      };
    }

    function detectPlayerCards(imgData, w, h, panel) {
      // Scan the quiet dark band (y = 660..760 in 1080p) inside each card:
      // card interiors are near-black (max(R,G,B) < 28), separated by bright colored borders and navy bg (~20,18,45).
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
          if (d[i] < 24 && d[i + 1] < 24 && d[i + 2] < 30) dark++;
        }
        if (dark / (spanY / 2) > 0.72) darkCol[x] = 1;
      }

      // Extract contiguous dark horizontal runs with width ~330..450 in 1080p coords
      const cards = [];
      let inRun = false, s = 0;
      for (let x = xStart; x <= xEnd; x++) {
        if (darkCol[x] && !inRun) { inRun = true; s = x; }
        else if (!darkCol[x] && inRun) {
          inRun = false;
          const runW1080 = (x - s) / panel.sx;
          if (runW1080 >= 300 && runW1080 <= 460) {
            const cx = ((s + x) / 2 - panel.originX) / panel.sx;
            cards.push(cx);
          }
        }
      }

      // Filter out false detections (e.g. if chat overlapped card 0's bottom, verify standard slots too)
      if (cards.length >= 1 && cards.length <= 4) return cards;
      // Fallback: check standard 4P centers by inspecting ability-box brightness
      const fallback = [];
      for (const cx of [312, 744, 1176, 1608]) {
        const px = Math.round(panel.originX + cx * panel.sx);
        const py = Math.round(panel.originY + 720 * panel.sy);
        if (px >= 0 && px < w && py >= 0 && py < h) {
          const i = (py * w + px) * 4;
          if (d[i] < 25 && d[i + 1] < 25 && d[i + 2] < 32) fallback.push(cx);
        }
      }
      return fallback.length ? fallback : [312, 744, 1176, 1608];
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
          if (mn > 105 && (mx - mn) < 55) {
            gray[y * cw + x] = mn;
            if (mn > 135) colHas[x]++;
          }
        }
      }

      // Segment horizontal runs
      const runs = [];
      let inR = false, s = 0;
      for (let x = 0; x < cw; x++) {
        if (colHas[x] > 0 && !inR) { inR = true; s = x; }
        else if (colHas[x] === 0 && inR) { inR = false; runs.push([s, x]); }
      }
      if (inR) runs.push([s, cw]);
      if (!runs.length) return null;

      // Group into words separated by > 4.5 px (1080p)
      const gapThresh = Math.max(2, Math.round(4.5 * panel.sx));
      const words = [[runs[0]]];
      for (let i = 1; i < runs.length; i++) {
        if (runs[i][0] - words[words.length - 1][words[words.length - 1].length - 1][1] > gapThresh) {
          words.push([runs[i]]);
        } else {
          words[words.length - 1].push(runs[i]);
        }
      }
      // Last word is the number in both "lv XX" and "max dps: XXXX"
      let numRuns = words[words.length - 1];

      // Split any wide touching-digit run (aspect > 1.05) at its thinnest vertical slice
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
      const cardCxs = detectPlayerCards(fullData, w, h, panel);

      // 1. Extract 5 area icons at top right (x = 807, 1007, 1207, 1407, 1607; y = 170; r = 60)
      const aWork = makeCanvas(AREA_SZ, AREA_SZ);
      const aCtx = aWork.getContext('2d', { willReadFrequently: true });
      const areas = [];
      for (const acx of [807, 1007, 1207, 1407, 1607]) {
        const x0 = panel.originX + (acx - 60) * panel.sx;
        const y0 = panel.originY + (170 - 60) * panel.sy;
        aCtx.clearRect(0, 0, AREA_SZ, AREA_SZ);
        aCtx.drawImage(src, x0, y0, 120 * panel.sx, 120 * panel.sy, 0, 0, AREA_SZ, AREA_SZ);
        const d = aCtx.getImageData(0, 0, AREA_SZ, AREA_SZ).data;
        const rgb = new Float32Array(AREA_SZ * AREA_SZ * 3);
        for (let p = 0, q = 0; p < d.length; p += 4) {
          rgb[q++] = d[p]; rgb[q++] = d[p + 1]; rgb[q++] = d[p + 2];
        }
        const cv = normalizeZeroMeanUnit(rgb);
        const scored = state.areaTemplates.map(t => ({ id: t.id, name: t.name, score: dot(cv, t.vec) }))
          .sort((a, b) => b.score - a.score);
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

        // 2a. Class via 4 move icons (palette-invariant grayscale NCC)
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

        // 2b. 4 Gems (P, S, Sp, D) in bottom-right corner of each ability box
        const gems = {};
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
          // Equipped gems ALWAYS have crisp white specular highlights & outer ring (>= 15 pixels in 28x28)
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

        // 2c. Up to 6 Loot Items
        const items = [];
        const rowYs = [505, 585];
        const colDxs = [-100, 0, 100];
        for (let ri = 0; ri < 2; ri++) {
          for (let ci = 0; ci < 3; ci++) {
            const ix0 = panel.originX + (cx + colDxs[ci] - 40) * panel.sx;
            const iy0 = panel.originY + (rowYs[ri] - 40) * panel.sy;
            iCtx.drawImage(src, ix0, iy0, 80 * panel.sx, 80 * panel.sy, 0, 0, ITEM_SZ, ITEM_SZ);
            const d = iCtx.getImageData(0, 0, ITEM_SZ, ITEM_SZ).data;
            const rgb = new Uint8Array(ITEM_SZ * ITEM_SZ * 3);
            const rgbF = new Float32Array(ITEM_SZ * ITEM_SZ * 3);
            let bright = 0;
            for (let p = 0, q = 0; p < d.length; p += 4) {
              const r = d[p], g = d[p + 1], b = d[p + 2];
              rgb[q] = r; rgbF[q] = r; q++;
              rgb[q] = g; rgbF[q] = g; q++;
              rgb[q] = b; rgbF[q] = b; q++;
              if (Math.max(r, g, b) > 38) bright++;
            }
            if (bright < 18) {
              items.push({ id: null, empty: true, score: 0, top3: [] });
              continue;
            }
            const cvec = normalizeZeroMeanUnit(rgbF);
            // Score every item combining L1 distance (lower is better) and RGB NCC (higher is better)
            let top = [
              { id: 0, score: -1e9, l1: 999, ncc: -1 },
              { id: 0, score: -1e9, l1: 999, ncc: -1 },
              { id: 0, score: -1e9, l1: 999, ncc: -1 },
            ];
            for (let ti = 0; ti < state.itemTemplates.length; ti++) {
              const tmpl = state.itemTemplates[ti];
              const ncc = dot(cvec, tmpl.vec);
              const l1 = l1Dist(rgb, tmpl.rgb);
              // Composite score: higher is better (~0.7..1.0 for clean matches)
              const sc = ncc - l1 / 85;
              if (sc > top[2].score) {
                top[2] = { id: tmpl.id, score: sc, l1, ncc };
                if (top[2].score > top[1].score) { const t = top[1]; top[1] = top[2]; top[2] = t; }
                if (top[1].score > top[0].score) { const t = top[0]; top[0] = top[1]; top[1] = t; }
              }
            }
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

        // 2d. Level & Max DPS
        const level = readDigitsFromCanvas(src, cx + 80, 285, cx + 195, 326, panel);
        const maxDps = readDigitsFromCanvas(src, cx - 155, 792, cx + 155, 838, panel);

        // 2e. Player name strip crop (pure visual preview, works for CJK / custom fonts!)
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

      return {
        imageWidth: w,
        imageHeight: h,
        panel,
        areas,
        players,
      };
    }

    function sameOrDayNight(a, b) {
      return a === b || DAY_NIGHT_PARTNER[a] === b;
    }

    function matchSeed(extracted) {
      if (!state) throw new Error('Call extractor.init() before matchSeed()');
      const { chestsBuf, runsBuf } = state;
      const players = extracted.players || [];
      const nPlayers = players.length;

      // Build per-chest-slot lists of primary & secondary candidate item IDs
      const slotItems = [[], [], [], [], [], []];
      const allNonEmpty = [];
      for (let p = 0; p < nPlayers; p++) {
        const pItems = players[p].items || [];
        for (let s = 0; s < 6; s++) {
          const it = pItems[s];
          const id = (typeof it === 'number') ? it : (it && !it.empty ? it.id : null);
          if (!id) continue;
          const prev = s > 0 ? pItems[s - 1] : null;
          const prevId = (typeof prev === 'number') ? prev : (prev && !prev.empty ? prev.id : null);
          const alt2 = (it && it.top3 && it.top3[1] && it.top3[1].id !== id) ? it.top3[1].id : null;
          const rec = { p, s, id, alt2, isDupOfPrev: !!(prevId && sameOrDayNight(id, prevId)) };
          slotItems[s].push(rec);
          allNonEmpty.push(rec);
        }
      }

      // Stage 1: Score all 65,536 chest layouts (~12-20 ms in modern JS)
      const TOP_K = 40;
      const topKeys = []; // { k, score, exactHits, anyHits }
      let minTopScore = -1e9;

      const chItems = new Int16Array(30);
      for (let k = 0; k < 65536; k++) {
        let bp = k * CHEST_STRIDE * 8 + 18; // skip 6*3=18 colour bits
        for (let i = 0; i < 30; i++) { chItems[i] = readBits(chestsBuf, bp, 9) + 399; bp += 9; }

        let score = 0;
        let exactHits = 0;
        for (let s = 0; s < 6; s++) {
          const recs = slotItems[s];
          if (!recs.length) continue;
          const base = s * 5;
          const c0 = chItems[base], c1 = chItems[base + 1], c2 = chItems[base + 2], c3 = chItems[base + 3], c4 = chItems[base + 4];
          for (let r = 0; r < recs.length; r++) {
            const rec = recs[r];
            const id = rec.id;
            const dn = DAY_NIGHT_PARTNER[id] || 0;
            if (id === c0 || id === c1 || id === c2 || id === c3 || id === c4) {
              score += 10;
              exactHits++;
            } else if (dn && (dn === c0 || dn === c1 || dn === c2 || dn === c3 || dn === c4)) {
              score += 9;
              exactHits++;
            } else if (rec.isDupOfPrev && (c0 === RAINBOW_CAPE_ID || c1 === RAINBOW_CAPE_ID || c2 === RAINBOW_CAPE_ID || c3 === RAINBOW_CAPE_ID || c4 === RAINBOW_CAPE_ID)) {
              score += 8;
              exactHits++;
            } else if (rec.alt2) {
              const a2 = rec.alt2;
              const a2dn = DAY_NIGHT_PARTNER[a2] || 0;
              if (a2 === c0 || a2 === c1 || a2 === c2 || a2 === c3 || a2 === c4 ||
                  (a2dn && (a2dn === c0 || a2dn === c1 || a2dn === c2 || a2dn === c3 || a2dn === c4))) {
                score += 6;
                exactHits++;
              }
            }
          }
        }

        // Only check shifted/any-chest fallback if exactHits is partial (e.g. broken breakable or skipped chest)
        if (exactHits < allNonEmpty.length && score >= minTopScore - 30) {
          let anyHits = 0;
          for (let r = 0; r < allNonEmpty.length; r++) {
            const id = allNonEmpty[r].id;
            const dn = DAY_NIGHT_PARTNER[id] || 0;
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

      // Stage 2: Score the 2 runs per top chest layout using Area Route + Shop Gem consistency
      const extAreas = (extracted.areas || []).map(a => (typeof a === 'number' ? a : a.id));
      const playerGems = [];
      for (let p = 0; p < nPlayers; p++) {
        const g = players[p].gems || {};
        for (let gi = 0; gi < 4; gi++) {
          const sl = GEM_SLOTS[gi];
          const col = g[sl];
          if (col && col !== 'none') playerGems.push({ p, slotIdx: gi, slot: sl, colour: col });
        }
      }

      const candidates = [];
      for (const tk of topKeys) {
        for (let sub = 0; sub < 2; sub++) {
          const run = decodeFullRun(chestsBuf, runsBuf, tk.k, sub);
          let areaMatches = 0;
          for (let ai = 1; ai <= 3; ai++) {
            if (extAreas[ai] !== undefined && run.areas[ai] === extAreas[ai]) areaMatches++;
          }
          // Check which equipped gems are offered in at least one of the 4 shops
          let gemValid = 0, gemInvalid = 0;
          for (const pg of playerGems) {
            const offered = run.shops.some(sh => sh.gems[pg.slotIdx].colour === pg.colour);
            if (offered) gemValid++; else gemInvalid++;
          }
          const totalScore = tk.score + areaMatches * 15 + gemValid * 6 - gemInvalid * 14;

          // Map each player's 6 slots to canonical chest item IDs (resolving Day & Night / Rainbow Cape / alt2)
          const resolvedItemsByPlayer = [];
          const transformedNotes = [];
          let matchedItemCount = 0;
          for (let p = 0; p < nPlayers; p++) {
            const pItems = players[p].items || [];
            const resolved = [];
            for (let s = 0; s < 6; s++) {
              const it = pItems[s];
              const id = (typeof it === 'number') ? it : (it && !it.empty ? it.id : null);
              if (!id) { resolved.push(null); continue; }
              const chList = run.chests[s].items;
              const dn = DAY_NIGHT_PARTNER[id];
              const prevId = s > 0 ? resolved[s - 1] : null;
              const alt2 = (it && it.top3 && it.top3[1]) ? it.top3[1].id : null;
              if (chList.includes(id)) {
                resolved.push(id);
                matchedItemCount++;
              } else if (dn && chList.includes(dn)) {
                resolved.push(dn);
                matchedItemCount++;
                transformedNotes.push({ player: p, chest: s, shownId: id, chestId: dn, reason: 'Day & Night transform' });
              } else if (prevId && sameOrDayNight(id, prevId) && chList.includes(RAINBOW_CAPE_ID)) {
                resolved.push(RAINBOW_CAPE_ID);
                matchedItemCount++;
                transformedNotes.push({ player: p, chest: s, shownId: id, chestId: RAINBOW_CAPE_ID, reason: 'Rainbow Cape copy' });
              } else if (alt2 && chList.includes(alt2)) {
                resolved.push(alt2);
                matchedItemCount++;
                transformedNotes.push({ player: p, chest: s, shownId: id, chestId: alt2, reason: '2nd icon match' });
              } else {
                // Check if item belongs to another chest (e.g. broken breakable shifted slots)
                let foundOther = false;
                for (let os = 0; os < 6; os++) {
                  if (run.chests[os].items.includes(id)) { foundOther = true; break; }
                  if (dn && run.chests[os].items.includes(dn)) { foundOther = true; break; }
                }
                if (foundOther) matchedItemCount++;
                resolved.push(id);
              }
            }
            resolvedItemsByPlayer.push(resolved);
          }

          candidates.push({
            seed: run.seed,
            itemKey: tk.k,
            sub,
            totalScore,
            itemScore: tk.score,
            itemMatches: matchedItemCount,
            itemTotal: allNonEmpty.length,
            areaMatches,
            gemValid,
            gemInvalid,
            gemTotal: playerGems.length,
            resolvedItemsByPlayer,
            transformedNotes,
            run,
          });
        }
      }

      candidates.sort((a, b) => b.totalScore - a.totalScore || b.itemMatches - a.itemMatches || b.areaMatches - a.areaMatches || a.seed - b.seed);
      return {
        best: candidates[0] || null,
        candidates: candidates.slice(0, 8),
      };
    }

    function getRunBySeed(seedNum) {
      if (!state) throw new Error('Call extractor.init() before getRunBySeed()');
      const idx = state.seedToLoc.get(Number(seedNum));
      if (idx === undefined) return null;
      return decodeFullRun(state.chestsBuf, state.runsBuf, idx >> 1, idx & 1);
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
