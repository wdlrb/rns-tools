/* Ranking worker for the Spellsword calculator: evaluates builds off the main thread.
   Messages in:  { job, kind: 'eval', items: [{ i, g, loot? }], opt }  (loot: item ids in place of opt.items)  or  { job, kind: 'refine', items: [{ i, g, policy }], opt, runs }
   Messages out: { job, kind, results: [{ i, dps, se, policy, random, ... }] } */
importScripts('engine.js'); // the engine, loot included (WebAssembly built from spellsword_solver/)
var E = self.RNS_SPELLSWORD;
onmessage = function (e) {
  var m = e.data, out = [];
  m.items.forEach(function (x) {
    var o = x.loot ? Object.assign({}, m.opt, { items: x.loot }) : m.opt;
    if (m.kind === 'refine') {
      var r = E.average(x.g, o, x.policy, m.runs), d = r.derived;
      out.push({
        i: x.i, dps: r.dps, se: r.se, runs: r.runs, random: r.random,
        dmg: r.dmg, casts: r.casts,
        derived: d ? { luck: d.luck, crit: d.crit, critOn: d.critOn, critEV: d.critEV, procsOff: d.procsOff, level: d.level } : d,
        touched: r.touched, policy: x.policy, dsShare: r.dsShare, buffDmg: r.buffDmg, hexDmg: r.hexDmg
      });
    } else {
      var r = E.evaluate(x.g, o);
      out.push({ i: x.i, dps: r.dps, se: r.se, policy: r.policy, random: r.random });
    }
  });
  postMessage({ job: m.job, kind: m.kind, results: out });
};
