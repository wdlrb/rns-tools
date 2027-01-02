/* Rabbit and Steel — the Loot section of a calculator page, shared by every character's page (RNS_LOOT_UI in the browser).
   It shows the picked items with each one's share (the DPS lost without it), a search over all chest items, "Best item to add"
   (every item that can deal damage, tried on top of the build), and how loot is simulated. The page keeps the state and does the
   maths through the callbacks below; the section runs its trials in short chunks on the page's thread.

   RNS_LOOT_UI.mount({
     el,            element to fill (the section's inner wrapper)
     E,             the class engine (E.ITEMS: the item table, from the Rust loot rules in loot/)
     text,          RNS_ITEM_TEXT (loot/item-text.js): id -> [name, chest colour, set, text]
     items(),       the ids picked now;  setItems(ids): store them, save, re-run the page (the section re-renders itself)
     gold(), spent(), setGold(n), setSpent(n): gold carried and loot spent, which some items read
     movement(), setMovement(m): optional; the page's `opt.movement` (undefined for the engine's default: moving 85% of the
                    fight at the character's speed) and storing it (undefined, or { keepMoving: false } for standing still),
                    then save and re-run like setGold. With both, the section shows its "Keep moving" switch; the page
                    passes `movement` on to the engine with its other options and restores it with them.
     evalWith(ids), the selected build's result ({ dps, se, random }) with these items instead of the picked ones
     current(),     the selected build's result with the picked items (the page's latest evaluate)
     key(),         a string that changes whenever the build, settings or items change
     notes,         class-specific rules for "How loot is simulated" (HTML strings)
     works(id),     optional: true when the page's settings make an item that usually does nothing here work
                    (the Druid page standing far away: items marked `far`, Sniper's Eyeglasses). Items marked `moves`
                    (move-distance loot) work whenever "Keep moving" is on; the section sees to that itself.
     accent         CSS colour for gains and progress (defaults to the page's --lilac or --moon)
   }) -> { refresh() }: call after the page re-evaluates the selected build. */
(function (root) {
  'use strict';
  var CHEST = { opal: ['Opal', '#5a44e2'], sapphire: ['Sapphire', '#3a77f0'], ruby: ['Ruby', '#ff3d6d'], garnet: ['Garnet', '#ffa766'], emerald: ['Emerald', '#2bcea1'] };
  var NONE_PAGE = { 'the run model adds the copy': 'copies another item; not modelled on this page', 'gold or XP: counted by the run model': 'gold or XP only' };
  var CSS = '.lootsec .loot{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px;align-items:start;margin-top:14px}' +
    '.lootsec h3{font-family:"Pixelify Sans","Atkinson Hyperlegible",sans-serif;font-size:20px;margin:0 0 8px}' +
    '.lootsec .lootbar{display:flex;flex-wrap:wrap;gap:10px;align-items:end}.lootsec .lootbar .field{flex:1 1 180px}' +
    '.lootsec .ilist{list-style:none;margin:0;padding:0}.lootsec .ilist.hits{max-height:520px;overflow:auto;margin-top:8px}' +
    '.lootsec .irow{display:grid;grid-template-columns:44px minmax(0,1fr) auto;gap:2px 10px;padding:10px 0;border-top:1px solid var(--line);align-items:start}' +
    '.lootsec .irow:first-child{border-top:0}' +
    '.lootsec .iico{width:40px;height:40px;display:block;border-radius:8px;background-color:var(--bg2);background-repeat:no-repeat;margin:2px}' +
    '.lootsec .sugt .iico{display:inline-block;vertical-align:middle;margin-right:8px}' +
    '.lootsec .iname{font-weight:700}.lootsec .iset{color:var(--faint);font-size:13px;font-weight:400;margin-left:6px}' +
    '.lootsec .itext{font-size:14px;color:var(--mute)}.lootsec .inone{font-size:13px;color:var(--faint);font-style:italic}' +
    '.lootsec .igain{font-size:14px;color:var(--lootAccent)}' +
    '.lootsec .ibtn{appearance:none;border:1px solid var(--line);background:var(--bg2);color:var(--ink);border-radius:10px;min-width:44px;min-height:44px;font-size:15px;font-family:inherit;cursor:pointer;padding:0 10px}' +
    '.lootsec .ibtn:hover{border-color:var(--lootAccent)}.lootsec .ibtn:disabled{opacity:.45;cursor:default}' +
    '.lootsec .lprog{height:6px;background:var(--bg2);border-radius:3px;overflow:hidden;margin:8px 0}.lootsec .lprog i{display:block;height:100%;background:var(--lootAccent);width:0}' +
    '.lootsec table{border-collapse:collapse;width:100%;font-size:14px}.lootsec th,.lootsec td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}' +
    '.lootsec th{color:var(--mute);font-weight:400}.lootsec td.num,.lootsec th.num{text-align:right;font-variant-numeric:tabular-nums}' +
    '.lootsec .sugt .itext{display:block}.lootsec .lsettings{display:flex;flex-wrap:wrap;gap:10px;margin-top:12px}.lootsec .lsettings .field{flex:0 1 220px}' +
    '.lootsec .field label{display:block;font-size:14px;color:var(--mute)}' +
    '.lootsec .lcheck{display:flex;align-items:center;gap:10px;min-height:44px;margin-top:12px;font-size:15px;color:var(--ink);cursor:pointer}' +
    '.lootsec .lcheck input{width:22px;height:22px;margin:0;flex:none;accent-color:var(--lootAccent)}.lootsec .lhint{font-size:13px;color:var(--faint);margin:2px 0 0}' +
    '.lootsec .field input,.lootsec .field select{display:block;width:100%;margin-top:4px;min-height:44px;border-radius:10px;border:1px solid var(--line);background:var(--bg2);color:var(--ink);font-family:inherit;font-size:16px;padding:8px 10px}' +
    '.lootsec .lscroll{overflow-x:auto}.lootsec ul.lrules{padding-left:20px;margin:0}.lootsec ul.lrules li{margin:0 0 6px}' +
    '@media(max-width:980px){.lootsec .loot{grid-template-columns:minmax(0,1fr)}}' +
    '@media(max-width:640px){.lootsec .sugt thead{display:none}.lootsec .sugt tr{display:block;padding:8px 0;border-bottom:1px solid var(--line)}' +
    '.lootsec .sugt td{display:block;border:0;padding:2px 0;text-align:left}.lootsec .sugt td.num{text-align:left}}' +
    '@media(prefers-reduced-motion:no-preference){.lootsec .lprog i{transition:width .2s}}';
  var DEBUFFS = [
    ['Curse', '+10% damage taken', '5 s (9 s Darkmagic Blade, 10 s Opal Necklace)'], ['Bleed', '+20 to each hit and debuff tick', '5 s (10 s Bloody Bandage, Bloodhound Greatsword)'], ['Sap', '+20 to each hit and debuff tick', '99 s'],
    ['Poison', '40 a second (50 from Deathcap Tome, Spiderbite Bow, Poisonfrog Charm, Chemist\'s Coat)', '5 s (8 s Chemist\'s Coat, 99 s Poisonfrog Charm)'],
    ['Decay', '50 a second, 2 stacks per item, the second ending with the first; Compound Gloves stops rolling at 2', '10 s'], ['Spark', '20 a second (30 Shockwave Tome, 40 Raiju Crown)', '5 s'],
    ['Burn', 'the damage of the hit that applied it, Curse and Hex included, when it wears off', '3 s'], ['Ghostflame', '325 (400 Cursed Candlestaff), on landing and on wearing off', '5 s'],
    ['Freeze', '50, 100, 150 on the 1st to 3rd application, back to 50 once it wears off', '5 s'], ['Deep Freeze', '100, rising up to 600 over 6 applications', '20 s'],
    ['Paint', '70 when it wears off, then a random debuff', '5 s']
  ];
  var RULES = [
    'Buffs: Haste 5 s (8 s Chrome Shield, Clockwork Tome); Vanish, Counter, Blackstrike 3 s (Vanish 5 s from Shinobi Tabi); Smite 10 s; Elegy 8 s (5 s Purification Rod); Rabbitluck 5 s; Super 8 s; Ghost 3 s; Flow, Flash, Flash-Chr, Wavestrike, Quickdraw, Repeat 5 s; Dragonskin +40% for 10 s; Tranquility 3 s. A buff gained again keeps the later end; Redwhite Ribbon stacks multiplicatively (×1.5 per copy). Flash-Chr, Wavestrike and Tough Gauntlet apply to Primary, Secondary and Special (not Defensive). Items that fire by themselves every N s start the fight on that cooldown; Aquamarine Bracelet and Handmade Charm first fire about 1 s in (game code).',
    'A debuff isn\'t refreshed while it lasts. "Stackable" means from different items; Decay stacks twice from one. "Applies" is per hit. Debuffs land 125 ms after their hit (Freeze and Deep Freeze trigger debuff-applied hooks on every stack), and damage over time ticks on the fight\'s whole seconds (game code). Crescentmoon Dagger triggers on Secondary hit; Diamond Shield also counts as gaining invulnerability; Holy Greatsword deals its hit before Smite lands.',
    'Random buffs: Usagi Kamen, Desert Earrings, Butterfly Hairpin, Aquamarine Bracelet and Shield of Smiles draw from the Status Effects list, each buff lasting the item\'s own time (5 s, Aquamarine Bracelet 10 s, Shield of Smiles 8 s).',
    'Never hit: items that break on hits never break. Movement: by default you keep moving for 85% of the fight at the character\'s own speed (7.9 + 0.7 × its speed stat px per frame, 200 px per rabbitleap: 2.37 rabbitleaps a second at speed 0, 2.58 at +1), and move-distance (rabbitleap) items count that distance; standing-still items and abilities work as before, in the time you stand. With "Keep moving" off you never move and rabbitleap items do nothing. Bloodflower Brooch is modeled at 75% backstab uptime (3 of every 4 ability uses).',
    'Carried into debuffs: every buff, as into hits (game code). Burn takes none: it copies its hit.',
    'Stoneskin adds no damage. Cooldowns (game code): no 1 s floor; loot cooldowns run 0.1 s short; nothing fires again within its hidden cooldown (1 s for items that fire by themselves, 0.5 s for others); a reset lands 20 ms later, and only with more than 0.6 s left. Cooldown cuts shorten running cooldowns even on unresettable slots (only resets, Mermaid Scalemail and Seashell Shield are blocked). Haunted, Obsidian, Timespace and Darkglass base-damage overrides require positive base damage. Repeat resets your Special after each use (game data). Staff of Sorrow: every 30 s. Memory set "set to N s" is literal. Book of Cheats and Red Tanzaku do nothing.',
    'Rainbow Cape\'s copy isn\'t modelled.',
    'Loot adds rotation options, tried for every build: an ability first when its "when you use" loot is ready; when loot puts the choice on cooldown, waiting for it or taking another. Loot that ends on your Defensive adds "never use the Defensive"; Dark Wings adds "never repeat an ability".'
  ];
  function esc(v) { return String(v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(x, d) { d = d || 0; return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }); }

  function mount(c) {
    if (!document.getElementById('lootui-css')) {
      var st = document.createElement('style'); st.id = 'lootui-css'; st.textContent = CSS; document.head.appendChild(st);
    }
    var E = c.E, IT = c.text, el = c.el;
    var IDS = Object.keys(IT).map(Number).filter(function (id) { return E.ITEMS[id]; });
    var accent = c.accent || 'var(--lilac, var(--moon, #b49cff))';
    el.classList.add('lootsec');
    el.style.setProperty('--lootAccent', accent);
    el.innerHTML =
      '<h2>Loot</h2>' +
      '<p class="mute">Your items count everywhere on the page: the result, the timeline and the ranking. Each one\'s share is the DPS lost without it. The target is a dummy that never hits back, so items that need you to be hit do nothing; items that need you to move count while "Keep moving" is on; Bloodflower Brooch is modeled at 75% backstab uptime.</p>' +
      '<div class="loot"><div class="card"><h3 data-r="head">Your loot</h3><ul class="ilist" data-r="mine"></ul>' +
      '<p style="margin:12px 0 0"><button type="button" class="act" data-r="clear">Remove all loot</button></p>' +
      '<div class="lsettings"><div class="field"><label>Gold you carry<input data-r="gold" type="number" min="0" max="999" step="1"></label></div>' +
      '<div class="field"><label>Loot items spent<input data-r="spent" type="number" min="0" max="20" step="1"></label></div></div>' +
      (c.setMovement ? '<label class="lcheck"><input data-r="move" type="checkbox" checked> Keep moving (85% of the fight)</label>' +
        '<p class="lhint">Move-distance loot counts your rabbitleaps. Off: you stand still the whole fight.</p>' : '') + '</div>' +
      '<div class="card"><h3>Add an item</h3><div class="lootbar">' +
      '<div class="field"><label>Search name, set or effect<input data-r="q" type="search" autocomplete="off" placeholder="e.g. Curse, Haste, Ruins"></label></div>' +
      '<div class="field"><label>Chest colour<select data-r="qc"><option value="">Any colour</option>' +
      Object.keys(CHEST).map(function (k) { return '<option value="' + k + '">' + CHEST[k][0] + '</option>'; }).join('') + '</select></label></div></div>' +
      '<div class="faint" data-r="qcount" style="margin-top:8px"></div><ul class="ilist hits" data-r="hits" aria-label="Items"></ul></div></div>' +
      '<h3 style="margin-top:28px">Best item to add</h3><p class="mute">Tries each item on top of your build (a few seconds).</p>' +
      '<p><button type="button" class="act" data-r="suggest">Try every item with this build</button></p>' +
      '<div class="lprog" data-r="prog"><i></i></div><div class="faint" data-r="sstatus"></div>' +
      '<div class="lscroll"><table class="sugt" data-r="sugt"></table></div>' +
      '<details class="more"><summary>How loot is simulated</summary><div style="margin-top:10px">' +
      '<p class="mute">Item text: the wiki\'s Loot page via <a href="https://github.com/cronox123/RabbitAndSteel-WebTool">cronox123/RabbitAndSteel-WebTool</a>. Order (Damage Calculation page): base, +% (gem and loot % add up), flat, × buffs, × level, × Charge, + Bleed and Sap, × crit, × (1 + Curse). Debuffs: base × (1 + debuff %) + flat, × carried buffs, × level. Cooldowns and GCDs follow the System page.</p>' +
      '<div class="lscroll"><table data-r="stt"><thead><tr><th>Debuff</th><th>Strength</th><th>Lasts</th></tr></thead><tbody>' +
      DEBUFFS.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>'; }).join('') + '</tbody></table></div>' +
      '<ul class="lrules mute" style="margin-top:12px">' + (c.notes || []).concat(RULES).map(function (r) { return '<li>' + r + '</li>'; }).join('') + '</ul>' +
      '</div></details>';
    function $(r) { return el.querySelector('[data-r="' + r + '"]'); }
    // "Keep moving": on unless the page's movement option turns it off (the engine's default is on).
    function moving() { var m = c.movement ? c.movement() : null; return !(m && (m.keepMoving === false || m.moving === false)); }
    function noneTxt(id) {
      var it = E.ITEMS[id], n = it.none;
      if (n && (c.works && c.works(id) || it.moves && moving())) n = null;
      return n ? 'No damage here: ' + (NONE_PAGE[n] || n) + '.' : '';
    }
    // Item icons: one sprite sheet (loot/icons.png, make-icon-atlas.py), cell i = the i-th item id in numeric order, 20 per row, 64 px.
    // The icon's border is its chest colour.
    var ORDER = Object.keys(IT).map(Number).sort(function (a, b) { return a - b; });
    var SHEET = (/\/classes\/[^/]+\/[^/]+-dps\//.test(location.pathname) ? '../../../loot/' : /-dps\//.test(location.pathname) ? '../loot/' : '') + 'icons.png', COLS = 20, CELL = 40;
    var SHEET_W = COLS * CELL, SHEET_H = Math.ceil(ORDER.length / COLS) * CELL;
    function dot(id) {
      var ch = CHEST[IT[id][1]] || ['', '#888'], i = ORDER.indexOf(id);
      return '<span class="iico" role="img" aria-label="' + esc(IT[id][0]) + '" title="' + ch[0] + ' chest" style="box-shadow:0 0 0 2px ' + ch[1] +
        ';background-image:url(' + SHEET + ');background-size:' + SHEET_W + 'px ' + SHEET_H + 'px;background-position:-' + (i % COLS) * CELL + 'px -' + Math.floor(i / COLS) * CELL + 'px"></span>';
    }
    function head(id) { return dot(id) + '<div><span class="iname">' + esc(IT[id][0]) + '</span><span class="iset">' + esc(IT[id][2]) + ' set</span>'; }

    var shares = {}, sharesKey = '', sugg = null, work = 0, refreshed = false;
    // Runs fn over list in ~30 ms chunks; stops when a newer job starts.
    function chunked(list, fn, done, onChunk) {
      var my = ++work, i = 0;
      (function go() {
        if (my !== work) return;
        var t0 = performance.now();
        while (i < list.length && performance.now() - t0 < 30) fn(list[i++], i);
        if (onChunk) onChunk(i, list.length);
        if (i < list.length) setTimeout(go, 0); else done();
      })();
    }
    function computeShares() {
      var k = c.key(), items = c.items();
      if (k === sharesKey) return;
      sharesKey = k; shares = {};
      if (!items.length || sugg && !sugg.rows) return;
      chunked(items.filter(function (id) { return !noneTxt(id); }), function (id) {
        shares[id] = c.evalWith(items.filter(function (x) { return x !== id; }));
      }, function () { if (sharesKey === k) renderMine(true); });
    }
    function renderMine(noCompute) {
      var items = c.items(), n = items.length, full = c.current();
      $('head').textContent = n ? 'Your loot (' + n + ')' : 'Your loot';
      $('clear').hidden = !n;
      if (!n) { $('mine').innerHTML = '<li class="mute" style="padding:6px 0">No loot yet.</li>'; return; }
      if (!noCompute) computeShares();
      $('mine').innerHTML = items.map(function (id) {
        var sh = shares[id], none = noneTxt(id), gain = '<span class="faint">working out…</span>';
        if (none) gain = '<span class="inone">' + esc(none) + '</span>';
        else if (sh && full) {
          var d = full.dps - sh.dps, noisy = full.random || sh.random;
          gain = Math.abs(d) < 0.05 ? '<span class="faint">adds nothing here</span>' :
            (d > 0 ? 'adds <b>' + fmt(d, 1) + '</b> DPS' : 'costs <b>' + fmt(-d, 1) + '</b> DPS') + ' (' + (d > 0 ? '+' : '−') + fmt(Math.abs(100 * d / Math.max(1e-9, sh.dps)), 1) + '%)' +
            (noisy ? ' <span class="faint">±' + fmt(Math.hypot(full.se || 0, sh.se || 0), 1) + '</span>' : '');
        }
        return '<li class="irow">' + head(id) + '<div class="itext">' + esc(IT[id][3]) + '</div><div class="igain">' + gain + '</div></div>' +
          '<button type="button" class="ibtn" data-drop="' + id + '" aria-label="Remove ' + esc(IT[id][0]) + '">Remove</button></li>';
      }).join('');
    }
    function renderHits() {
      var q = $('q').value.trim().toLowerCase(), col = $('qc').value, items = c.items();
      var list = IDS.filter(function (id) { return (!col || IT[id][1] === col) && (!q || (IT[id][0] + ' ' + IT[id][2] + ' set ' + IT[id][3]).toLowerCase().indexOf(q) >= 0); });
      $('qcount').textContent = list.length === IDS.length ? 'All ' + IDS.length + ' chest items' : list.length + ' of ' + IDS.length + ' chest items';
      $('hits').innerHTML = list.map(function (id) {
        var have = items.indexOf(id) >= 0, none = noneTxt(id);
        return '<li class="irow">' + head(id) + '<div class="itext">' + esc(IT[id][3]) + '</div>' + (none ? '<div class="inone">' + esc(none) + '</div>' : '') + '</div>' +
          '<button type="button" class="ibtn" data-add="' + id + '"' + (have ? ' disabled' : '') + ' aria-label="Add ' + esc(IT[id][0]) + '">' + (have ? 'Added' : 'Add') + '</button></li>';
      }).join('') || '<li class="mute" style="padding:6px 0">No item matches.</li>';
    }
    function runSuggest() {
      var items = c.items(), k = c.key();
      var cands = IDS.filter(function (id) { return items.indexOf(id) < 0 && !noneTxt(id); });
      var base = c.current(), out = [];
      sugg = { k: k, base: base, rows: null };
      $('suggest').disabled = true; $('sugt').innerHTML = '';
      $('sstatus').textContent = 'Trying ' + cands.length + ' items…';
      chunked(cands, function (id) {
        var r = c.evalWith(items.concat(id));
        out.push({ id: id, dps: r.dps, se: r.se, random: r.random });
      }, function () {
        if (!sugg) return;
        sugg.rows = out.sort(function (a, b) { return b.dps - a.dps; });
        $('suggest').disabled = false;
        sharesKey = ''; renderSuggest(); renderMine();
      }, function (done, total) {
        $('prog').firstElementChild.style.width = (total ? 100 * done / total : 100) + '%';
        $('sstatus').textContent = 'Trying items: ' + done + ' of ' + total + '…';
      });
    }
    function renderSuggest() {
      if (!sugg) { $('sugt').innerHTML = ''; $('sstatus').textContent = ''; $('prog').firstElementChild.style.width = '0'; $('suggest').disabled = false; return; }
      if (!sugg.rows) return;
      var items = c.items(), base = sugg.base.dps, top = sugg.rows.slice(0, 15), lose = sugg.rows.filter(function (r) { return r.dps < base - 0.05; }).length;
      $('sstatus').textContent = 'From ' + fmt(base) + ' DPS. ' + sugg.rows.length + ' items tried' + (lose ? ', ' + lose + ' would lower it' : '') + '; ' +
        (IDS.length - items.length - sugg.rows.length) + ' with no damage here skipped.';
      $('sugt').innerHTML = '<thead><tr><th>#</th><th>Item</th><th>Effect</th><th class="num">DPS with it</th><th class="num">Gain</th><th></th></tr></thead><tbody>' +
        top.map(function (r, i) {
          return '<tr><td>' + (i + 1) + '</td><td>' + dot(r.id) + '<b>' + esc(IT[r.id][0]) + '</b> <span class="faint">' + esc(IT[r.id][2]) + '</span></td>' +
            '<td><span class="itext">' + esc(IT[r.id][3]) + '</span></td><td class="num"><b>' + fmt(r.dps) + '</b>' + (r.random ? ' <span class="faint">±' + fmt(r.se, 1) + '</span>' : '') + '</td>' +
            '<td class="num">' + (base > 0 ? (r.dps >= base ? '+' : '−') + fmt(Math.abs(100 * (r.dps / base - 1)), 1) + '%' : '—') + '</td>' +
            '<td><button type="button" class="ibtn" data-add="' + r.id + '"' + (items.indexOf(r.id) >= 0 ? ' disabled' : '') + ' aria-label="Add ' + esc(IT[r.id][0]) + '">Add</button></td></tr>';
        }).join('') + '</tbody>';
    }
    function changed(ids) { sugg = null; work++; sharesKey = ''; refreshed = false; c.setItems(ids); renderSuggest(); if (!refreshed) renderHits(); }
    $('q').addEventListener('input', renderHits); $('qc').addEventListener('change', renderHits);
    el.addEventListener('click', function (e) {
      var a = e.target.closest('[data-add]'), d = e.target.closest('[data-drop]'), items = c.items();
      if (a && !a.disabled) { var id = Number(a.dataset.add); if (items.indexOf(id) < 0) changed(items.concat(id)); }
      if (d) { var x = Number(d.dataset.drop); changed(items.filter(function (y) { return y !== x; })); }
    });
    $('clear').addEventListener('click', function () { changed([]); });
    $('suggest').addEventListener('click', runSuggest);
    var num = function (v, hi) { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.min(hi, Math.max(0, v)) : 0; };
    $('gold').value = c.gold(); $('spent').value = c.spent();
    $('gold').addEventListener('change', function () { var n = num($('gold').value, 999); $('gold').value = n; sugg = null; work++; renderSuggest(); c.setGold(n); });
    $('spent').addEventListener('change', function () { var n = num($('spent').value, 20); $('spent').value = n; sugg = null; work++; renderSuggest(); c.setSpent(n); });
    if ($('move')) {
      $('move').checked = moving();
      $('move').addEventListener('change', function () {
        sugg = null; work++; sharesKey = ''; refreshed = false; renderSuggest();
        c.setMovement($('move').checked ? undefined : { keepMoving: false });
        if (!refreshed) { renderMine(); renderHits(); }
      });
    }
    renderHits();
    return {
      refresh: function () {
        refreshed = true;
        $('gold').value = c.gold(); $('spent').value = c.spent();
        if ($('move')) $('move').checked = moving();
        if (sugg && sugg.k !== c.key()) { sugg = null; work++; renderSuggest(); }
        renderMine(); renderHits();
      }
    };
  }

  // ---- Shared beam-search rotation runner & formatter (used by all 14 calculator pages) ----
  function detectLoop(uses) {
    if (!uses || !uses.length) return { loop: [], label: 'Loop' };
    var slots = uses.map(function (u) { return u[1]; });
    if (slots.length <= 6) return { loop: slots.slice(), label: 'Loop' };

    var start = Math.min(slots.length - 4, Math.max(2, Math.floor(slots.length * 0.2)));
    var end = Math.max(start + 4, Math.floor(slots.length * 0.88));
    var mid = slots.slice(start, end);

    var bestPeriod = null;
    var singleCounts = [0, 0, 0, 0];
    for (var i = 0; i < mid.length; i++) if (mid[i] >= 0 && mid[i] < 4) singleCounts[mid[i]]++;
    var topSingleSlot = 0;
    for (var s = 1; s < 4; s++) if (singleCounts[s] > singleCounts[topSingleSlot]) topSingleSlot = s;
    var singleScore = singleCounts[topSingleSlot] / mid.length;
    if (singleScore >= 0.72) {
      bestPeriod = { loop: [topSingleSlot], score: singleScore, label: 'Loop' };
    }

    var maxLen = Math.min(12, Math.floor(mid.length / 2));
    for (var len = 2; len <= maxLen; len++) {
      var counts = new Map();
      var mask = (1 << (len * 2)) - 1;
      var code = 0;
      for (var i2 = 0; i2 < mid.length; i2++) {
        code = ((code << 2) | (mid[i2] & 3)) & mask;
        if (i2 + 1 >= len) counts.set(code, (counts.get(code) || 0) + 1);
      }
      var topKey = -1, topCount = 0;
      counts.forEach(function (c, k) {
        if (c > topCount) { topCount = c; topKey = k; }
      });
      if (topKey < 0) continue;
      var pat = new Array(len);
      for (var j = len - 1; j >= 0; j--) pat[j] = (topKey >> ((len - 1 - j) * 2)) & 3;
      var primitive = true;
      for (var d = 1; d <= len / 2; d++) {
        if (len % d === 0) {
          var repeats = true;
          for (var idx = 0; idx < len; idx++) if (pat[idx] !== pat[idx % d]) { repeats = false; break; }
          if (repeats) { primitive = false; break; }
        }
      }
      if (!primitive) continue;

      var bestAlign = 0;
      for (var off = 0; off < len; off++) {
        var match = 0;
        for (var i3 = 0; i3 < mid.length; i3++) if (mid[i3] === pat[(i3 + off) % len]) match++;
        if (match > bestAlign) bestAlign = match;
      }
      var score = bestAlign / mid.length;
      if (score >= 0.72 && (!bestPeriod || score > bestPeriod.score + 0.04)) {
        bestPeriod = { loop: pat, score: score, label: 'Loop' };
      }
    }
    if (bestPeriod) return { loop: bestPeriod.loop, label: bestPeriod.label };

    var motifLen = Math.min(12, mid.length);
    var midCounts = [0, 0, 0, 0];
    for (var i4 = 0; i4 < mid.length; i4++) if (mid[i4] >= 0 && mid[i4] < 4) midCounts[mid[i4]]++;
    var midTotal = mid.length || 1;
    var subCounts = new Map();
    var subLen = Math.min(4, motifLen);
    var subMask = (1 << (subLen * 2)) - 1;
    var subCodes = new Int32Array(Math.max(0, mid.length - subLen + 1));
    var subCode = 0;
    for (var i5 = 0; i5 < mid.length; i5++) {
      subCode = ((subCode << 2) | (mid[i5] & 3)) & subMask;
      if (i5 + 1 >= subLen) {
        var sidx = i5 + 1 - subLen;
        subCodes[sidx] = subCode;
        subCounts.set(subCode, (subCounts.get(subCode) || 0) + 1);
      }
    }
    var bestStart = 0, bestScore = -Infinity;
    for (var i6 = 0; i6 <= mid.length - motifLen; i6++) {
      var winCounts = [0, 0, 0, 0];
      for (var j2 = 0; j2 < motifLen; j2++) {
        var sl = mid[i6 + j2];
        if (sl >= 0 && sl < 4) winCounts[sl]++;
      }
      var l1 = 0;
      for (var s2 = 0; s2 < 4; s2++) l1 += Math.abs(winCounts[s2] / motifLen - midCounts[s2] / midTotal);
      var motifHits = 0;
      for (var j3 = 0; j3 <= motifLen - subLen; j3++) motifHits += subCounts.get(subCodes[i6 + j3]) || 0;
      var sc = motifHits / Math.max(1, motifLen - subLen + 1) - l1 * 3;
      if (sc > bestScore) { bestScore = sc; bestStart = i6; }
    }
    return { loop: mid.slice(bestStart, bestStart + motifLen), label: 'Core' };
  }

  function compressSlots(slots, names) {
    if (!slots || !slots.length) return '—';
    var parts = [];
    for (var i = 0; i < slots.length; ) {
      var s = slots[i], n = 1;
      while (i + n < slots.length && slots[i + n] === s) n++;
      var label = esc(names[s] || ('Slot ' + s));
      parts.push(n > 1 ? label + ' ×' + n : label);
      i += n;
    }
    return parts.join(' → ');
  }

  function formatRotation(res, opts) {
    opts = opts || {};
    var names = (opts.slots || []).map(function (s) { return typeof s === 'string' ? s : (s.ab || s.name || s.k); });
    if (names.length < 4) names = ['Primary', 'Secondary', 'Special', 'Defensive'];
    var uses = Array.isArray(res && res.uses) ? res.uses : [];
    var width = opts.width || 24;
    var dur = res && res.duration ? Math.round(res.duration) : (opts.duration || 120);
    if (!uses.length) {
      return ['No ability uses in the ' + dur + ' s beam search.'];
    }
    var opener = uses.slice(0, 12).map(function (u) { return u[1]; });
    var det = detectLoop(uses);
    var out = [];
    out.push('<b>Opener:</b> ' + compressSlots(opener, names) + (uses.length > opener.length ? ' → …' : ''));
    if (det.loop.length) {
      out.push('<b>' + (det.label === 'Loop' ? 'Steady-state loop' : 'Core sequence') + ':</b> ' + compressSlots(det.loop, names));
    }
    var gainPct = res.rulesDps > 0 ? (res.dps / res.rulesDps - 1) * 100 : 0;
    var vsRules = '';
    if (res.rulesDps > 0) {
      if (gainPct >= 0.05) vsRules = ' (+' + fmt(gainPct, 1) + '% vs rules ' + fmt(res.rulesDps, 1) + ')';
      else if (gainPct <= -0.05) vsRules = ' (−' + fmt(-gainPct, 1) + '% vs rules ' + fmt(res.rulesDps, 1) + ')';
      else vsRules = ' (matches rules)';
    }
    var note = '<b>Beam search</b> (width ' + width + ', ' + dur + ' s' + (opts.random ? ', procs off' : '') + '): <b>' + fmt(res.dps, 1) + '</b> DPS' + vsRules;
    if (opts.random && opts.evalRuns) {
      note += ' · headline averages ' + opts.evalRuns + ' runs with procs on.';
    } else {
      note += '.';
    }
    out.push(note);
    return out;
  }

  function timelineNote(res, opts) {
    opts = opts || {};
    var width = opts.width || 24;
    var dur = res && res.duration ? Math.round(res.duration) : (opts.duration || 120);
    var win = Math.min(opts.win || 30, dur);
    return 'Beam-searched rotation (width ' + width + ', first ' + win + ' s of ' + dur + ' s fight' +
      (opts.random ? '; procs off' + (opts.evalRuns ? ' — headline averages ' + opts.evalRuns + ' runs' : '') : '') +
      '). Hover a block for details.';
  }

  function createRunner(cfg) {
    var E = cfg.E;
    var globalName = cfg.globalName;
    var width = cfg.width || 24;
    var maxT = cfg.maxT || 120;
    var engineUrl = cfg.engineUrl || (typeof location !== 'undefined' ? new URL('engine.js', location.href).href : '');
    var cache = new Map();
    var MAX_CACHE = 200;
    var jobId = 0;
    var worker = null;
    var useWorker = typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && !!engineUrl && !!globalName &&
      (typeof location === 'undefined' || location.protocol !== 'file:');
    var inFlight = null;
    var queued = null;

    function putCache(k, v) {
      if (cache.size >= MAX_CACHE) {
        var first = cache.keys().next().value;
        cache.delete(first);
      }
      cache.set(k, v);
    }

    function runFallback(req) {
      setTimeout(function () {
        if (req.id !== jobId) return;
        var res;
        try {
          res = E.beam(req.gems, req.opt, width, true);
          putCache(req.key, res);
        } catch (err) {
          if (req.id === jobId) req.onDone(null, req.opt, err);
          return;
        }
        if (req.id === jobId) req.onDone(res, req.opt);
      }, 0);
    }

    function ensureWorker() {
      if (worker) return worker;
      try {
        var src = 'importScripts(' + JSON.stringify(engineUrl) + ');' +
          'var E = self[' + JSON.stringify(globalName) + '];' +
          'self.onmessage = function (ev) {' +
          '  var d = ev.data;' +
          '  try { self.postMessage({ id: d.id, res: E.beam(d.gems, d.opt, d.width, true) }); }' +
          '  catch (err) { self.postMessage({ id: d.id, err: String(err && err.message || err) }); }' +
          '};';
        var blobUrl = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
        worker = new Worker(blobUrl);
        URL.revokeObjectURL(blobUrl);
        worker.onmessage = function (ev) {
          var d = ev.data || {};
          var req = inFlight;
          inFlight = null;
          if (req && d.res) putCache(req.key, d.res);
          try {
            if (req && req.id === jobId) {
              req.onDone(d.res || null, req.opt, d.err || null);
            }
          } finally {
            if (queued) {
              var next = queued;
              queued = null;
              if (next.id === jobId) dispatchWorker(next);
            }
          }
        };
        worker.onerror = function () {
          useWorker = false;
          try { worker.terminate(); } catch (_) {}
          worker = null;
          var retry = queued || inFlight;
          inFlight = null;
          queued = null;
          if (retry && retry.id === jobId) runFallback(retry);
        };
        return worker;
      } catch (_) {
        useWorker = false;
        worker = null;
        return null;
      }
    }

    function dispatchWorker(req) {
      if (inFlight) {
        queued = req;
        return;
      }
      var w = ensureWorker();
      if (!w) {
        runFallback(req);
        return;
      }
      inFlight = req;
      w.postMessage({ id: req.id, gems: req.gems, opt: req.opt, width: width });
    }

    return {
      width: width,
      maxT: maxT,
      run: function (gems, opt, onDone, onPending) {
        var beamOpt = Object.assign({}, opt, { T: Math.min(opt.T, maxT) });
        if (opt.items) beamOpt.items = opt.items.slice();
        var gCopy = Object.assign({}, gems);
        var key = JSON.stringify([gCopy, beamOpt, width]);
        var myId = ++jobId;
        if (cache.has(key)) {
          queued = null;
          onDone(cache.get(key), beamOpt);
          return;
        }
        if (onPending) onPending(beamOpt);
        var req = { id: myId, key: key, gems: gCopy, opt: beamOpt, onDone: onDone };
        if (useWorker) dispatchWorker(req);
        else runFallback(req);
      }
    };
  }

  root.RNS_LOOT_UI = {
    mount: mount,
    beam: {
      detectLoop: detectLoop,
      compressSlots: compressSlots,
      formatRotation: formatRotation,
      timelineNote: timelineNote,
      createRunner: createRunner
    }
  };
})(this);

