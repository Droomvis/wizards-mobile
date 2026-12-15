/* shared/bot-player.js — beslissingen van de singleplayer-tegenstander (ROADMAP Fase 2.2, 2026-12-06).
   ==========================================================================================
   PURE functies: ze lezen de arena-state en geven EEN stap terug die de bot nu wil zetten; ze wijzigen niets.
   arena.html voert de stap uit met zijn gewone functies (resolveStackTop, takeStackDamage, castFromZone, ...),
   dus de bot volgt exact dezelfde regels en controles als een mens. Getest met tools/tests/tests-bot.js.

   Modi (arena.bot.mode):
     "goldfish" — doet enkel het verplichte: Destinies plaatsen + Ready, priority doorgeven, schade en Burdens
                  nemen, en meteen END TURN (Rest). Speelt nooit een kaart. Meet hoe snel JIJ wint.
     "attacker" — zoals goldfish, maar valt op zijn beurt aan met elke Minion die kan en speelt dan kaarten zolang
                  hij kan betalen (schade eerst; een Burden enkel om de straf van het discarden te ontlopen), en pas dan END TURN.

   Een stap is een object { kind, ... } of null (= wachten, bv. omdat de mens aan zet is):
     placeDestinies | ready | resolve | takeDamage {entryId, damageType} | takeInflict {entryId}
     consult {entryId, decision} | attack {zone, instanceId} | cast {instanceId, destPlayerIdx, destZone}
     endTurn {shieldKey}   (shieldKey null = zonder turnRedux, het oude END TURN)
   Laden NA card-data.js, game-rules.js en game-mechanics.js. */

// "ai" = shared/ai-player.js (decideAiStep, ROADMAP 2.5); zonder dat bestand speelt "ai" als "attacker".
const BOT_MODES = ["goldfish", "attacker", "ai"];
const BOT_MODE_LABELS = { goldfish: "🐟 Goldfish (doet niets)", attacker: "⚔️ Aanvaller (speelt kaarten en valt aan)", ai: "🧠 AI (rekent elke zet vooruit)" };
const BOT_IN_PLAY_ZONES = ["inPlayBody", "inPlayMind", "inPlaySoul"];
const BOT_ZONE_BY_TYPE = { body: "inPlayBody", mind: "inPlayMind", soul: "inPlaySoul" };

// Zone met de hoogste stat van de kaart (bij gelijkstand Body, dan Mind): waar de bot een Manifestation of Destiny legt.
function botBestZone(card){
  const b = parseInt(card && card.body, 10) || 0, m = parseInt(card && card.mind, 10) || 0, s = parseInt(card && card.soul, 10) || 0;
  if (b >= m && b >= s) return "inPlayBody";
  if (m >= s) return "inPlayMind";
  return "inPlaySoul";
}

// Welk schild de bot bij Rest aanvult: het laagste (bij gelijkstand Body, de meest voorkomende schade).
function botShieldChoice(player){
  const c = (player && player.counters) || {};
  const opts = [["bodyShield", c.bodyShield || 0], ["mindShield", c.mindShield || 0], ["soulShield", c.soulShield || 0]];
  let best = opts[0];
  opts.forEach(o => { if (o[1] < best[1]) best = o; });
  return best[0];
}

// Kan deze in-play kaart van de bot nu aanvallen? Zelfde voorwaarden als attackWithMinion in game-engine.js.
function botCanAttack(players, botIdx, zone, ci, findCard){
  if (!ci || ci.tapped) return false;
  if (ci.counters && ci.counters.suppressed) return false;
  const card = findCard(ci.cardId);
  if (!card || !PERMANENT_DAMAGE_STATKEY[zone]) return false;
  const eff = getEffectiveEffects(card).find(e => e.kind === "activated" && e.isAttack);
  if (!eff) return false;
  if (!canPayCosts(eff.costs, players[botIdx], ci, card, zone).ok) return false;
  return permanentRelevantStat(card, zone, ci.counters) > 0;
}

// Hoe graag speelt de bot deze kaart (hoger = eerst)? Schade eerst, dan Minions, dan de rest. (Burdens: 0; zie botBurdensAtRisk.)
function botCastScore(card){
  if (!card) return -1;
  if (card.type === "Burden") return 0;
  const effects = card.effects || [];
  const dmg = effects.filter(e => e && e.action === "Damage").reduce((s, e) => s + (parseInt(e.value, 10) || 0), 0);
  if (dmg > 0) return 100 + dmg;
  if (card.type === "Manifestation") return 50 + (parseInt(card.body, 10) || 0) + (parseInt(card.mind, 10) || 0) + (parseInt(card.soul, 10) || 0);
  return 10;
}

// De hand voor END TURN: de beste kaarten vooraan (die blijven, tot de Mind-stat), Burdens achteraan. Een Burden die iets doet als je hem
// discardt, komt voor een Burden zonder gevolg. null = de volgorde is al goed.
function botHandOrder(player, findCard){
  const key = (ci) => { const c = findCard(ci.cardId); return c && c.type === "Burden" ? ((c.effects || []).some(e => e && e.trigger === "OnDiscard") ? -1 : -2) : botCastScore(c); };
  const hand = player.hand || [], ids = hand.map((ci, i) => ({ id: ci.instanceId, k: key(ci), i })).sort((a, b) => b.k - a.k || a.i - b.i).map(x => x.id);
  return ids.every((id, i) => id === hand[i].instanceId) ? null : ids;
}

// Burdens die de bot op het einde van deze beurt zou discarden, en die dan iets doen (Responsibility, Awe ...). Die mag hij vooraf uitspelen om
// de straf te ontlopen (auteur 2026-12-15); een Burden zonder gevolg discardt hij gewoon.
function botBurdensAtRisk(player, findCard, limit){
  const ids = botHandOrder(player, findCard) || (player.hand || []).map(ci => ci.instanceId);
  return ids.slice(Math.max(0, limit)).map(id => player.hand.find(ci => ci.instanceId === id))
    .filter(ci => { const c = findCard(ci.cardId); return c && c.type === "Burden" && (c.effects || []).some(e => e && e.trigger === "OnDiscard"); });
}

// Waar de bot een kaart naartoe sleept: een Manifestation in zijn eigen beste zone; een kaart met een effect op een
// gekozen doelwit of een zone van de tegenstander in de zone van de tegenstander die bij het schadetype past; anders
// zonder doelwit (effecten op "opponent"/"controller" hebben er geen nodig).
function botCastTarget(card, botIdx){
  if (card && card.type === "Manifestation") return { destPlayerIdx: botIdx, destZone: botBestZone(card) };
  const needsZone = (card && card.effects || []).find(e => e && (e.target === "chosen" || e.target === "opponentZone"));
  if (needsZone) return { destPlayerIdx: 1 - botIdx, destZone: BOT_ZONE_BY_TYPE[needsZone.damageType] || "inPlayBody" };
  return { destPlayerIdx: null, destZone: null };
}

// Kiest uit de legale cast-opties van één kaart (engine.legalActions, ROADMAP 2.6): een schadelijk effect op iets van de
// tegenstander, een gunstig op iets van zichzelf. Een kaart die enkel op de stack werkt (Counter, Redirect, PreventDamage...)
// wordt alleen gespeeld als er een entry van de tegenstander op de stack ligt. null = deze kaart niet spelen.
const BOT_HARMFUL_ACTIONS = ["Damage", "Inflict", "Exhaust", "Banish", "Destroy", "Discard", "ReturnToHand", "GainControl", "SetStats", "Sacrifice", "LoseSpite", "BecomeStatus"];
function botEffectHarmful(e){
  if (!e) return false;
  if (BOT_HARMFUL_ACTIONS.includes(e.action)) return true;
  if ((e.action === "ModifyShield" || e.action === "ModifyStat") && (parseInt(e.value, 10) || 0) < 0) return true;
  return false;
}
function botPickCastOption(card, options, botIdx, arena){
  if (!options || !options.length) return null;
  const effects = (card && card.effects) || [];
  const stackOnly = effects.length && effects.every(e => typeof STACK_ACTION_LIST !== "undefined" && STACK_ACTION_LIST.includes(e.action));
  if (stackOnly){
    const st = (arena && arena.stack) || [];
    const onOpp = options.filter(o => o.targetInfo && o.targetInfo.onStack && st.some(x => x.instanceId === o.targetInfo.stackInstanceId && x.casterIdx !== botIdx));
    return onOpp.length ? onOpp[onOpp.length - 1] : null;
  }
  const harmful = effects.some(e => (e.target === "chosen" || e.target === "opponentZone") && botEffectHarmful(e));
  const ownerOf = (o) => (o.targetInfo && o.targetInfo.playerIdx !== undefined && o.targetInfo.playerIdx !== null) ? o.targetInfo.playerIdx : o.destPlayerIdx;
  const want = harmful ? 1 - botIdx : botIdx;
  // Voorkeur: een kaart van de gewenste speler, dan een zone van die speler, dan eender wat.
  const score = (o) => (ownerOf(o) === want ? 2 : 0) + (o.targetInfo && o.targetInfo.instanceId ? 1 : 0);
  if (card && card.type === "Manifestation"){
    const z = botBestZone(card);
    return options.find(o => o.destZone === z && !o.targetInfo) || options[0];
  }
  return options.slice().sort((a, b) => score(b) - score(a))[0];
}

// Consult waarbij de bot kiest: het minimum aantal kaarten, de eerste die kiesbaar zijn.
function botConsultDecision(entry){
  const picks = (entry.pickable || []).slice(0, Math.max(0, entry.pickMin || 0));
  const decision = { picks };
  if (entry.action === "any" && picks.length) decision.action = CONSULT_ACTION_LIST[0];
  return decision;
}

// Ligt er nog een Destiny in de hand die ergens mag liggen? Zonder stats kan ze nergens liggen (zoneregel 2026-12-15) en blijft ze in de hand.
function botHasDestinyToPlace(arena, idx, findCard){
  const strict = !!(arena.settings && arena.settings.enforceCastLegality);
  return (arena.players[idx].hand || []).some(ci => { const c = findCard(ci.cardId); return c && c.type === "Destiny" && (!strict || zonesForCard(c).length > 0); });
}

// De volgende stap van de bot, of null. ctx = { arena, botIdx, mode, findCard(id), canCast(ci), castOptions?(ci) }.
// castOptions (optioneel): de legale cast-zetten voor die kaart (engine.legalActions); dan kiest de bot daaruit zijn doelwit.
function decideBotStep(ctx){
  const A = ctx && ctx.arena;
  if (!A || A.phase !== "board" || A.gameOver || !Array.isArray(A.players)) return null;
  const me = ctx.botIdx;
  const p = A.players[me];
  if (!p) return null;
  const findCard = ctx.findCard;

  // Voor beurt 1: Destinies uit de hand in play leggen, dan Ready.
  if (A.readyCheck){
    if (A.readyCheck.ready && A.readyCheck.ready[me]) return null;
    const hasDestiny = botHasDestinyToPlace(A, me, findCard);
    return hasDestiny ? { kind: "placeDestinies" } : { kind: "ready" };
  }

  const stack = A.stack || [];
  if (stack.length){
    const top = stack[stack.length - 1];
    if (top.isConsult) return top.casterIdx === me ? { kind: "consult", entryId: top.instanceId, decision: botConsultDecision(top) } : null;
    if (A.settings && A.settings.resolveEnabled === false) return null;
    if (top.isDamage) return top.targetIdx === me ? { kind: "takeDamage", entryId: top.instanceId, damageType: top.damageType === "untyped" ? "body" : null } : null;
    if (top.isInflict) return top.targetIdx === me ? { kind: "takeInflict", entryId: top.instanceId } : null;
    return top.priorityWith === me ? { kind: "resolve" } : null;
  }

  if (A.turn !== me) return null;

  if (ctx.mode === "attacker" || ctx.mode === "ai"){
    // Een aanval kost een Action (2026-12-15): de sterkste Minion eerst.
    let hit = null, hitAmount = 0;
    BOT_IN_PLAY_ZONES.forEach(zone => (p[zone] || []).forEach(x => {
      if (!botCanAttack(A.players, me, zone, x, findCard)) return;
      const amount = permanentRelevantStat(findCard(x.cardId), zone, x.counters);
      if (amount > hitAmount){ hit = { kind: "attack", zone, instanceId: x.instanceId }; hitAmount = amount; }
    }));
    if (hit) return hit;
    let best = null, bestScore = -1;
    (p.hand || []).forEach(ci => {
      const card = findCard(ci.cardId);
      // Burdens komen pas aan bod als er niets beters te spelen is: zie hieronder.
      if (!card || card.type === "Destiny" || card.type === "Wizard" || card.type === "Burden") return;
      if (!ctx.canCast(ci)) return;
      let option = null;
      if (typeof ctx.castOptions === "function"){
        option = botPickCastOption(card, ctx.castOptions(ci), me, A);
        if (!option) return;
      }
      const score = botCastScore(card);
      if (score > bestScore){ best = { ci, card, option }; bestScore = score; }
    });
    if (best){
      if (best.option) return { kind: "cast", instanceId: best.ci.instanceId, destPlayerIdx: best.option.destPlayerIdx, destZone: best.option.destZone, targetInfo: best.option.targetInfo || null };
      const t = botCastTarget(best.card, me);
      return { kind: "cast", instanceId: best.ci.instanceId, destPlayerIdx: t.destPlayerIdx, destZone: t.destZone };
    }
    const burden = botBurdensAtRisk(p, findCard, (p.counters && p.counters.mindStat) || 0).find(ci => ctx.canCast(ci));
    if (burden) return { kind: "cast", instanceId: burden.instanceId, destPlayerIdx: null, destZone: null };
  }

  const turnRedux = !A.settings || A.settings.turnRedux !== false;
  const end = { kind: "endTurn", shieldKey: turnRedux ? botShieldChoice(p) : null };
  const order = ctx.mode === "goldfish" ? null : botHandOrder(p, findCard);
  if (order) end.handOrder = order;
  return end;
}
