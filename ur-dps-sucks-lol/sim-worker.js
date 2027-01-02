// Web Worker for running the trained Rabbit & Steel 4P V4 models and Rust/WASM
// class DPS engines in the browser to compare a screenshot's human run against the models.
'use strict';

importScripts('./sim-bundle.js');

const { R, Ec, S, NN, P, PA, M, PR } = self.RNS_SIM;

const CLASSES = [
  'spellsword', 'ancient', 'defender', 'druid', 'pyromancer', 'shadow', 'dancer',
  'assassin', 'grenadier', 'bruiser', 'heavyblade', 'hammermaid', 'wizard', 'sniper',
];
const GEM_VALS = ['none', 'opal', 'sapphire', 'ruby', 'garnet', 'emerald'];
const ENGINE_GLOBALS = {
  spellsword: 'RNS_SPELLSWORD',
  ancient: 'RNS_ANCIENT',
  defender: 'RNS_DEFENDER',
  druid: 'RNS_DRUID',
  pyromancer: 'RNS_PYROMANCER',
  shadow: 'RNS_SHADOW',
  dancer: 'RNS_DANCER',
  assassin: 'RNS',
  grenadier: 'RNS_GRENADIER',
  bruiser: 'RNS_BRUISER',
  heavyblade: 'RNS_HEAVYBLADE',
  hammermaid: 'RNS_HAMMERMAID',
  wizard: 'RNS_WIZARD',
  sniper: 'RNS_SNIPER',
};

const MODEL_OPTS = {
  runs: 1,
  earlyRuns: 1,
  crit: true,
  T_final: 150,
  regenShop1: true,
  shop1Potions: true,
  shop1Levels: true,
};

const MODEL_OPTS_SOLO = {
  runs: 1,
  earlyRuns: 1,
  crit: true,
  T_final: 120,
  regenShop1: false,
  shop1Potions: false,
  shop1Levels: false,
};

let gemDpsCritByClass = null;
const enginesByClass = {};
const modelsByClass = {};
const soloModelsByClass = {};
const netsByModeClass = { normal: {}, carry: {}, solo: {} };

function wrapAssassin(E) {
  const def = opt => ({ backstab: 1, garnetLuck: 10, ghostOnHit: false, ...opt });
  return {
    ...E,
    evaluate: (g, o) => E.evaluate(g, def(o)),
    tune: E.tune ? (g, o, p) => E.tune(g, def(o), p) : undefined,
    average: (g, o, p, r) => E.average(g, def(o), p, r),
    simulate: (g, o, p, s, r) => E.simulate(g, def(o), p, s, r),
    derive: (g, o) => E.derive(g, def(o)),
  };
}

async function fetchFirstOk(urls) {
  let lastErr = null;
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
      lastErr = new Error(`HTTP ${res.status} for ${url}`);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('All fetch candidates failed: ' + urls.join(', '));
}

async function ensureGemDps() {
  if (gemDpsCritByClass) return;
  const res = await fetch('./gem-dps-crit.bin');
  if (!res.ok) throw new Error('Failed to load gem-dps-crit.bin');
  const buf = await res.arrayBuffer();
  const f32 = new Float32Array(buf);
  gemDpsCritByClass = {};
  for (let ci = 0; ci < CLASSES.length; ci++) {
    const map = {};
    let idx = 0;
    for (const p of GEM_VALS) {
      for (const s of GEM_VALS) {
        for (const sp of GEM_VALS) {
          for (const d of GEM_VALS) {
            map[`${p}/${s}/${sp}/${d}`] = f32[ci * 1296 + idx];
            idx++;
          }
        }
      }
    }
    gemDpsCritByClass[CLASSES[ci]] = map;
  }
}

async function ensureRawEngine(cls) {
  if (enginesByClass[cls]) return enginesByClass[cls];
  const gName = ENGINE_GLOBALS[cls];
  if (!self[gName]) {
    const res = await fetchFirstOk([
      `../${cls}-dps/engine.js`,
      `../classes/${cls}/${cls}-dps/engine.js`,
    ]);
    const code = await res.text();
    // Execute engine.js in worker global scope without relying on importScripts path probing
    (0, eval)(code);
  }
  let eng = self[gName];
  if (!eng) throw new Error(`Engine global ${gName} missing after loading ${cls}`);
  if (cls === 'assassin') eng = wrapAssassin(eng);
  enginesByClass[cls] = eng;
  return eng;
}

async function ensureClassEngine(cls, isSolo = false) {
  const cache = isSolo ? soloModelsByClass : modelsByClass;
  if (cache[cls]) return cache[cls];
  const eng = await ensureRawEngine(cls);
  cache[cls] = M.make({ engine: eng, ...(isSolo ? MODEL_OPTS_SOLO : MODEL_OPTS) });
  return cache[cls];
}

const _utf8Dec = new TextDecoder('utf-8');
function wrapBinaryForDecode(ab) {
  const u8 = new Uint8Array(ab);
  const dv = new DataView(ab);
  u8.readUInt32LE = (off) => dv.getUint32(off, true);
  const origSub = u8.subarray.bind(u8);
  u8.subarray = (s, e) => {
    const sub = origSub(s, e);
    sub.toString = (enc) => (enc === 'utf8' || enc === 'utf-8' ? _utf8Dec.decode(sub) : Uint8Array.prototype.toString.call(sub));
    return sub;
  };
  return u8;
}

async function ensurePolicyNet(modeKey, cls) {
  const bucket = modeKey === 'solo' ? 'solo' : (modeKey === 'carry' ? 'carry' : 'normal');
  if (netsByModeClass[bucket][cls]) return netsByModeClass[bucket][cls];
  const urls = bucket === 'solo'
    ? [
        `./models/solo/policy-solo-${cls}.bin`,
        `../seeds/data/solo/policy-solo-${cls}.bin`,
        `../seeds/data/${cls === 'spellsword' ? 'policy-net.json' : `policy-net-${cls}.json`}`,
      ]
    : [
        `./models/${bucket}/policy-4p-${cls}.bin`,
        `../seeds/data/v4-4p/${bucket}/policy-4p-${cls}.bin`,
      ];
  const res = await fetchFirstOk(urls);
  let meta, net;
  if (res.url && /\.json(\?|$)/i.test(res.url)) {
    meta = await res.json();
    net = NN.fromJSON(meta);
  } else {
    const ab = await res.arrayBuffer();
    const dec = NN.decodeBinary(wrapBinaryForDecode(ab), false);
    meta = dec.meta;
    net = NN.unpackFloat32(dec.meta, dec.buf);
  }
  const fOpts = P.featOpts(meta);
  const mode = meta.mode || 'quick';
  const table = gemDpsCritByClass[cls];
  const modelRef = bucket === 'solo' ? soloModelsByClass[cls] : modelsByClass[cls];
  const F = P.features(modelRef, table, mode, fOpts);
  const V = P.policyFn(net, F);
  const tempScale = (typeof meta.tempScale === 'number' && meta.tempScale > 0) ? meta.tempScale : 80;
  V.tempScale = tempScale;
  const entry = {
    F,
    V,
    policy: true,
    party: F.party,
    partyDim: F.partyDim,
    relative: !!fOpts.relative,
    usesQuick: mode === 'quick',
    tempScale,
  };
  netsByModeClass[bucket][cls] = entry;
  return entry;
}

function makeActor(entry, lambdaEarly) {
  return {
    kind: 'net',
    V: entry.V,
    earlyV: null,
    policy: true,
    logitScale: entry.tempScale,
    tempScale: entry.tempScale,
    party: entry.party,
    earlyParty: false,
    relative: entry.relative,
    usesQuick: entry.usesQuick,
    lambdaEarly,
    eps: 0,
  };
}

function xpForLevel(targetLv) {
  const lv = Math.max(1, Math.min(120, Math.round(targetLv || 45)));
  let lo = 0, hi = 60000;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (Ec.level(mid) < lv) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const CHEST_PICKUP_FIGHTS = [1, 2, 6, 10, 14, 18];
const RAINBOW_CAPE = 661;

function buildHumanState(model, h, levelOverride, noBreakables) {
  const b = model.start(20, { noBreakables: !!noBreakables });
  b.gems = {
    P: (h.gems && h.gems.P) || 'none',
    S: (h.gems && h.gems.S) || 'none',
    Sp: (h.gems && h.gems.Sp) || 'none',
    D: (h.gems && h.gems.D) || 'none',
  };
  // Reconstruct items + chest pickup timestamps (`at`) + Rainbow Cape (661) copies faithfully
  const rawItems = Array.isArray(h.items) ? h.items : [];
  const items = [];
  const at = [];
  let prevId = null;
  let prevAt = 0;
  for (let ci = 0; ci < rawItems.length; ci++) {
    const id = rawItems[ci];
    if (!Number.isInteger(id) || id <= 0) continue;
    const pickupFight = CHEST_PICKUP_FIGHTS[ci] ?? 18;
    items.push(id);
    at.push(pickupFight);
    if (id === RAINBOW_CAPE && prevId !== null) {
      // Rainbow Cape adds a working copy of the previous item inheriting its pickup fight
      items.push(prevId);
      at.push(prevAt);
    } else {
      prevId = id;
      prevAt = pickupFight;
    }
  }
  b.items = items;
  b.at = at;
  b.fights = Ec.FIGHTS.length;
  b.xp = xpForLevel(levelOverride != null ? levelOverride : (h.level || 45));
  b.gold = 40;
  b.regenBought = true;
  return b;
}

const FINAL_EVAL_RUNS = 16;

function evalSoloDps(model, build, T) {
  return model.value(build, null, T, { runs: FINAL_EVAL_RUNS });
}

async function runSoloComparison(req, onProgress) {
  const t0 = performance.now();
  const { run, humans, startGold = 20 } = req;
  const h = humans[0];
  const cls = h.cls;

  onProgress('Loading gem DPS tables…');
  await ensureGemDps();

  onProgress(`Loading ${cls} WASM engine…`);
  const soloModel = await ensureClassEngine(cls, true);

  onProgress(`Loading ${cls} Solo V3 policy…`);
  const entry = await ensurePolicyNet('solo', cls);
  const policy = P.greedyV(entry.V);

  onProgress(`Simulating Solo V3 model on Seed ${run.seed}…`);
  const EV = self.RNS_SIM.Run.events();
  const seen = [];
  let build = soloModel.start(startGold);
  const chestPicks = [];
  const shopActions = [];
  let boss1Build = null;

  for (let step = 0; step < EV.length; step++) {
    const e = EV[step];
    build = soloModel.arrive(build, e);
    const content = e.kind === 'chest' ? run.chests[e.i] : run.shops[e.i];
    seen.push({ kind: e.kind, i: e.i, content });
    const obs = { step, events: EV, seen, build, players: 1 };
    let choice;
    if (step === EV.length - 1 && e.kind === 'chest') {
      const opts = soloModel.options(build, e, content);
      let bestOpt = opts[0], bestVal = -Infinity;
      for (const c of opts) {
        const v = soloModel.value(soloModel.apply(build, e, content, c), null, 120, { runs: 4 });
        if (v > bestVal + 1e-9) { bestVal = v; bestOpt = c; }
      }
      choice = bestOpt;
    } else {
      choice = policy(obs, soloModel);
    }
    const prevLevels = build.levels || 0;
    build = soloModel.apply(build, e, content, choice);
    if (e.kind === 'chest') {
      const oi = content.items.indexOf(choice);
      chestPicks.push(oi >= 0 ? oi : 0);
      if (e.i === 2) boss1Build = build;
    } else {
      const levelsBought = (build.levels || 0) - prevLevels;
      shopActions.push({
        buy: Array.isArray(choice.buy) ? choice.buy.slice() : [],
        levels: levelsBought,
        goldAfter: build.gold,
      });
    }
  }

  const finalModelBuild = soloModel.toFinal(build);
  const modelLv = Ec.level(finalModelBuild.xp);
  const modelGold = finalModelBuild.gold;
  const rc = PA.areaConstraints(run.areas ? run.areas[1] : null, 1, 'lunar', 0.82);
  const finT = 120;
  const finReqDps = rc.finalReqDps;

  onProgress('Evaluating human & solo bot final builds (16-run average)…');
  const modelDps = evalSoloDps(soloModel, build, finT);
  const boss1Dps = boss1Build ? soloModel.value(boss1Build, null, rc.boss1T, { runs: 4 }) : null;

  const humanBuildActual = buildHumanState(soloModel, h, h.level || modelLv, false);
  const humanBuildEqLv = buildHumanState(soloModel, h, modelLv, false);
  const humanDpsActual = evalSoloDps(soloModel, humanBuildActual, finT);
  const humanDpsEqLv = evalSoloDps(soloModel, humanBuildEqLv, finT);

  const hTotal = Math.round(humanDpsActual);
  const hEqTotal = Math.round(humanDpsEqLv);
  const mTotal = Math.round(modelDps);

  const humanPlayers = [{
    seat: 0,
    cls,
    level: h.level || modelLv,
    levelDetected: h.level != null,
    maxDps: h.maxDps,
    simDps: hTotal,
    equalLevelSimDps: hEqTotal,
    soloDps: hTotal,
    auraLift: 0,
    equalLevelAuraLift: 0,
    gems: { ...humanBuildActual.gems },
    items: humanBuildActual.items.slice(),
  }];

  const modelPlayers = [{
    seat: 0,
    cls,
    level: modelLv,
    gold: modelGold,
    simDps: mTotal,
    soloDps: mTotal,
    auraLift: 0,
    gems: { ...build.gems },
    items: build.items.slice(),
  }];

  const steps = EV.map((ev, stepIdx) => {
    if (ev.kind === 'chest') {
      const ci = ev.i;
      const ch = run.chests[ci];
      const mPick = chestPicks[ci];
      const hItems = h.items || [];
      const offers = ch.items.map((id, oi) => ({
        id,
        offerIdx: oi,
        modelSeats: mPick === oi ? [0] : [],
        humanSeats: hItems[ci] === id ? [0] : [],
      }));
      const humanSkippedSeats = !hItems[ci] ? [0] : [];
      const agreed = hItems[ci] === ch.items[mPick] ? 1 : 0;
      return {
        kind: 'chest',
        stepIdx,
        chestIdx: ci,
        colour: R.COLOUR[ch.colour],
        offers,
        humanSkippedSeats,
        agreed,
        totalSeats: 1,
      };
    } else {
      const si = ev.i;
      const sh = run.shops[si];
      const act = shopActions[si];
      return {
        kind: 'shop',
        stepIdx,
        shopIdx: si,
        potions: sh.potions,
        gems: sh.gems,
        actions: [{
          seat: 0,
          cls,
          buy: act.buy,
          levels: act.levels,
          goldAfter: act.goldAfter,
        }],
      };
    }
  });

  return {
    seed: run.seed,
    mode: 'solo',
    isSolo: true,
    regenShop1: false,
    startGold,
    uptime: 0.82,
    bossPreset: 'kingdom',
    finalReqDps: Math.round(finReqDps),
    elapsedMs: Math.round(performance.now() - t0),
    humans: {
      partyDps: hTotal,
      equalLevelPartyDps: hEqTotal,
      clear0: hTotal >= finReqDps,
      maxDpsSum: h.maxDps || 0,
      players: humanPlayers,
    },
    model: {
      partyDps: mTotal,
      effPartyDps: mTotal,
      clear0: mTotal >= finReqDps,
      boss1Dps: boss1Dps != null ? Math.round(boss1Dps) : null,
      boss1Clear0: boss1Dps != null ? boss1Dps >= rc.boss1ReqDps : null,
      players: modelPlayers,
    },
    delta: {
      partyDps: mTotal - hTotal,
      partyPct: hTotal > 0 ? +(((mTotal / hTotal) - 1) * 100).toFixed(1) : 0,
      equalLevelPartyDps: mTotal - hEqTotal,
      equalLevelPartyPct: hEqTotal > 0 ? +(((mTotal / hEqTotal) - 1) * 100).toFixed(1) : 0,
    },
    steps,
  };
}

async function runComparison(req, onProgress) {
  if (req && Array.isArray(req.humans) && req.humans.length === 1) {
    return runSoloComparison(req, onProgress);
  }
  const t0 = performance.now();
  const { run, humans, mode = 'normal', startGold = 20 } = req;
  const comp = humans.map(h => h.cls);
  const uniqueClasses = [...new Set(comp)];
  const netBucket = mode === 'normal' ? 'normal' : 'carry';

  onProgress('Loading gem DPS tables…');
  await ensureGemDps();

  for (let i = 0; i < uniqueClasses.length; i++) {
    const cls = uniqueClasses[i];
    onProgress(`Loading ${cls} WASM engine (${i + 1}/${uniqueClasses.length})…`);
    await ensureClassEngine(cls, false);
  }
  for (let i = 0; i < uniqueClasses.length; i++) {
    const cls = uniqueClasses[i];
    onProgress(`Loading ${cls} ${netBucket === 'carry' ? '4P Carry' : '4P Normal'} policy (${i + 1}/${uniqueClasses.length})…`);
    await ensurePolicyNet(netBucket, cls);
  }

  const isCarry = mode !== 'normal';
  const isPubCarry = mode === 'carry-pub';
  const uptime = isCarry ? 0.75 : 0.82;
  const bossPreset = isCarry ? 'farrah' : 'kingdom';
  const noBreakables = isCarry;
  const coord = isPubCarry ? 0 : 1;
  const lambdaEarly = isCarry ? 5.0 : 1.0;
  const koWeights = isCarry ? [0.2, 0.45, 0.35] : [1.0, 0.0, 0.0];
  const koDeadFracs = isCarry ? [0.6667, 0.6667] : [0.75, 0.75];

  const compModels = comp.map(c => modelsByClass[c]);
  const baseActors = comp.map(c => makeActor(netsByModeClass[netBucket][c], lambdaEarly));
  const actors = isPubCarry
    ? baseActors.map((a, p) => (p === 0 || p === 1 ? a : { kind: 'pub', baseActor: a, eps: 0.25, noiseSd: 1.8 }))
    : baseActors;

  onProgress(`Simulating ${mode === 'normal' ? '4P Normal' : (isPubCarry ? '4P Carry (Pub)' : '4P Carry (Coordinated)')} model on Seed ${run.seed}…`);
  const playRes = PR.playParty(run, comp, actors, compModels, {
    mode: isCarry ? 'carry' : 'normal',
    carryMode: isCarry,
    coord,
    carryRisk: isCarry ? 1.0 : 0.0,
    noBreakables,
    focusFirst: isPubCarry,
    startGold,
    difficulty: 'lunar',
    uptime,
    bossPreset,
    focusIdx: 0,
    coCarryIdx: isPubCarry && comp.length >= 2 ? 1 : null,
    lambdaEarly,
    partyWeight: 1.0,
    carryWeight: 0.0,
    koWeights,
    koDeadFracs,
    exactFinal: true,
    finalOnly: true,
    includeBoss1: true,
    recordLog: true,
    skipZeroWeightKo: !isCarry,
    seed: run.seed,
  });

  const rc = playRes.checkpoints.constraints;
  const finT = rc.finalT;
  const finReqDps = rc.finalReqDps;
  const modelBoss1 = playRes.checkpoints.boss1 || null;
  const modelBuilds = playRes.builds;
  const runLog = playRes.runLog;

  onProgress('Evaluating human & bot final builds (16-run average)…');
  const exactEvalFn = (m, b, a, T, ev) => m.value(b, a, T, { ...(ev || {}), runs: FINAL_EVAL_RUNS });

  // Re-evaluate Model final builds at FINAL_EVAL_RUNS so both sides share identical variance-reduced precision
  const modelFin = PR.evalCheckpoint(comp, modelBuilds, compModels, {
    evalFn: exactEvalFn,
    fightsCount: Ec.FIGHTS.length,
    T: finT,
    reqDps: finReqDps,
    mode: isCarry ? 'carry' : 'normal',
    carryMode: isCarry,
    focusIdx: 0,
    coCarryIdx: isPubCarry && comp.length >= 2 ? 1 : null,
    noBreakables,
    weights: koWeights,
    koDeadFracs,
    skipZeroWeightKo: !isCarry,
    regenShop1: true,
  });

  // 1. Evaluate Humans at their exact screenshot levels
  const humanBuildsActual = humans.map((h, p) => buildHumanState(compModels[p], h, h.level || runLog.lv[p], noBreakables));
  const humanEvalActual = PR.evalCheckpoint(comp, humanBuildsActual, compModels, {
    evalFn: exactEvalFn,
    fightsCount: Ec.FIGHTS.length,
    T: finT,
    reqDps: finReqDps,
    mode: isCarry ? 'carry' : 'normal',
    carryMode: isCarry,
    focusIdx: 0,
    coCarryIdx: isPubCarry && comp.length >= 2 ? 1 : null,
    noBreakables,
    weights: koWeights,
    koDeadFracs,
    skipZeroWeightKo: !isCarry,
    regenShop1: true,
  });

  // 2. Evaluate Humans at Model-equalized levels (isolates item/gem decisions from level differences)
  const humanBuildsEqLv = humans.map((h, p) => buildHumanState(compModels[p], h, runLog.lv[p], noBreakables));
  const humanEvalEqLv = PR.evalCheckpoint(comp, humanBuildsEqLv, compModels, {
    evalFn: exactEvalFn,
    fightsCount: Ec.FIGHTS.length,
    T: finT,
    reqDps: finReqDps,
    mode: isCarry ? 'carry' : 'normal',
    carryMode: isCarry,
    focusIdx: 0,
    coCarryIdx: isPubCarry && comp.length >= 2 ? 1 : null,
    noBreakables,
    weights: koWeights,
    koDeadFracs,
    skipZeroWeightKo: !isCarry,
    regenShop1: true,
  });

  // Solo un-aura'd DPS for aura lift display
  const humanSolo = humanBuildsActual.map((b, p) => evalSoloDps(compModels[p], b, finT));
  const humanSoloEq = humanBuildsEqLv.map((b, p) => evalSoloDps(compModels[p], b, finT));
  const modelSolo = modelBuilds.map((b, p) => evalSoloDps(compModels[p], b, finT));

  // Build final player summaries
  const humanPlayers = humans.map((h, p) => {
    const sim = humanEvalActual.dps[p] || 0;
    const eqSim = humanEvalEqLv.dps[p] || 0;
    const solo = humanSolo[p] || 0;
    const eqSolo = humanSoloEq[p] || 0;
    return {
      seat: p,
      cls: h.cls,
      level: h.level || runLog.lv[p],
      levelDetected: h.level != null,
      maxDps: h.maxDps,
      simDps: Math.round(sim),
      equalLevelSimDps: Math.round(eqSim),
      soloDps: Math.round(solo),
      auraLift: Math.round(sim - solo),
      equalLevelAuraLift: Math.round(eqSim - eqSolo),
      gems: { ...humanBuildsActual[p].gems },
      items: humanBuildsActual[p].items.slice(),
    };
  });

  const modelPlayers = comp.map((cls, p) => {
    const b = modelBuilds[p];
    const sim = modelFin.dps[p] || 0;
    const solo = modelSolo[p] || 0;
    return {
      seat: p,
      cls,
      level: runLog.lv[p],
      gold: runLog.g[p],
      simDps: Math.round(sim),
      soloDps: Math.round(solo),
      auraLift: Math.round(sim - solo),
      gems: { ...b.gems },
      items: b.items.slice(),
    };
  });

  // Build 10-step comparison timeline (Chest 1, Chest 2, Shop 1, Chest 3, Shop 2, Chest 4, Shop 3, Chest 5, Shop 4, Chest 6)
  const EV = self.RNS_SIM.Run.events();
  const steps = EV.map((ev, stepIdx) => {
    if (ev.kind === 'chest') {
      const ci = ev.i;
      const ch = run.chests[ci];
      const modelPicksIdx = runLog.c[ci]; // [offerIdx for p0, ...]
      const offers = ch.items.map((id, oi) => {
        const modelSeats = [];
        for (let p = 0; p < comp.length; p++) if (modelPicksIdx[p] === oi) modelSeats.push(p);
        const humanSeats = [];
        for (let p = 0; p < humans.length; p++) {
          const hItems = humans[p].items || [];
          if (hItems[ci] === id) humanSeats.push(p);
        }
        return { id, offerIdx: oi, modelSeats, humanSeats };
      });
      // Track players who skipped this chest (or whose item from this chest was consumed/broken)
      const humanSkippedSeats = [];
      for (let p = 0; p < humans.length; p++) {
        const hItems = humans[p].items || [];
        if (!hItems[ci]) humanSkippedSeats.push(p);
      }
      // Count how many players agreed on exact item in this chest
      let agreed = 0;
      for (let p = 0; p < comp.length; p++) {
        const mId = ch.items[modelPicksIdx[p]];
        if (humans[p].items && humans[p].items[ci] === mId) agreed++;
      }
      return {
        kind: 'chest',
        stepIdx,
        chestIdx: ci,
        colour: R.COLOUR[ch.colour],
        offers,
        humanSkippedSeats,
        agreed,
        totalSeats: comp.length,
      };
    } else {
      const si = ev.i;
      const sh = run.shops[si];
      const actions = runLog.s[si].map((entry, p) => ({
        seat: p,
        cls: comp[p],
        buy: entry[0],
        levels: entry[1],
        goldAfter: entry[2],
      }));
      return {
        kind: 'shop',
        stepIdx,
        shopIdx: si,
        potions: sh.potions,
        gems: sh.gems,
        actions,
      };
    }
  });

  const hTotal = Math.round(humanEvalActual.partyDps);
  const hEqTotal = Math.round(humanEvalEqLv.partyDps);
  const mTotal = Math.round(modelFin.partyDps);

  return {
    seed: run.seed,
    mode,
    isSolo: false,
    regenShop1: true,
    startGold,
    uptime,
    bossPreset,
    finalReqDps: Math.round(finReqDps),
    elapsedMs: Math.round(performance.now() - t0),
    humans: {
      partyDps: hTotal,
      equalLevelPartyDps: hEqTotal,
      clear0: !!humanEvalActual.clear0,
      maxDpsSum: humans.reduce((s, h) => s + (h.maxDps || 0), 0),
      players: humanPlayers,
    },
    model: {
      partyDps: mTotal,
      effPartyDps: Math.round(modelFin.effParty ?? modelFin.partyDps),
      clear0: !!modelFin.clear0,
      boss1Dps: modelBoss1 ? Math.round(modelBoss1.partyDps) : null,
      boss1Clear0: modelBoss1 ? !!modelBoss1.clear0 : null,
      players: modelPlayers,
    },
    delta: {
      partyDps: mTotal - hTotal,
      partyPct: hTotal > 0 ? +(((mTotal / hTotal) - 1) * 100).toFixed(1) : 0,
      equalLevelPartyDps: mTotal - hEqTotal,
      equalLevelPartyPct: hEqTotal > 0 ? +(((mTotal / hEqTotal) - 1) * 100).toFixed(1) : 0,
    },
    steps,
  };
}

self.onmessage = async (e) => {
  const { id, type, payload } = e.data || {};
  if (type !== 'compare') return;
  try {
    const result = await runComparison(payload, (msg) => {
      self.postMessage({ id, type: 'progress', message: msg });
    });
    self.postMessage({ id, type: 'result', result });
  } catch (err) {
    self.postMessage({ id, type: 'error', error: err && err.message ? err.message : String(err) });
  }
};
