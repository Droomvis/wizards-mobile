/* shared/game-sim.js — simulator: veel partijen zonder scherm (ROADMAP 2.6, 2026-12-06).
   ==========================================================================================
   Speelt volledige partijen met de echte engine (game-engine.js) op een arena-state in het geheugen; elke speler wordt
   bestuurd door de bot (shared/bot-player.js: "goldfish"/"attacker") of de AI (shared/ai-player.js: "ai", indien geladen).
   Gebruikt door tools/sim/simulate.js (node) en het simulatiepaneel in arena.html (browser). Getest in tests-sim.js.

   Laden NA card-data, game-rules, game-mechanics, game-stats, game-engine, test-cards en bot-player (en eventueel ai-player).

   Kern:
     simPlayGame(opts)          een partij; opts = { qty: [q0, q1], startStats: [st0, st1], modes: [m0, m1], names, findCard,
                                starter (0/1), settings, maxSteps, maxTurns, keepLog }
     simRunMany(opts, n, { seed, alternateStarter, onProgress })   n partijen (starter wisselt standaard af)
     simSummarize(games)        samenvatting: winst, beurten, schade per eigen beurt, fouten, overgeslagen effecten, ...
     simReportText(summary, opts), simGamesCsv(games)
   Willekeur: simRunMany met een seed vervangt Math.random tijdens de run door een vaste reeks (en zet hem daarna terug),
   zodat een simulatie herhaalbaar is. */

// De standaardinstellingen van een nieuwe partij (zelfde bron als freshArenaSettings in arena.html).
const DEFAULT_ARENA_SETTINGS = { autoPayCost: true, enforceCastLegality: true, resolveEnabled: true, hideOpponentHand: true,
  freeActionSpending: true, turnRedux: true, resolveEffects: true, shieldEffects: true, burdenDiscardStack: true, discardEffects: true,
  restEffects: true, inflictEffects: true, directEffects: true, turnEffects: true, playedEffects: true, abilityEffects: true,
  enterPlayEffects: true, cardEffects: true, reactiveEffects: true, consultEffects: true, staticEffects: true };

// Regelprofielen (ROADMAP 1.4, 2026-12-06). "Volledige regels" = alle automatisering aan (= een nieuwe partij). "Handmatig" =
// de spelers doen alles zelf: geen automatische kosten, legaliteit of effecten; wel de beurtstructuur (END TURN = Rest),
// de Resolve-knoppen, vrij acties spenderen en de verborgen hand van de tegenstander. Alles daartussen = "Aangepast".
const MANUAL_KEEP_ON = ["resolveEnabled", "hideOpponentHand", "freeActionSpending", "turnRedux"];
const RULE_PROFILES = {
  full: { label: "Volledige regels", settings: Object.assign({}, DEFAULT_ARENA_SETTINGS) },
  manual: { label: "Handmatig", settings: Object.keys(DEFAULT_ARENA_SETTINGS).reduce((o, k) => { o[k] = MANUAL_KEEP_ON.includes(k); return o; }, {}) }
};
// Welk profiel hoort bij deze instellingen? "full" | "manual" | "custom". Ontbrekende sleutels tellen als uit
// (zoals ensureArenaSettings ze aanvult; staticEffects ontbrekend = aan).
function arenaRuleProfile(settings){
  const s = settings || {};
  const val = (k) => s[k] === undefined ? (k === "staticEffects") : !!s[k];
  for (const key of ["full", "manual"]){
    const want = RULE_PROFILES[key].settings;
    if (Object.keys(want).every(k => val(k) === want[k])) return key;
  }
  return "custom";
}
// Zet een profiel op een instellingen-object (in place) en geeft het terug. Onbekend profiel = niets.
function applyArenaRuleProfile(settings, key){
  const prof = RULE_PROFILES[key];
  if (!prof || !settings) return settings;
  Object.assign(settings, prof.settings);
  return settings;
}

const SIM_MODES = ["goldfish", "attacker", "ai"];
const SIM_DEFAULT_MAX_STEPS = 8000;
const SIM_DEFAULT_MAX_TURNS = 150;
const SIM_STALL_TURNS = 40; // zoveel beurten zonder één gebanishte kaart = patstelling (onbeslist)

// Kleine, snelle, herhaalbare toevalsgenerator (mulberry32).
function simRng(seed){
  let a = (parseInt(seed, 10) || 1) >>> 0;
  return function(){
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deck-tekst "test-bolt:20, test-brute:10" -> { "test-bolt": 20, "test-brute": 10 }. Een id zonder aantal telt 1.
function simParseDeckSpec(text){
  const qty = {};
  String(text || "").split(/[,;\n]+/).map(x => x.trim()).filter(Boolean).forEach(part => {
    const m = part.match(/^(.+?)\s*[:x×*]\s*(\d+)$/i) || part.match(/^(\d+)\s*[x×*]\s*(.+)$/i);
    let id, n;
    if (m && /^\d+$/.test(m[1])){ n = parseInt(m[1], 10); id = m[2].trim(); }
    else if (m){ id = m[1].trim(); n = parseInt(m[2], 10); }
    else { id = part; n = 1; }
    if (id && n > 0) qty[id] = (qty[id] || 0) + n;
  });
  return qty;
}

function simParseStats(text){
  const m = String(text || "").match(/^\s*(\d+)\s*[\/,-]\s*(\d+)\s*[\/,-]\s*(\d+)\s*$/);
  return m ? { body: parseInt(m[1], 10), mind: parseInt(m[2], 10), soul: parseInt(m[3], 10) } : null;
}

function simBuildPlayer(name, qty, st, findCard){
  let uidN = 0;
  const p = { name, deck: [], hand: [], inPlayBody: [], inPlayMind: [], inPlaySoul: [], discard: [], banished: [],
    counters: { actions: 0, spite: 0, bodyShield: 0, mindShield: 0, soulShield: 0, bodyStat: 0, mindStat: 0, soulStat: 0 }, avatar: null };
  if (typeof applyWizardDeckEffects === "function") qty = applyWizardDeckEffects(qty, findCard).qty;
  Object.entries(qty || {}).forEach(([cardId, n]) => {
    for (let i = 0; i < (n || 0); i++){
      const ci = { instanceId: name.replace(/\W/g, "") + "_" + (++uidN) + "_" + Math.floor(Math.random() * 1e9).toString(36), cardId, tapped: false, counters: freshCounters() };
      const card = findCard(cardId);
      (card && card.type === "Destiny" ? p.hand : p.deck).push(ci);
    }
  });
  shuffleArray(p.deck);
  if (st){
    const c = p.counters;
    c.bodyStat = st.body; c.mindStat = st.mind; c.soulStat = st.soul;
    c.actions = st.body; c.bodyShield = st.body; c.mindShield = st.mind; c.soulShield = st.soul; c.spite = st.soul;
  }
  return p;
}

// Een nieuwe arena-state + engine in het geheugen (zoals startArena in solo-modus).
function simNewGame(opts){
  const findCard = opts.findCard;
  const names = opts.names || ["Speler 1", "Speler 2"];
  const st = opts.startStats || [null, null];
  const arena = {
    schemaVersion: 5, phase: "board", revision: 1, guestEpoch: 0,
    players: [simBuildPlayer(names[0], opts.qty[0], st[0], findCard), simBuildPlayer(names[1], opts.qty[1], st[1], findCard)],
    stack: [], log: [], chat: [], settings: Object.assign({}, DEFAULT_ARENA_SETTINGS, opts.settings || {}),
    turn: null, turnCount: 0, stats: (typeof freshStats === "function") ? freshStats() : null,
    meta: { decks: opts.deckLabels || ["", ""], startStats: st, botMode: "" },
    readyCheck: { starterIdx: opts.starter === 1 ? 1 : 0, ready: [false, false] }
  };
  const engine = createGameEngine({ getArena: () => arena, findCard, ensureSettings(){}, save(){}, render(){} });
  return { arena, engine };
}

// De volgende stap voor een speler volgens zijn modus (null = wachten).
function simDecide(arena, engine, pi, mode, findCard){
  if (mode === "ai" && typeof decideAiStep === "function") return decideAiStep({ arena, engine, playerIdx: pi, findCard });
  return decideBotStep({ arena, botIdx: pi, mode: mode === "ai" ? "attacker" : mode, findCard,
    canCast: (ci) => { const r = engine.checkCast(pi, ci); return !!(r && r.ok); },
    castOptions: (ci) => engine.legalActions(pi).filter(a => a.kind === "cast" && a.instanceId === ci.instanceId) });
}

function simPlayGame(opts){
  const maxSteps = opts.maxSteps || SIM_DEFAULT_MAX_STEPS, maxTurns = opts.maxTurns || SIM_DEFAULT_MAX_TURNS;
  const result = { starter: opts.starter === 1 ? 1 : 0, winnerIdx: null, turnCount: 0, steps: 0, refused: 0, timeout: false,
    error: null, skips: {}, refusals: {}, summary: null, reason: "" };
  let game;
  try {
    game = simNewGame(opts);
    const { arena, engine } = game;
    const modes = opts.modes || ["attacker", "goldfish"];
    let lastLog = 0, idle = 0, lastBanished = 0, progressTurn = 0;
    const stall = opts.stallTurns || SIM_STALL_TURNS;
    while (!arena.gameOver){
      if (result.steps >= maxSteps || (arena.turnCount || 0) > maxTurns){ result.timeout = true; break; }
      const banishedNow = arena.players[0].banished.length + arena.players[1].banished.length;
      if (banishedNow !== lastBanished){ lastBanished = banishedNow; progressTurn = arena.turnCount || 0; }
      if ((arena.turnCount || 0) - progressTurn > stall){ result.timeout = true; result.reason = `geen voortgang (${stall} beurten zonder gebanishte kaart)`; break; }
      let acted = false;
      for (const pi of [0, 1]){
        const step = simDecide(arena, engine, pi, modes[pi], opts.findCard);
        if (!step) continue;
        const r = engine.performAction(null, pi, step);
        if (!r || r.ok === false){
          result.refused++; idle++;
          const card = step.instanceId ? (() => { const all = [].concat(...["hand", "inPlayBody", "inPlayMind", "inPlaySoul"].map(z => arena.players[pi][z] || [])); const ci = all.find(c => c.instanceId === step.instanceId); return ci ? opts.findCard(ci.cardId) : null; })() : null;
          const key = `${step.kind}${card ? " " + (card.name || "?") : ""}: ${(r && (r.reason || r.title)) || "geweigerd zonder reden"}`.replace(/\d+/g, "#").slice(0, 140);
          result.refusals[key] = (result.refusals[key] || 0) + 1;
        } else idle = 0;
        result.steps++;
        acted = true;
        break;
      }
      // Overgeslagen effecten tellen (logregels van het type "...-skip"), per soort.
      for (; lastLog < arena.log.length; lastLog++){
        const l = arena.log[lastLog];
        if (l && typeof l.type === "string" && /skip$/.test(l.type)){
          const key = l.type + ": " + String(l.text || "").replace(/\d+/g, "#").slice(0, 110);
          result.skips[key] = (result.skips[key] || 0) + 1;
        }
      }
      if (!acted || idle > 50){ result.timeout = true; result.reason = acted ? "steeds geweigerde zetten" : "niemand kan nog iets doen"; break; }
    }
    if (arena.gameOver){ result.winnerIdx = arena.gameOver.winnerIdx; result.reason = arena.gameOver.reason || ""; }
    else if (result.timeout && !result.reason) result.reason = "limiet bereikt (" + maxTurns + " beurten of " + maxSteps + " stappen)";
    result.turnCount = arena.turnCount || 0;
    result.summary = (typeof statsSummary === "function" && arena.stats) ? statsSummary(arena) : null;
    if (opts.keepLog) result.log = arena.log.map(l => l.text);
  } catch (e){
    result.error = { message: String(e && e.message || e), stack: String(e && e.stack || "").split("\n").slice(0, 6).join("\n"),
      lastLog: game ? game.arena.log.slice(-6).map(l => l.text) : [] };
    result.turnCount = game ? (game.arena.turnCount || 0) : 0;
  }
  return result;
}

// n partijen. options = { seed, alternateStarter (standaard true), onProgress(i, n) }.
function simRunMany(opts, n, options){
  options = options || {};
  const games = [];
  const realRandom = Math.random;
  if (options.seed !== undefined && options.seed !== null && options.seed !== "") Math.random = simRng(options.seed);
  try {
    for (let i = 0; i < n; i++){
      const starter = options.alternateStarter === false ? (opts.starter === 1 ? 1 : 0) : (i % 2);
      games.push(simPlayGame(Object.assign({}, opts, { starter })));
      if (options.onProgress) options.onProgress(i + 1, n);
    }
  } finally {
    Math.random = realRandom;
  }
  return games;
}

function simMedian(arr){
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const simRound = (x, d) => { const f = Math.pow(10, d === undefined ? 1 : d); return Math.round(x * f) / f; };

function simSummarize(games){
  const done = games.filter(g => g.winnerIdx === 0 || g.winnerIdx === 1);
  const turns = done.map(g => g.turnCount);
  const sum = { n: games.length, finished: done.length, wins: [0, 0], winsAsStarter: [0, 0], gamesAsStarter: [0, 0],
    timeouts: games.filter(g => g.timeout).length, errors: games.filter(g => g.error).length,
    refused: games.reduce((a, g) => a + g.refused, 0),
    turns: { avg: turns.length ? simRound(turns.reduce((a, b) => a + b, 0) / turns.length) : 0, median: simMedian(turns),
      min: turns.length ? Math.min(...turns) : 0, max: turns.length ? Math.max(...turns) : 0 },
    dealtPerOwnTurn: [0, 0], dealtByType: [{ body: 0, mind: 0, soul: 0 }, { body: 0, mind: 0, soul: 0 }], casts: [0, 0], attacks: [0, 0],
    skips: {}, refusals: {}, errorList: [] };
  games.forEach(g => {
    sum.gamesAsStarter[g.starter]++;
    if (g.winnerIdx === 0 || g.winnerIdx === 1){
      sum.wins[g.winnerIdx]++;
      if (g.winnerIdx === g.starter) sum.winsAsStarter[g.starter]++;
    }
    if (g.summary) [0, 1].forEach(pi => {
      sum.dealtPerOwnTurn[pi] += g.summary[pi].dealtPerOwnTurn;
      ["body", "mind", "soul"].forEach(t => { sum.dealtByType[pi][t] += g.summary[pi].dealt[t]; });
      sum.casts[pi] += g.summary[pi].casts; sum.attacks[pi] += g.summary[pi].attacks;
    });
    Object.entries(g.skips || {}).forEach(([k, v]) => { sum.skips[k] = (sum.skips[k] || 0) + v; });
    Object.entries(g.refusals || {}).forEach(([k, v]) => { sum.refusals[k] = (sum.refusals[k] || 0) + v; });
    if (g.error && sum.errorList.length < 10) sum.errorList.push(g.error);
  });
  const withSummary = games.filter(g => g.summary).length || 1;
  sum.dealtPerOwnTurn = sum.dealtPerOwnTurn.map(x => simRound(x / withSummary));
  sum.casts = sum.casts.map(x => simRound(x / withSummary)); sum.attacks = sum.attacks.map(x => simRound(x / withSummary));
  sum.winPct = sum.wins.map(w => sum.n ? simRound(100 * w / sum.n) : 0);
  sum.turnHistogram = {};
  turns.forEach(t => { sum.turnHistogram[t] = (sum.turnHistogram[t] || 0) + 1; });
  return sum;
}

// Leesbaar rapport (platte tekst, Nederlands). opts = { names, deckLabels, modes, startStats, seed }.
function simReportText(s, opts){
  opts = opts || {};
  const names = opts.names || ["Speler 1", "Speler 2"];
  const st = (x) => x ? `${x.body}/${x.mind}/${x.soul}` : "(handmatig: 0/0/0)";
  const L = [];
  L.push(`Simulatie: ${s.n} partij(en)` + (opts.seed !== undefined && opts.seed !== null && opts.seed !== "" ? ` — seed ${opts.seed}` : ""));
  [0, 1].forEach(pi => L.push(`  ${names[pi]}: ${(opts.deckLabels || [])[pi] || "?"} · stats ${st((opts.startStats || [])[pi])} · ${((opts.modes || [])[pi]) || "?"}`));
  L.push("");
  L.push(`Uitslag: ${names[0]} ${s.wins[0]} (${s.winPct[0]}%) — ${names[1]} ${s.wins[1]} (${s.winPct[1]}%)` +
    (s.timeouts ? ` — ${s.timeouts} onbeslist` : "") + (s.errors ? ` — ${s.errors} met een fout` : ""));
  L.push(`Als beginspeler: ${names[0]} won ${s.winsAsStarter[0]}/${s.gamesAsStarter[0]}, ${names[1]} won ${s.winsAsStarter[1]}/${s.gamesAsStarter[1]}`);
  L.push(`Beurten tot het einde: gemiddeld ${s.turns.avg}, mediaan ${s.turns.median}, min ${s.turns.min}, max ${s.turns.max}`);
  L.push(`Schade per eigen beurt (gemiddeld): ${names[0]} ${s.dealtPerOwnTurn[0]} — ${names[1]} ${s.dealtPerOwnTurn[1]}`);
  L.push(`Per partij: casts ${s.casts[0]} / ${s.casts[1]}, aanvallen ${s.attacks[0]} / ${s.attacks[1]}`);
  const hist = Object.keys(s.turnHistogram).map(Number).sort((a, b) => a - b);
  if (hist.length){
    const maxC = Math.max(...hist.map(t => s.turnHistogram[t]));
    L.push("");
    L.push("Verdeling (beurten → aantal partijen):");
    hist.forEach(t => L.push(`  ${String(t).padStart(3)} │ ${"█".repeat(Math.max(1, Math.round(30 * s.turnHistogram[t] / maxC)))} ${s.turnHistogram[t]}`));
  }
  const skips = Object.entries(s.skips).sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (skips.length){
    L.push("");
    L.push("Overgeslagen effecten (meest voorkomend):");
    skips.forEach(([k, v]) => L.push(`  ${String(v).padStart(5)}× ${k}`));
  }
  if (s.refused){
    L.push(`\nGeweigerde zetten: ${s.refused} (de bot/AI probeerde iets wat de engine niet toeliet). Meest voorkomend:`);
    Object.entries(s.refusals).sort((a, b) => b[1] - a[1]).slice(0, 8).forEach(([k, v]) => L.push(`  ${String(v).padStart(5)}× ${k}`));
  }
  if (s.errorList.length){
    L.push("");
    L.push("FOUTEN (eerste " + s.errorList.length + "):");
    s.errorList.forEach((e, i) => { L.push(`  ${i + 1}. ${e.message}`); (e.lastLog || []).slice(-3).forEach(l => L.push(`       … ${l}`)); });
  }
  return L.join("\n");
}

function simGamesCsv(games, names){
  names = names || ["p1", "p2"];
  const head = ["partij", "beginspeler", "winnaar", "beurten", "onbeslist", "fout", "p1_schade", "p1_per_eigen_beurt", "p1_casts", "p1_aanvallen",
    "p2_schade", "p2_per_eigen_beurt", "p2_casts", "p2_aanvallen", "reden"];
  const cell = (v) => { const x = String(v === undefined || v === null ? "" : v); return /[;"\r\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
  const rows = games.map((g, i) => {
    const s = g.summary || [{}, {}];
    return [i + 1, names[g.starter], g.winnerIdx === null ? "" : names[g.winnerIdx], g.turnCount, g.timeout ? 1 : 0, g.error ? g.error.message : "",
      s[0].dealtTotal, s[0].dealtPerOwnTurn, s[0].casts, s[0].attacks, s[1].dealtTotal, s[1].dealtPerOwnTurn, s[1].casts, s[1].attacks, g.reason].map(cell).join(";");
  });
  return [head.join(";")].concat(rows).join("\r\n");
}

// Willekeurig deck uit een lijst kaarten (voor de fouten-jacht met echte kaarten): size kaarten, hoogstens maxCopies per kaart.
function simRandomDeck(cards, size, maxCopies){
  const pool = cards.filter(c => c && c.type !== "Wizard" && c.type !== "Destiny");
  const qty = {};
  let total = 0, guard = 0;
  while (total < size && pool.length && guard++ < size * 50){
    const c = pool[Math.floor(Math.random() * pool.length)];
    if ((qty[c.id] || 0) >= (maxCopies || 3)) continue;
    qty[c.id] = (qty[c.id] || 0) + 1; total++;
  }
  return qty;
}
