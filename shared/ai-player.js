/* shared/ai-player.js — een rudimentaire AI-tegenstander (ROADMAP 2.5, 2026-12-06).
   ==========================================================================================
   Kiest uit engine.legalActions(speler) door elke kandidaat-zet af te spelen op een KOPIE van de partij (met een eigen
   engine), de stack daarna af te handelen alsof niemand nog reageert, en de uitkomst een score te geven (aiEvaluate).
   De echte partij wordt nooit aangeraakt; de gekozen zet voert de arena of de simulator zelf uit (performAction).

   Regels van de AI:
   - Eigen beurt, lege stack: speel de beste zet (aanval, cast, ability) zolang die de stand VERBETERT t.o.v. nu niets
     doen; anders END TURN, met als schild het type waarvan hij tot nu toe de meeste schade kreeg (anders het laagste).
   - Priority (een kaart van de tegenstander op de stack, of eigen kaart terug): doorgeven/resolven, tenzij een reactie
     (bv. een Hex die schade voorkomt) de afgehandelde stand verbetert.
   - Schade/Inflict op zichzelf: nemen (bij schade zonder type het type met de beste uitkomst), tenzij een reactie beter
     uitkomt (bv. een Hex die de schade voorkomt). Consult: het minimum.
   - Voor beurt 1: Destinies plaatsen (zoals de bot) en Ready.
   Bewust eenvoudig: één zet vooruit, geen inschatting van wat de tegenstander daarna doet.

   Score (aiEvaluate, vanuit speler pi; hoger = beter):
     gewonnen +1e6 / verloren -1e6
     + 10 × (eigen kaarten over − die van de tegenstander)          kaarten over = deck + hand + discard
     +  3 × (eigen schilden − die van de tegenstander)
     +  4 × (waarde van de eigen kaarten in play − die van de tegenstander)   waarde = stat in de zone (+2 als ze kan aanvallen)
     +  0,5 × (Spite-verschil) + 0,4 × eigen handkaarten − 1,5 × eigen Burdens in de hand
   Laden NA game-engine.js en bot-player.js (voor botBestZone/botShieldChoice/botConsultDecision). */

const AI_MAX_TARGETS_PER_CARD = 6;
const AI_SETTLE_STEPS = 60;

function aiCardsLeft(p){ return (p.deck || []).length + (p.hand || []).length + (p.discard || []).length; }
function aiShields(p){ const c = p.counters || {}; return (c.bodyShield || 0) + (c.mindShield || 0) + (c.soulShield || 0); }

function aiBoardValue(arena, pi, findCard){
  const p = arena.players[pi];
  let v = 0;
  ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => (p[zone] || []).forEach(ci => {
    const card = findCard(ci.cardId);
    if (!card) return;
    v += Math.max(0, permanentRelevantStat(card, zone, ci.counters) || 0);
    if (getEffectiveEffects(card).some(e => e.kind === "activated" && e.isAttack)) v += 2;
  }));
  return v;
}

function aiEvaluate(arena, pi, findCard){
  if (arena.gameOver) return arena.gameOver.winnerIdx === pi ? 1e6 : -1e6;
  const me = arena.players[pi], op = arena.players[1 - pi];
  const burdens = (me.hand || []).filter(ci => { const c = findCard(ci.cardId); return c && c.type === "Burden"; }).length;
  return 10 * (aiCardsLeft(me) - aiCardsLeft(op))
    + 3 * (aiShields(me) - aiShields(op))
    + 4 * (aiBoardValue(arena, pi, findCard) - aiBoardValue(arena, 1 - pi, findCard))
    + 0.5 * (((me.counters || {}).spite || 0) - ((op.counters || {}).spite || 0))
    + 0.4 * (me.hand || []).length - 1.5 * burdens;
}

// Kopie van de partij met een eigen engine (zonder log/statistieken: sneller, en de echte partij blijft onaangeroerd).
function aiClone(arena, findCard){
  const log = arena.log, stats = arena.stats, chat = arena.chat;
  arena.log = []; arena.stats = null; arena.chat = [];
  let copy;
  try { copy = JSON.parse(JSON.stringify(arena)); } finally { arena.log = log; arena.stats = stats; arena.chat = chat; }
  const engine = createGameEngine({ getArena: () => copy, findCard, ensureSettings(){}, save(){}, render(){} });
  return { arena: copy, engine };
}

// Handel de stack af alsof niemand nog reageert: schade/Inflict nemen, doorgeven/resolven, consult met het minimum.
function aiSettle(sim){
  for (let i = 0; i < AI_SETTLE_STEPS; i++){
    const a = sim.arena;
    if (a.gameOver || !a.stack || !a.stack.length) return;
    const top = a.stack[a.stack.length - 1];
    if (top.isRest) return; // de stand vlak voor de beurt eindigt
    const sig = a.stack.length + ":" + top.instanceId + ":" + top.priorityWith;
    if (top.isDamage) sim.engine.takeStackDamage(null, top.instanceId, top.damageType === "untyped" ? "body" : null);
    else if (top.isInflict) sim.engine.takeStackInflict(null, top.instanceId);
    else if (top.isConsult) sim.engine.resolveConsult(null, top.instanceId, botConsultDecision(top));
    else sim.engine.resolveStackTop(null, top.priorityWith);
    const t2 = a.stack.length ? a.stack[a.stack.length - 1] : null;
    if (t2 && (a.stack.length + ":" + t2.instanceId + ":" + t2.priorityWith) === sig) return; // niets veranderd: stoppen (doorgeven wisselt priority)
  }
}

// Score van een zet: afspelen op een kopie, stack afhandelen, beoordelen.
function aiScoreAction(arena, pi, action, findCard){
  const sim = aiClone(arena, findCard);
  try {
    const r = sim.engine.performAction(null, pi, action);
    if (r && r.ok === false) return -Infinity;
    aiSettle(sim);
    return aiEvaluate(sim.arena, pi, findCard);
  } catch (e){
    return -Infinity;
  }
}

// Score als deze Burden gediscard wordt (zoals bij END TURN), met de gevolgen.
function aiScoreDiscard(arena, pi, instanceId, findCard){
  const sim = aiClone(arena, findCard), hand = sim.arena.players[pi].hand;
  try {
    sim.engine.pushBurdenToStack(pi, hand.splice(hand.findIndex(x => x.instanceId === instanceId), 1)[0], { silent: true });
    aiSettle(sim);
    return aiEvaluate(sim.arena, pi, findCard);
  } catch (e){
    return Infinity;
  }
}

// Beperk het aantal kandidaten (snelheid): dezelfde kaart (zelfde cardId) met hetzelfde doelwit geeft dezelfde uitkomst en
// wordt maar één keer beoordeeld; per kaart hoogstens AI_MAX_TARGETS_PER_CARD doelwitten, die van de tegenstander eerst.
function aiPruneCasts(actions, pi, arena){
  const perCard = {};
  const seen = new Set();
  const out = [];
  const cardIdOf = (a) => {
    const p = arena && arena.players[pi];
    if (!p) return a.instanceId;
    for (const z of [a.zone || "hand", "hand", "inPlayBody", "inPlayMind", "inPlaySoul"]){
      const ci = (p[z] || []).find(c => c.instanceId === a.instanceId);
      if (ci) return ci.cardId + (z === "hand" ? "" : ":" + z + ":" + (ci.tapped ? 1 : 0) + ":" + JSON.stringify(ci.counters || {}));
    }
    return a.instanceId;
  };
  actions = actions.filter(a => {
    const sig = a.kind + "|" + cardIdOf(a) + "|" + (a.abilityIdx === undefined ? "" : a.abilityIdx) + "|" + a.destPlayerIdx + "|" + a.destZone + "|" + JSON.stringify(a.targetInfo || a.targetRef || null);
    if (seen.has(sig)) return false;
    seen.add(sig); return true;
  });
  const owner = (a) => (a.targetInfo && a.targetInfo.playerIdx !== undefined && a.targetInfo.playerIdx !== null) ? a.targetInfo.playerIdx : a.destPlayerIdx;
  actions.slice().sort((x, y) => (owner(y) === 1 - pi ? 1 : 0) - (owner(x) === 1 - pi ? 1 : 0)).forEach(a => {
    if (a.kind !== "cast" && a.kind !== "ability") return out.push(a);
    const key = a.kind + ":" + a.instanceId + ":" + (a.abilityIdx === undefined ? "" : a.abilityIdx);
    perCard[key] = (perCard[key] || 0) + 1;
    if (perCard[key] <= AI_MAX_TARGETS_PER_CARD) out.push(a);
  });
  return out;
}

// Schildkeuze bij END TURN: het type waarvan hij tot nu toe de meeste schade nam, anders het laagste schild.
function aiShieldChoice(arena, pi){
  const taken = { body: 0, mind: 0, soul: 0 };
  ((arena.stats && arena.stats.turns) || []).forEach(t => ["body", "mind", "soul"].forEach(k => { taken[k] += (t.dmgTaken && t.dmgTaken[pi] && t.dmgTaken[pi][k]) || 0; }));
  const best = ["body", "mind", "soul"].sort((a, b) => taken[b] - taken[a])[0];
  return taken[best] > 0 ? best + "Shield" : botShieldChoice(arena.players[pi]);
}

// De volgende stap van de AI, of null. ctx = { arena, engine, playerIdx, findCard }.
function decideAiStep(ctx){
  const arena = ctx.arena, pi = ctx.playerIdx, findCard = ctx.findCard;
  if (!arena || arena.phase !== "board" || arena.gameOver) return null;
  const legal = ctx.engine.legalActions(pi);
  if (!legal.length) return null;

  if (arena.readyCheck){
    const hasDestiny = botHasDestinyToPlace(arena, pi, findCard);
    return hasDestiny ? { kind: "placeDestinies" } : { kind: "ready" };
  }

  const consult = legal.find(a => a.kind === "consult");
  if (consult) return Object.assign({}, consult, { decision: botConsultDecision(consult) });

  const stack = arena.stack || [];
  const resolve = legal.find(a => a.kind === "resolve");
  // Burdens apart: pas als er niets beters te spelen is (hieronder).
  const isBurden = (a) => { const ci = arena.players[pi].hand.find(x => x.instanceId === a.instanceId), c = ci && findCard(ci.cardId); return !!c && c.type === "Burden"; };
  const plays = aiPruneCasts(legal.filter(a => (a.kind === "cast" && !isBurden(a)) || a.kind === "attack" || a.kind === "ability"), pi, arena);

  // Schade of Inflict op zichzelf: nemen (bij schade zonder type het beste type), tenzij een reactie (bv. een Hex die de
  // schade voorkomt) beter uitkomt.
  const takes = legal.filter(a => a.kind === "takeDamage" || a.kind === "takeInflict");
  if (takes.length){
    let best = takes[0], bs = -Infinity;
    takes.forEach(a => { const s = takes.length > 1 || plays.length ? aiScoreAction(arena, pi, a, findCard) : 0; if (s > bs){ bs = s; best = a; } });
    plays.forEach(a => { const s = aiScoreAction(arena, pi, a, findCard); if (s > bs + 0.01){ bs = s; best = a; } });
    return best;
  }

  // Priority op de stack: doorgeven/resolven, tenzij een reactie beter uitkomt.
  if (resolve){
    // Past hij op een Rest, dan is de beurt voorbij; vergelijk reacties met de stand van nu.
    const passScore = stack[stack.length - 1].isRest ? aiEvaluate(arena, pi, findCard) : aiScoreAction(arena, pi, resolve, findCard);
    let best = resolve, bs = passScore;
    plays.forEach(a => { const s = aiScoreAction(arena, pi, a, findCard); if (s > bs + 0.01){ bs = s; best = a; } });
    return best;
  }

  // Eigen beurt met lege stack: de beste zet als die de stand verbetert, anders END TURN.
  if (arena.turn === pi && !stack.length){
    const base = aiEvaluate(arena, pi, findCard);
    let best = null, bs = base + 0.01;
    plays.forEach(a => { const s = aiScoreAction(arena, pi, a, findCard); if (s > bs){ bs = s; best = a; } });
    if (best) return best;
    // Een Burden die hij straks zou discarden: uitspelen als dat beter uitkomt dan de straf te dragen.
    botBurdensAtRisk(arena.players[pi], findCard, ctx.engine.handKeepIds(pi).length).forEach(ci => {
      if (best) return;
      const play = legal.find(a => a.kind === "cast" && a.instanceId === ci.instanceId);
      if (play && aiScoreAction(arena, pi, play, findCard) > aiScoreDiscard(arena, pi, ci.instanceId, findCard) + 0.01) best = play;
    });
    if (best) return best;
    const ends = legal.filter(a => a.kind === "endTurn");
    if (!ends.length) return null;
    const want = aiShieldChoice(arena, pi);
    const order = botHandOrder(arena.players[pi], findCard);
    return Object.assign({}, ends.find(a => a.shieldKey === want) || ends[0], order ? { handOrder: order } : {});
  }

  // Andere momenten (bv. een Hex zonder dat er iets op de stack ligt): enkel spelen als het duidelijk beter is.
  if (plays.length && !restPending(stack)){
    const base = aiEvaluate(arena, pi, findCard);
    let best = null, bs = base + 0.5;
    plays.forEach(a => { const s = aiScoreAction(arena, pi, a, findCard); if (s > bs){ bs = s; best = a; } });
    return best;
  }
  return null;
}
