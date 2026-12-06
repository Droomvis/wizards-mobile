/* shared/game-stats.js — statistieken van een partij (ROADMAP 2.3, 2026-12-06).
   ==========================================================================================
   PURE functies op het arena-object: ze tonen niets en praten met niemand. De arena en de engine roepen ze aan op vaste
   momenten (zie "Haken" hieronder); het statistiekenpaneel in arena.html leest het resultaat. Getest in tests-stats.js.

   arena.stats = { version: 1, turns: [ beurt, ... ] }, met per beurt:
     { n, playerIdx,                      beurtnummer (arena.turnCount) en wie aan de beurt is
       start: [snap, snap], end: [snap, snap] | null,   stand van beide spelers bij begin en einde van de beurt
       actions, casts, attacks, draws: [p0, p1],        tellers per speler TIJDENS deze beurt (ook de tegenstander kan
                                                         casten of trekken tijdens jouw beurt)
       dmgDealt / dmgTaken: [{body, mind, soul}, ...],  schade (na preventie) per type, gedaan door / genomen door
       absorbed, banished, overflow: [p0, p1] }         genomen schade: door het schild opgevangen / gebanishte kaarten /
                                                         waarvan uit een andere bron dan de eerste (overflow)
   snap = { deck, hand, discard, banished, inPlay, cardsLeft, bodyShield, mindShield, soulShield, actions, spite }
   cardsLeft = deck + hand + discard: wat schade nog kan banishen voor de Wizard verslagen is.

   Haken (alle aanroepen zijn bewaakt met typeof, zodat een oude pagina of de node-tests zonder dit bestand werken):
     arena.html startPlayerTurn -> statsBeginTurn, endPlayerTurn -> statsEndTurn, castCardToStack -> statsAdd("casts")
     game-engine.js drawCards -> statsAdd("draws"), fireActionsTaken -> statsAdd("actions"),
                    attackWithMinion -> statsAdd("attacks"), takeStackDamage -> statsRecordDamage
   Laden vóór game-engine.js. */

const STATS_VERSION = 1;
const STATS_RESULTS_KEY = "wizards_arena_results_v1";
const STATS_RESULTS_MAX = 200;
const STATS_TYPES = ["body", "mind", "soul"];

function freshStats(){ return { version: STATS_VERSION, turns: [] }; }

function statsSnapshotPlayer(p){
  const c = (p && p.counters) || {};
  const len = (k) => (p && Array.isArray(p[k])) ? p[k].length : 0;
  const deck = len("deck"), hand = len("hand"), discard = len("discard");
  return {
    deck, hand, discard, banished: len("banished"),
    inPlay: len("inPlayBody") + len("inPlayMind") + len("inPlaySoul"),
    cardsLeft: deck + hand + discard,
    bodyShield: c.bodyShield || 0, mindShield: c.mindShield || 0, soulShield: c.soulShield || 0,
    actions: c.actions || 0, spite: c.spite || 0
  };
}

function statsSnapshot(arena){ return (arena.players || []).map(statsSnapshotPlayer); }

const statsZeroPair = () => [0, 0];
const statsZeroDmg = () => [{ body: 0, mind: 0, soul: 0 }, { body: 0, mind: 0, soul: 0 }];

function statsCurrentTurn(arena){
  const t = arena && arena.stats && arena.stats.turns;
  return (t && t.length) ? t[t.length - 1] : null;
}

// Begin van een beurt: sluit de vorige af (als dat nog niet gebeurde) en opent een nieuwe.
function statsBeginTurn(arena, playerIdx){
  if (!arena || !arena.stats) return null;
  const prev = statsCurrentTurn(arena);
  if (prev && !prev.end) prev.end = statsSnapshot(arena);
  const turn = {
    n: arena.turnCount || (arena.stats.turns.length + 1), playerIdx,
    start: statsSnapshot(arena), end: null,
    actions: statsZeroPair(), casts: statsZeroPair(), attacks: statsZeroPair(), draws: statsZeroPair(),
    dmgDealt: statsZeroDmg(), dmgTaken: statsZeroDmg(),
    absorbed: statsZeroPair(), banished: statsZeroPair(), overflow: statsZeroPair()
  };
  arena.stats.turns.push(turn);
  return turn;
}

function statsEndTurn(arena){
  const t = statsCurrentTurn(arena);
  if (t) t.end = statsSnapshot(arena);
}

// key: "actions" | "casts" | "attacks" | "draws". Zonder lopende beurt (voor beurt 1) telt niets.
function statsAdd(arena, key, playerIdx, n){
  const t = statsCurrentTurn(arena);
  if (!t || !Array.isArray(t[key]) || (playerIdx !== 0 && playerIdx !== 1)) return;
  t[key][playerIdx] += (n === undefined ? 1 : Math.max(0, parseInt(n, 10) || 0));
}

// d = { sourceIdx, targetIdx, type, amount, absorbed, banished, overflow }: amount = schade na preventie en vermindering.
function statsRecordDamage(arena, d){
  const t = statsCurrentTurn(arena);
  if (!t || !d || !STATS_TYPES.includes(d.type)) return;
  const amount = Math.max(0, parseInt(d.amount, 10) || 0);
  if (d.targetIdx === 0 || d.targetIdx === 1){
    t.dmgTaken[d.targetIdx][d.type] += amount;
    t.absorbed[d.targetIdx] += Math.max(0, d.absorbed || 0);
    t.banished[d.targetIdx] += Math.max(0, d.banished || 0);
    t.overflow[d.targetIdx] += Math.max(0, d.overflow || 0);
  }
  if (d.sourceIdx === 0 || d.sourceIdx === 1) t.dmgDealt[d.sourceIdx][d.type] += amount;
}

const statsDmgTotal = (o) => (o.body || 0) + (o.mind || 0) + (o.soul || 0);

// Totalen per speler over de hele partij.
function statsSummary(arena){
  const turns = (arena && arena.stats && arena.stats.turns) || [];
  const now = statsSnapshot(arena || { players: [] });
  return [0, 1].map(pi => {
    const s = { ownTurns: 0, actions: 0, casts: 0, attacks: 0, draws: 0, absorbed: 0, banished: 0, overflow: 0,
      dealt: { body: 0, mind: 0, soul: 0 }, taken: { body: 0, mind: 0, soul: 0 } };
    turns.forEach(t => {
      if (t.playerIdx === pi) s.ownTurns++;
      ["actions", "casts", "attacks", "draws", "absorbed", "banished", "overflow"].forEach(k => { s[k] += (t[k] && t[k][pi]) || 0; });
      STATS_TYPES.forEach(ty => { s.dealt[ty] += t.dmgDealt[pi][ty]; s.taken[ty] += t.dmgTaken[pi][ty]; });
    });
    s.dealtTotal = statsDmgTotal(s.dealt);
    s.takenTotal = statsDmgTotal(s.taken);
    s.dealtPerOwnTurn = s.ownTurns ? Math.round(10 * s.dealtTotal / s.ownTurns) / 10 : 0;
    s.actionsPerOwnTurn = s.ownTurns ? Math.round(10 * s.actions / s.ownTurns) / 10 : 0;
    s.now = now[pi] || null;
    return s;
  });
}

// Reeks voor de grafiek: per beurt de stand van beide spelers aan het EINDE van die beurt (lopende beurt: nu).
function statsSeries(arena, key){
  const turns = (arena && arena.stats && arena.stats.turns) || [];
  const now = statsSnapshot(arena);
  return turns.map(t => {
    const snap = t.end || now;
    return { n: t.n, playerIdx: t.playerIdx, values: [0, 1].map(pi => (snap[pi] ? snap[pi][key] : 0)) };
  });
}

const STATS_CSV_COLUMNS = ["beurt", "aan_zet"].concat(...[0, 1].map(pi => [
  "acties", "casts", "aanvallen", "getrokken", "schade_gedaan_body", "schade_gedaan_mind", "schade_gedaan_soul",
  "schade_genomen_body", "schade_genomen_mind", "schade_genomen_soul", "opgevangen", "gebanisht", "overflow",
  "deck", "hand", "discard", "banished", "in_play", "kaarten_over", "body_schild", "mind_schild", "soul_schild", "spite"
].map(c => `p${pi + 1}_${c}`)));

// Eén regel per beurt; standen = einde van de beurt. Puntkomma als scheidingsteken (Excel met Belgische/Nederlandse
// landinstellingen opent dat meteen in kolommen).
function statsToCsv(arena){
  const turns = (arena && arena.stats && arena.stats.turns) || [];
  const now = statsSnapshot(arena);
  const names = (arena.players || []).map(p => p.name);
  const rows = turns.map(t => {
    const snap = t.end || now;
    const cells = [t.n, names[t.playerIdx] || ("p" + (t.playerIdx + 1))];
    [0, 1].forEach(pi => {
      const s = snap[pi] || statsSnapshotPlayer(null);
      cells.push(t.actions[pi], t.casts[pi], t.attacks[pi], t.draws[pi],
        t.dmgDealt[pi].body, t.dmgDealt[pi].mind, t.dmgDealt[pi].soul,
        t.dmgTaken[pi].body, t.dmgTaken[pi].mind, t.dmgTaken[pi].soul,
        t.absorbed[pi], t.banished[pi], t.overflow[pi],
        s.deck, s.hand, s.discard, s.banished, s.inPlay, s.cardsLeft, s.bodyShield, s.mindShield, s.soulShield, s.spite);
    });
    return cells.map(statsCsvCell).join(";");
  });
  return [STATS_CSV_COLUMNS.join(";")].concat(rows).join("\r\n");
}

function statsCsvCell(v){
  const s = String(v === undefined || v === null ? "" : v);
  return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// ---------- Uitslagen over partijen heen (historiek in de browser) ----------
// Een korte samenvatting per afgelopen partij, om testvarianten te vergelijken (bv. "30× Bolt" tegen goldfish met
// Wizard 3/3/3 of 4/2/3). arena.meta = { decks: [label, label], startStats: [st|null, st|null], botMode } (startArena).
function statsResultRecord(arena){
  const g = arena && arena.gameOver;
  const sum = statsSummary(arena);
  const meta = arena.meta || {};
  const st = (x) => x ? `${x.body}/${x.mind}/${x.soul}` : "";
  return {
    at: (g && g.at) || Date.now(),
    players: (arena.players || []).map((p, pi) => ({
      name: p.name, deck: (meta.decks && meta.decks[pi]) || "", stats: st(meta.startStats && meta.startStats[pi]),
      dealt: sum[pi].dealtTotal, dealtByType: sum[pi].dealt, taken: sum[pi].takenTotal, casts: sum[pi].casts,
      attacks: sum[pi].attacks, actions: sum[pi].actions, ownTurns: sum[pi].ownTurns, dealtPerOwnTurn: sum[pi].dealtPerOwnTurn,
      cardsLeft: sum[pi].now ? sum[pi].now.cardsLeft : 0
    })),
    bot: meta.botMode || "",
    winnerIdx: g ? g.winnerIdx : null,
    turnCount: (g && g.turnCount) || arena.turnCount || 0
  };
}

// results = array (nieuwste eerst); geeft een nieuwe array terug met het record vooraan, hoogstens STATS_RESULTS_MAX.
function statsAddResult(results, record){
  return [record].concat(Array.isArray(results) ? results : []).slice(0, STATS_RESULTS_MAX);
}

function statsResultsToCsv(results){
  const head = ["datum", "beurten", "winnaar", "bot", "p1_naam", "p1_deck", "p1_stats", "p1_schade", "p1_per_eigen_beurt", "p1_casts", "p1_aanvallen", "p1_kaarten_over",
    "p2_naam", "p2_deck", "p2_stats", "p2_schade", "p2_per_eigen_beurt", "p2_casts", "p2_aanvallen", "p2_kaarten_over"];
  const rows = (results || []).map(r => {
    const d = new Date(r.at);
    const pad = (x) => String(x).padStart(2, "0");
    const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const cells = [date, r.turnCount, r.winnerIdx === null || r.winnerIdx === undefined ? "" : (r.players[r.winnerIdx] || {}).name, r.bot];
    [0, 1].forEach(pi => { const p = r.players[pi] || {}; cells.push(p.name, p.deck, p.stats, p.dealt, p.dealtPerOwnTurn, p.casts, p.attacks, p.cardsLeft); });
    return cells.map(statsCsvCell).join(";");
  });
  return [head.join(";")].concat(rows).join("\r\n");
}
