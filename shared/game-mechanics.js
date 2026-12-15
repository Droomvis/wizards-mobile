/* =========================================================================
   game-mechanics.js — de effectieve spelregel-laag (Fase 4, cfr. Road to
   sustainability.txt): checkCastLegality, tickSlumberOnce en de Manifestation/
   Destiny permanent-schade/dood-regel, verplaatst uit arena.html naar hier
   als gewone plain-JS-functies (Fase 2-beslissing 2026-09-05: optie a,
   BYOG-graphs vallen af voor dit soort regels).

   Ontwerpprincipe (cfr. Fase 2 spike-conclusie): elke functie hier is puur
   en krijgt alle relevante state expliciet als argument mee — geen enkele
   functie in dit bestand leest of schrijft een globale `arena`-variabele.
   arena.html blijft verantwoordelijk voor het uitpakken van zijn eigen state
   vóór de aanroep, en voor saveArena()/renderArenaBoard()/logAction() erna.

   Afhankelijkheden (beide referenties worden pas gelezen zodra de functies
   hieronder daadwerkelijk AANGEROEPEN worden, dus de exacte <script>-volgorde
   t.o.v. dit bestand maakt niet uit — enkel dat ze vóór het eerste gebruik
   geladen zijn):
     - (TYPE_CONFIG uit shared/card-render.js wordt hier sinds 2026-11-25 niet meer
       gebruikt: welke types een cast-kost betalen staat in CAST_COST_TYPES onderaan,
       zodat een weergave-instelling nooit een spelregel kan wijzigen.)
     - freshCounters(), uit shared/card-data.js (gebruikt door tickSlumberOnce;
       sinds Fase 4-vervolg 2026-09-05 — stond hiervoor inline gehardcodeerd
       omdat arena.html se eigen freshCounters() in een IIFE zat en dus niet
       bereikbaar was; nu verhuisd naar shared/card-data.js zodat er weer maar
       één plek is die de vorm {white, black} kent).
   ========================================================================= */

// ---- checkCastLegality --------------------------------------------------
// Legaliteit van een cast (punt 4, enkel afgedwongen als settings.
// enforceCastLegality aanstaat — zie tandwiel-menu in arena.html). Twee
// dingen worden gecontroleerd:
//   1) Genoeg Actions/Spite voor kaarten met een kost (cfr. TYPE_CONFIG).
//   2) Juiste beurt/priority: ligt de stack leeg, dan mag enkel de speler
//      aan zet (turn) casten; ligt er al iets op de stack, dan mag enkel wie
//      op dat moment priority heeft (cfr. de priority-stack in
//      castCardToStack/resolveStackTop in arena.html) er nog iets bovenop
//      casten — tenzij freeActionSpending dat voor de actieve speler vrijgeeft.
// Geeft { ok:true } of { ok:false, reason:"..." } terug; roept zelf niets aan
// (geen alert, geen state-wijziging) zodat dit los te herbruiken/testen is.
//
// state: { settings, stack, turn, players } — de relevante slices van arena.
// card: de al opgezochte kaart-data (bv. via findCard(ci.cardId) in
// arena.html), niet de card-instance zelf.
// ---- Kostverlaging (Hiaat 8c, 2026-12-05) ----------------------------------
// Aanhoudende items { kind:"costReduction", ownerIdx, reduceCost:"spite"|"action", amount, filter:{type, subtype} } in
// arena.lingering: de VOLGENDE kaart van die speler die aan het filter voldoet kost amount minder (nooit onder 0).
// Type "Spell" = Incantation of Hex. Geeft { action, spite, used:[items] } (muteert niets).
function costReductionMatches(card, filter){
  const f = filter || {};
  // Auteur 2026-12-05: "spell" = alle speelbare kaarten (de types die bij het casten een kost betalen, castPaysCost).
  if (f.type === "Spell"){
    if (!card || !castPaysCost(card)) return false;
    return matchesConsultFilter(card, { type: "", subtype: f.subtype });
  }
  return matchesConsultFilter(card, f);
}
// Statics van type costDelta (fase 1.2, Statics Fase C + B7): { type:"costDelta", key:"spite"|"action", value:-1, scope,
// filter?: { type ("Spell" = elke speelbare kaart), subtype, theme }, whenExpr? }. Blijvend zolang de bron in play ligt
// (niet verbruikt, in tegenstelling tot de eenmalige ReduceCost). Een whenExpr (B7) maakt de static voorwaardelijk
// (Moth's Wisdom: "while you are Vulnerable, your Fire cards cost 1 less"). Nooit onder 0.
function costDeltaMatches(card, f){
  if (!f) return true;
  if (f.theme && (!card || String(card.theme || "") !== String(f.theme))) return false;
  if (f.type || f.subtype) return costReductionMatches(card, { type: f.type || "", subtype: f.subtype || "" });
  return true;
}
function staticCostDelta(card, casterIdx, players, findCardFn){
  const out = { action: 0, spite: 0, sources: [] };
  if (!players || typeof findCardFn !== "function") return out;
  collectStaticSources(players, findCardFn).forEach(src => {
    (Array.isArray(src.card.statics) ? src.card.statics : []).forEach(s => {
      if (!s || s.type !== "costDelta" || (s.key !== "spite" && s.key !== "action")) return;
      if (!staticModeMatches(s, src.ci) || !costDeltaMatches(card, s.filter)) return;
      if (!staticApplies(s, src.ownerIdx, casterIdx, staticCtx(src, players, findCardFn))) return;
      const v = Number(s.value);
      if (!Number.isFinite(v) || v === 0) return;
      out[s.key] += v;
      out.sources.push({ cardName: src.card.name || "", key: s.key, value: v });
    });
  });
  return out;
}
function effectiveCastCost(card, casterIdx, lingering, players, findCardFn){
  let action = Math.max(0, parseInt(card && card.actionCost, 10) || 0);
  let spite = Math.max(0, parseInt(card && card.spiteCost, 10) || 0);
  const used = [];
  const sd = staticCostDelta(card, casterIdx, players, findCardFn);
  action = Math.max(0, action + sd.action);
  spite = Math.max(0, spite + sd.spite);
  (Array.isArray(lingering) ? lingering : []).forEach(l => {
    if (!l || l.kind !== "costReduction" || l.ownerIdx !== casterIdx || !costReductionMatches(card, l.filter)) return;
    const n = Math.max(0, parseInt(l.amount, 10) || 0);
    if (l.reduceCost === "action") action = Math.max(0, action - n); else spite = Math.max(0, spite - n);
    used.push(l);
  });
  return { action, spite, used, statics: sd.sources };
}

// Ligt er een Rest op de stack (auteur 2026-12-15)? Dan is de beurt aan het aflopen: reageren mag nog, Actions spenderen niet meer.
function restPending(stack){ return (stack || []).some(e => e && e.isRest); }
const REST_PENDING = "De beurt loopt af (Rest ligt op de stack). Je kan enkel nog reageren.";

function checkCastLegality(state, casterIdx, card){
  const { settings, stack, turn, players } = state;
  if (!settings || !settings.enforceCastLegality) return { ok: true };

  if (stack.length === 0){
    if (turn === null || turn === undefined){
      return { ok: false, reason: "Het spel is nog niet gestart — wacht tot beide spelers Ready zijn." };
    }
    if (turn !== casterIdx){
      return { ok: false, reason: `Het is niet jouw beurt (aan zet: ${players[turn] ? players[turn].name : "?"}).` };
    }
  } else {
    // Spelregels par. 3 en 7 (afgedwongen sinds 2026-12-15): enkel een Hex speel je als reactie. Een Incantation, een Manifestation en alles wat
    // Actions kost speel je in je eigen beurt, met een lege stack (freeActionSpending: in je eigen beurt ook met iets op de stack).
    const slow = !!card && (card.type === "Incantation" || card.type === "Manifestation" || (parseInt(card.actionCost, 10) || 0) > 0);
    if (slow && turn !== casterIdx) return { ok: false, reason: `"${card.name || "(naamloos)"}" kan je enkel in je eigen beurt spelen. Reageren doe je met een Hex.` };
    if (slow && restPending(stack)) return { ok: false, reason: REST_PENDING };
    if (slow && !settings.freeActionSpending) return { ok: false, reason: `"${card.name || "(naamloos)"}" kan je enkel met een lege stack spelen.` };
    const top = stack[stack.length - 1];
    // freeActionSpending: de speler die AAN ZET is hoeft niet te wachten tot
    // priority op de stack naar hem terugkeert om nog een kaart te casten —
    // enkel voor die actieve speler, en enkel voor deze ene voorwaarde; de
    // tegenstander (of de actieve speler zelf op een moment dat hij niet aan
    // zet is, bv. als reactie) heeft nog steeds gewoon priority nodig.
    const skipPriorityCheck = settings.freeActionSpending && turn === casterIdx;
    if (!skipPriorityCheck && top.priorityWith !== casterIdx){
      const activeName = players[top.priorityWith] ? players[top.priorityWith].name : "?";
      return { ok: false, reason: `Je hebt momenteel geen priority (die ligt bij ${activeName}) — wacht tot die Resolve klikt of zelf iets cast.` };
    }
  }

  if (castPaysCost(card)){
    // Hiaat 8c: met de kostverlagingen van deze speler (state.lingering).
    const cost = effectiveCastCost(card, casterIdx, state.lingering, players, state.findCardFn);
    const afford = checkAffordable(players[casterIdx], cost.action, cost.spite);
    if (!afford.ok) return afford;
  }

  return { ok: true };
}

// ---- tickSlumberOnce -----------------------------------------------------
// Slumber-mechanisme: enkel getapte (exhausted) in-play kaarten tellen mee.
// Staat er nog een wit Time Counter op, dan gaat er één af; staat de teller
// al op 0 (printed Slumber 0, of afgeteld in een vorige actie), dan wordt de
// kaart meteen ready. Verwerkt het aftikken/readyen voor ÉÉN besteedde actie
// van een speler. Herbruikt door zowel spendAction (klik op "Actions") als
// castCardToStack (elke actie die opgaat aan het casten van een
// Manifestation/Incantation/... simuleert op dezelfde manier een actie, per
// eenheid actionCost) — beide blijven in arena.html.
//
// player: het player-object uit arena.players[idx] (heeft inPlayBody/
// inPlayMind/inPlaySoul-arrays). Muteert de kaart-instances in die arrays
// in-place (zelfde gedrag als voorheen), en geeft enkel het aantal
// afgetikte/geready'de kaarten terug, en (Stap 9a, voor OnReady in Fase D) in
// `readied` WELKE kaarten ready werden: [{ ci, zone }] in verwerkingsvolgorde.
// canReady (optioneel, Hiaat 8d): (ci) => false houdt de kaart exhausted (Public Debate); de witte teller tikt wel af.
function tickSlumberOnce(player, canReady){
  let tickedCount = 0, readiedCount = 0;
  const readied = [], ticked = [];
  ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
    player[zone].forEach(ci => {
      // Big bang (Hiaat 7, Temporal): elke actie haalt een tijdteller van een Temporal-kaart (ook als ze ready is); op 0
      // moet ze naar de discard (expired: de engine verplaatst ze, emitReadiedEvents).
      if (ci.counters && (ci.counters.time || 0) > 0){
        ci.counters.time -= 1;
        ticked.push({ ci, zone, time: true, expired: ci.counters.time === 0 });
      }
      if (!ci.tapped) return;
      if (!ci.counters) ci.counters = freshCounters();
      if ((ci.counters.white || 0) > 0){
        ci.counters.white -= 1;
        tickedCount++;
        // Big bang (Hiaat 3): welke kaarten een tijdteller verloren, voor OnTimeCounterRemoved.
        ticked.push({ ci, zone });
      } else {
        if (canReady && !canReady(ci)) return;
        ci.tapped = false;
        readiedCount++;
        readied.push({ ci, zone });
      }
    });
  });
  return { tickedCount, readiedCount, readied, ticked };
}

// ---- setTappedState (Effecten-specificatie Stap 9a) -------------------------
// Eén plek voor exhaust/ready, voorheen dubbel: inline in de zoom-knop (arena.html)
// en in payCosts (ExhaustSelf). Letterlijk het bestaande gedrag:
//   exhaust: tapped = true; is `slumberApplies` waar (kaart ligt in een zone die
//            tellers toont), dan wordt de witte Time Counter op card.slumber gezet
//            (default 0).
//   ready:   tapped = false; de witte teller blijft ONGEMOEID (wordt door
//            tickSlumberOnce al afgebouwd, of blijft staan bij een handmatige ready).
// Staat de kaart al in de gevraagde toestand, dan verandert er niets (changed:false;
// Fase C, besluit C3). Muteert enkel ci. Geeft { changed, tapped, white } terug.
function setTappedState(ci, card, tapped, slumberApplies){
  if (!ci) return { changed: false, tapped: false, white: 0 };
  const want = !!tapped;
  if (!ci.counters) ci.counters = freshCounters();
  if (!!ci.tapped === want) return { changed: false, tapped: want, white: ci.counters.white || 0 };
  ci.tapped = want;
  if (want && slumberApplies){
    ci.counters.white = (card && parseInt(card.slumber, 10)) || 0;
  }
  return { changed: true, tapped: want, white: ci.counters.white || 0 };
}

// ---- adjustCounterState (Effecten-specificatie Fase C, Stap 9b-2) ------------
// Zet de witte (Time Counter) of zwarte (damage) teller van een kaart-instantie `delta` hoger of
// lager, nooit onder 0 (besluit: geen negatieve teller, geen fout). Muteert enkel ci. Geeft
// { changed, before, after } terug; changed=false bij een onbekende kleur, geen instantie of
// wanneer er niets te verwijderen viel. De zwarte-teller-GEVOLGEN (Vulnerable, dood) zitten hier
// NIET in: die horen bij addCounterToInstance in arena.html (AddCounter black loopt daarlangs).
function adjustCounterState(ci, color, delta){
  if (!ci || (color !== "white" && color !== "black")) return { changed: false, before: 0, after: 0 };
  if (!ci.counters) ci.counters = freshCounters();
  const before = ci.counters[color] || 0;
  const after = Math.max(0, before + (parseInt(delta, 10) || 0));
  ci.counters[color] = after;
  return { changed: after !== before, before, after };
}

// ---- resolveCardTargetRef (Effecten-specificatie Fase C, Stap 9b) -----------
// Welke KAART-instantie is het doelwit van een kaart-effect (Exhaust/Ready, later ook
// AddCounter/RemoveCounter/ReturnToHand/Banish)? Zuiver: leest geen globale state.
//   effect: het effect-object (target). ctx: { trigger, sourceRef, targetRef }.
//   sourceRef = { playerIdx, zone, instanceId } van de kaart die het effect afvuurt, enkel
//     meegegeven door aanroepers die weten waar die ligt (OnResolve/OnEnterPlay/beurt-/rest-triggers).
//   targetRef = het doelwit uit het casten (castCardToStack): { kind:"card", playerIdx, zone, instanceId }
//     of { kind:"zone", ... }.
//   target "self": de bron-kaart, enkel als die in een in-play zone ligt (besluit C2: anders overslaan).
//   target "chosen": enkel bij OnResolve, enkel een KAART in play (eigen of vijandelijke, besluit C5).
// Geeft { ref, reason }: ref = { playerIdx, zone, instanceId } of null met een reden.
function resolveCardTargetRef(effect, ctx){
  ctx = ctx || {};
  const target = effect ? effect.target : "";
  const inPlay = isInPlayZone;
  const valid = (r) => !!r && (r.playerIdx === 0 || r.playerIdx === 1) && !!r.instanceId;
  if (target === "self"){
    const s = ctx.sourceRef;
    if (!valid(s) || !inPlay(s.zone)) return { ref: null, reason: "de bron-kaart ligt op dit moment niet in play" };
    return { ref: { playerIdx: s.playerIdx, zone: s.zone, instanceId: s.instanceId }, reason: "" };
  }
  if (target === "chosen"){
    if (ctx.trigger && !ctx.mass && !["OnResolve", "OnEnterPlay"].includes(ctx.trigger)) return { ref: null, reason: "target \"chosen\" werkt enkel bij OnResolve" };
    const t = ctx.targetRef;
    if (!t) return { ref: null, reason: "geen doelwit gekozen bij het casten (sleep de spell op een kaart in play)" };
    if (t.kind !== "card" || !valid(t)) return { ref: null, reason: "het gekozen doelwit is geen kaart (sleep de spell op een kaart in play)" };
    if (!inPlay(t.zone)) return { ref: null, reason: "het gekozen doelwit ligt niet in play" };
    return { ref: { playerIdx: t.playerIdx, zone: t.zone, instanceId: t.instanceId }, reason: "" };
  }
  return { ref: null, reason: `target "${target}" werkt niet voor een kaart-effect (enkel self of chosen)` };
}

// ---- canMoveCardByEffect (Effecten-specificatie Fase C, Stap 9b-3) ------------
// Mag een EFFECT (ReturnToHand/Banish) deze kaart uit play halen? Zuiver: leest geen globale state.
//   action: "ReturnToHand" | "Banish". card: de kaartdata (findCard) van het doelwit.
// Regels (besluiten C6 + mini-spec 9b-3, vraag 5):
//   - Destiny (fase 1.3, auteur 2026-12-06): mag, maar gaat ALTIJD naar banished (ook bij Destroy/Sacrifice/ReturnToHand/
//     PutOnDeck); performCardMove dwingt dat ook af voor sterven en handmatig slepen.
//   - Wizard: overslaan (een Wizard is geen kaart-instantie in een zone).
//   - Burden in play gedraagt zich als een Manifestation en mag dus wel.
//   - Manifestation/Hex/Incantation/overige: toegestaan.
// De kaart gaat naar de hand resp. de banished-zone van haar EIGENAAR (de aanroeper gebruikt
// daarvoor ref.playerIdx, ook bij een vijandelijke kaart). Geeft { ok, reason, destZone }.
const MOVE_ACTION_DEST = { ReturnToHand: "hand", Banish: "banished", Destroy: "discard", Sacrifice: "discard", PutOnDeck: "deck" };
const MOVE_ACTION_VERB = { ReturnToHand: "naar de hand teruggebracht", Banish: "gebanisht", Destroy: "vernietigd", Sacrifice: "geofferd", PutOnDeck: "op het deck gelegd" };
function canMoveCardByEffect(action, card){
  if (!MOVE_ACTION_DEST[action]) return { ok: false, reason: `de actie "${action}" verplaatst geen kaart`, destZone: null };
  const verb = MOVE_ACTION_VERB[action];
  if (!card) return { ok: false, reason: "de kaartgegevens van het doelwit zijn niet meer beschikbaar", destZone: null };
  if (card.type === "Destiny") return { ok: true, reason: "", destZone: "banished" };
  if (card.type === "Wizard") return { ok: false, reason: `een Wizard kan niet via een effect ${verb} worden`, destZone: null };
  return { ok: true, reason: "", destZone: MOVE_ACTION_DEST[action] };
}

// ---- Manifestation/Destiny permanent-schade & dood ------------------------
// (cfr. Gamerules-specificatie.txt, sectie 2c): elke Manifestation/Destiny
// die in het spel ligt, ligt altijd in exact één van de drie in-play zones
// en kan enkel schade van de overeenkomstige stat krijgen. Zodra de zwarte
// Damage-teller >= die stat, is de permanent Vulnerable/Confused/Forlorn —
// zelfde naamgeving als shieldStatusBadge() in arena.html voor Wizard-
// schilden, maar hier WEL met een gevolg (arena.html se
// addCounterToInstance doodt de kaart bij de volgende schade), in
// tegenstelling tot de puur informatieve Wizard-versie.
const PERMANENT_DAMAGE_LABELS = { inPlayBody: "Vulnerable", inPlayMind: "Confused", inPlaySoul: "Forlorn" };
const PERMANENT_DAMAGE_STATKEY = { inPlayBody: "body", inPlayMind: "mind", inPlaySoul: "soul" };

function permanentTakesZoneDamage(card){
  return !!card && (card.type === "Manifestation" || card.type === "Destiny");
}

// counters (optioneel, Hiaat 8d): de tellers van de instantie; counters.statMods = { body, mind, soul } (tijdelijke
// wijzigingen door Shrinking Ray / Polymorph) tellen mee, nooit onder 0.
function permanentRelevantStat(card, zone, counters){
  const statKey = PERMANENT_DAMAGE_STATKEY[zone];
  if (!statKey) return 0;
  const raw = card[statKey];
  const base = (raw === "" || raw === null || raw === undefined) ? 0 : (parseInt(raw, 10) || 0);
  const mod = (counters && counters.statMods) ? (parseInt(counters.statMods[statKey], 10) || 0) : 0;
  return Math.max(0, base + mod);
}

function isPermanentVulnerable(card, zone, counters){
  if (!permanentTakesZoneDamage(card) || !PERMANENT_DAMAGE_LABELS[zone]) return false;
  const dmg = (counters && counters.black) || 0;
  return dmg >= permanentRelevantStat(card, zone, counters);
}

function permanentStatusLabel(card, zone, counters){
  return isPermanentVulnerable(card, zone, counters) ? PERMANENT_DAMAGE_LABELS[zone] : "";
}

// ---- Blokkeren (ROADMAP 3.2, 2026-12-06) -------------------------------------
// Blokkeermodel (Interpreter-specificatie sectie 3, vragen H/H2/I): wie Wizard-schade krijgt, mag Manifestations en
// Destinies uit de GETROFFEN zone (Body-schade -> Body-zone, ...) offeren. Elke geofferde kaart trekt haar VOLLEDIGE
// relevante stat af (met tijdelijke wijzigingen, nooit onder 0), de schade gaat niet onder nul, over-offeren mag.
// Een geofferde kaart gaat naar de discard; een Destiny wordt gebanisht (algemene regel). Schade zonder type: de
// kaarten mogen uit alle drie de zones komen; bij het nemen telt enkel de zone van het gekozen type.
const BLOCK_ZONE_BY_TYPE = { body: "inPlayBody", mind: "inPlayMind", soul: "inPlaySoul" };
function blockZonesFor(damageType){
  if (BLOCK_ZONE_BY_TYPE[damageType]) return [BLOCK_ZONE_BY_TYPE[damageType]];
  return damageType === "untyped" ? ["inPlayBody", "inPlayMind", "inPlaySoul"] : [];
}
// Mag deze kaart (in deze zone) schade van dit type blokkeren? Zuiver.
function canBlockWith(card, zone, damageType){
  return permanentTakesZoneDamage(card) && blockZonesFor(damageType).includes(zone);
}
// Hoeveel schade blokkeert deze kaart? = haar relevante stat in die zone (statMods tellen mee).
function blockValueOf(card, zone, counters){
  return permanentTakesZoneDamage(card) ? permanentRelevantStat(card, zone, counters) : 0;
}
// Alle kaarten waarmee speler playerIdx deze schade kan blokkeren:
// [{ ref: { playerIdx, zone, instanceId }, cardId, name, value, isDestiny }]. Kaarten met waarde 0 doen niets en vallen weg.
function blockCandidates(player, playerIdx, damageType, findCardFn){
  const out = [];
  if (!player) return out;
  blockZonesFor(damageType).forEach(zone => (player[zone] || []).forEach(ci => {
    const card = findCardFn ? findCardFn(ci.cardId) : null;
    if (!card || !permanentTakesZoneDamage(card)) return;
    const value = blockValueOf(card, zone, ci.counters);
    if (value <= 0) return;
    out.push({ ref: { playerIdx: playerIdx, zone: zone, instanceId: ci.instanceId }, cardId: ci.cardId, name: card.name || "(naamloos)",
      value: value, isDestiny: card.type === "Destiny" });
  }));
  return out;
}
// Som van de blokkeerwaarden van een lijst refs (enkel geldige kandidaten, elke kaart één keer) voor dit type.
function blockTotal(player, playerIdx, damageType, refs, findCardFn){
  const cands = blockCandidates(player, playerIdx, damageType, findCardFn);
  const seen = {};
  return (refs || []).reduce((sum, r) => {
    if (!r || seen[r.instanceId]) return sum;
    const c = cands.find(x => x.ref.instanceId === r.instanceId && x.ref.zone === r.zone);
    if (!c) return sum;
    seen[r.instanceId] = true;
    return sum + c.value;
  }, 0);
}

// ---- banishForWizardDamage -------------------------------------------------
// Gevolg van schade aan een WIZARD (los van de permanent-schaderegel hierboven,
// die geldt voor schade aan een specifieke kaart-instantie): elk schadepunt
// banisht exact 1 kaart, per schadetype uit een vaste bron — Body: top van het
// deck (index 0, zoals drawCard/shift), Mind: willekeurig uit de hand, Soul:
// willekeurig uit de discard (cfr. Interpreter-specificatie sectie 3 stap 3 en
// Gamerules-specificatie.txt 2f punt 3). Schild en offeren zitten er bewust NIET
// in: het schild trekt absorbWithShield (hieronder) eerst af, offeren/blokkeren
// doet de engine daarvoor (blockCandidates hierboven, ROADMAP 3.2).
//
// player: het player-object uit arena.players[idx]. Muteert dat object in-place
// (kaarten gaan naar player.banished, met tapped/counters gereset zoals bij een
// gewone zone-wissel).
//
// OVERFLOW (auteur, 2026-12-06): is de bron leeg, dan loopt de rest van de schade door naar een andere bron, als een lus:
//   Body  -> top van het deck; is het deck leeg, dan wordt eerst de discard in het deck geschud; daarna -> Mind (hand).
//   Mind  -> willekeurig uit de hand; hand leeg -> Body (deck, met schudden).
//   Soul  -> willekeurig uit de discard; discard leeg -> Mind (hand).
// Zo raakt elke schade uiteindelijk deck, discard en hand. Blijft er schade over terwijl alle drie leeg zijn, dan is de
// Wizard verslagen: shortfall > 0 betekent VERLOREN (winconditie: "er moeten kaarten gebanisht worden door schade, maar
// er zijn er niet genoeg"). Een geschudde discard wordt maar een keer per aanroep gemeld (reshuffled = aantal kaarten).
// Geeft { sourceZone, wanted, banished[], fromZones[], counts: {deck, hand, discard}, reshuffled, overflow, shortfall }:
// banished[i] kwam uit fromZones[i]; overflow = er werd uit een andere bron dan de eerste gebanisht.
const WIZARD_DAMAGE_SOURCE_ZONE = { body: "deck", mind: "hand", soul: "discard" };
const WIZARD_DAMAGE_OVERFLOW = { body: "mind", mind: "body", soul: "mind" };

// opts.keepOnShuffle (fase 1.2, Careful): zoveel kaarten blijven bij het schudden in de discard liggen (aanname: de laatst
// gediscarde). Daardoor kan de lus vastlopen (enkel bewaarde kaarten over): na een ronde zonder banish stopt ze.
function banishForWizardDamage(player, damageType, amount, opts){
  const keep = Math.max(0, parseInt(opts && opts.keepOnShuffle, 10) || 0);
  const wanted = Math.max(0, parseInt(amount, 10) || 0);
  const sourceZone = WIZARD_DAMAGE_SOURCE_ZONE[damageType] || null;
  const banished = [], fromZones = [];
  const counts = { deck: 0, hand: 0, discard: 0 };
  let reshuffled = 0;
  if (!sourceZone) return { sourceZone: null, wanted, banished, fromZones, counts, reshuffled, overflow: false, shortfall: wanted };
  const take = (zone, idx) => {
    const ci = player[zone].splice(idx, 1)[0];
    ci.tapped = false;
    ci.counters = freshCounters();
    player.banished.push(ci);
    banished.push(ci);
    fromZones.push(zone);
    counts[zone]++;
  };
  let type = damageType;
  let idle = 0;
  while (banished.length < wanted){
    if (!player.deck.length && !player.hand.length && !player.discard.length) break; // niets meer: verslagen
    if (idle > 3) break; // enkel kaarten over die niet geschud mogen worden (Careful): ook verslagen
    if (type === "body"){
      if (!player.deck.length && player.discard.length > keep){
        const kept = keep ? player.discard.slice(player.discard.length - keep) : [];
        const moved = keep ? player.discard.slice(0, player.discard.length - keep) : player.discard;
        reshuffled += moved.length;
        player.deck = player.deck.concat(moved);
        player.discard = kept;
        shuffleArray(player.deck);
      }
      if (player.deck.length){ take("deck", 0); idle = 0; continue; }
    } else {
      const zone = WIZARD_DAMAGE_SOURCE_ZONE[type];
      if (player[zone].length){ take(zone, Math.floor(Math.random() * player[zone].length)); idle = 0; continue; }
    }
    type = WIZARD_DAMAGE_OVERFLOW[type];
    idle++;
  }
  return { sourceZone, wanted, banished, fromZones, counts, reshuffled,
    overflow: fromZones.some(z => z !== sourceZone), shortfall: wanted - banished.length };
}

// ---- absorbWithShield (Schild-specificatie, 2026-12-05) ----------------------
// Stap 2 van het blokkeer/schild/banish-model (Interpreter-specificatie sectie 3,
// beslist 2026-09-29): schade aan een WIZARD gaat eerst op het schild van het
// overeenkomstige type; de schild-COUNTER zakt met het schadebedrag (nooit onder
// 0) en enkel wat overblijft gaat door naar banishForWizardDamage.
// Muteert player.counters in-place. Geeft { shieldKey, before, absorbed, after,
// rest } terug; een onbekend type of een speler zonder counters absorbeert niets.
function absorbWithShield(player, damageType, amount){
  const wanted = Math.max(0, parseInt(amount, 10) || 0);
  const key = Object.prototype.hasOwnProperty.call(SHIELD_KEY_BY_TYPE, damageType) ? SHIELD_KEY_BY_TYPE[damageType] : null;
  if (!key || !player || !player.counters) return { shieldKey: key, before: 0, absorbed: 0, after: 0, rest: wanted };
  const before = Math.max(0, parseInt(player.counters[key], 10) || 0);
  const absorbed = Math.min(before, wanted);
  player.counters[key] = before - absorbed;
  return { shieldKey: key, before, absorbed, after: before - absorbed, rest: wanted - absorbed };
}


// ---- Inflict (Inflict-specificatie (Burden-infliction).txt, 2026-11-07) ------
// Pure hulpfuncties voor de actie "Inflict" en de rest-triggers. Net als de rest
// van dit bestand lezen/schrijven ze geen globale arena-state.

// collectRestTriggerSources: alle kaarten in een in-play zone die een rest-trigger
// kunnen afvuren. OnRest -> kaarten van de speler die rust; OnOpponentRest ->
// kaarten van elke ANDERE speler. Vaste volgorde (Body, Mind, Soul, daarna
// arrayvolgorde) zodat alle kaarten allemaal vuren zonder keuze (besluit 4).
// Geeft [{ ci, ownerIdx, zone }] terug; de aanroeper zoekt de kaartdata op.
// Exhausted kaarten tellen mee; hand/deck/discard niet.
// Hiaat 8d (auteur: een Newt verliest haar effecten): een kaart-instantie met counters.suppressed doet niets.
function instanceSuppressed(ci){ return !!(ci && ci.counters && ci.counters.suppressed); }

function collectRestTriggerSources(players, restingIdx, triggerName){
  const sources = [];
  if (triggerName !== "OnRest" && triggerName !== "OnOpponentRest") return sources;
  (players || []).forEach((player, ownerIdx) => {
    if (!player) return;
    const wanted = triggerName === "OnRest" ? ownerIdx === restingIdx : ownerIdx !== restingIdx;
    if (!wanted) return;
    ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
      (player[zone] || []).forEach(ci => { if (!instanceSuppressed(ci)) sources.push({ ci, ownerIdx, zone }); });
    });
  });
  return sources;
}

// resolveInflictTargetIdx: wie is het slachtoffer van een Inflict-effect?
// effect: het effect-object (target). ctx: { casterIdx, triggeringIdx, targetRef }.
// Geeft { idx, reason }: idx is de speler-index, of null met een reden in `reason`.
// 2 spelers: "de andere speler" = 1 - idx.
function resolveInflictTargetIdx(effect, ctx){
  ctx = ctx || {};
  const other = (i) => (i === 0 ? 1 : 0);
  const has = (i) => i === 0 || i === 1;
  const target = effect ? effect.target : "";
  if (target === "chosen"){
    const ref = ctx.targetRef;
    if (!ref || !has(ref.playerIdx)) return { idx: null, reason: "geen doelwit gekozen bij het casten (sleep de spell op een kaart of een In Play-zone)" };
    return { idx: ref.playerIdx, reason: "" };
  }
  if (target === "opponent" || target === "opponentActiveWizard" || target === "nemesis"){
    if (!has(ctx.casterIdx)) return { idx: null, reason: "onbekende caster" };
    return { idx: other(ctx.casterIdx), reason: "" };
  }
  if (target === "controller" || target === "ownActiveWizard"){
    if (!has(ctx.casterIdx)) return { idx: null, reason: "onbekende caster" };
    return { idx: ctx.casterIdx, reason: "" };
  }
  if (target === "triggeringPlayer"){
    if (!has(ctx.triggeringIdx)) return { idx: null, reason: "target \"triggeringPlayer\" werkt enkel bij een rest-trigger" };
    return { idx: ctx.triggeringIdx, reason: "" };
  }
  return { idx: null, reason: `target "${target}" wordt nog niet ondersteund` };
}

// applyInflict: zet `count` verse instanties van de Burden in de discard van de
// speler (altijd de discard, besluit 1; onbeperkte voorraad, besluit 5). Muteert
// player.discard in-place en geeft de nieuwe instanties terug. De Burden wordt
// GEPLAATST, niet gecast of gediscard: zijn eigen OnResolve/OnDiscard-effecten
// vuren hier dus niet.
function applyInflict(player, burdenCardId, count){
  const created = [];
  const n = Math.max(0, parseInt(count, 10) || 0);
  if (!player || !burdenCardId) return created;
  for (let i = 0; i < n; i++){
    const ci = { instanceId: uid(), cardId: burdenCardId, tapped: false, counters: freshCounters() };
    player.discard.push(ci);
    created.push(ci);
  }
  return created;
}

// ---- Effecten-traject (Effecten-specificatie.txt, 2026-11-20) -----------------
// Pure hulpfuncties voor directe acties, turn-triggers en de cost-interpreter.
// Zelfde ontwerpprincipe als de rest van dit bestand: alle state komt expliciet
// binnen, niets leest of schrijft de globale arena.

// collectTurnTriggerSources: alle kaarten in de in-play zones van één speler, voor
// StartOfTurn/EndOfTurn (enkel de kaarten van de speler wiens beurt het is).
// Vaste volgorde (Body, Mind, Soul, daarna arrayvolgorde); exhausted kaarten tellen
// mee, hand/deck/discard niet. Geeft [{ ci, ownerIdx, zone }] terug.
function collectTurnTriggerSources(players, ownerIdx){
  const sources = [];
  const player = (players || [])[ownerIdx];
  if (!player) return sources;
  ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
    (player[zone] || []).forEach(ci => { if (!instanceSuppressed(ci)) sources.push({ ci, ownerIdx, zone }); });
  });
  return sources;
}

// applyGain: verhoogt counters.actions of counters.spite met `amount` (>= 0) en geeft
// de nieuwe stand terug. Geeft null bij een onbekende teller of een speler zonder
// counters. Slumber tikt hier NIET af: dat gebeurt enkel bij het BESTEDEN van acties.
function applyGain(player, counterKey, amount){
  if (!player || !player.counters) return null;
  if (counterKey !== "actions" && counterKey !== "spite") return null;
  const n = Math.max(0, parseInt(amount, 10) || 0);
  player.counters[counterKey] = (player.counters[counterKey] || 0) + n;
  return player.counters[counterKey];
}

// applyShieldChange (Effecten-specificatie Fase C, Stap 9b-4, ModifyShield): verhoogt (delta > 0) of
// verlaagt (delta < 0) het schild van een Wizard. type = "body" | "mind" | "soul" (zelfde sleutels als
// damageType); het schild leeft in player.counters.bodyShield/mindShield/soulShield. Nooit onder 0, geen
// maximum (besluit C1). Een ontbrekende teller telt als 0. Muteert enkel player.counters. Geeft
// { changed, before, after, key } terug; key = de tellernaam, of null bij een onbekend type of een speler
// zonder counters (dan changed:false). Bij schade trekt absorbWithShield het schild af (2026-12-05).
const SHIELD_KEY_BY_TYPE = { body: "bodyShield", mind: "mindShield", soul: "soulShield" };

function applyShieldChange(player, type, delta){
  // Eigen-sleutel-check: een type als "constructor" of "toString" mag nooit een (geerfde) functie als tellernaam opleveren.
  const key = Object.prototype.hasOwnProperty.call(SHIELD_KEY_BY_TYPE, type) ? SHIELD_KEY_BY_TYPE[type] : null;
  if (!key || !player || !player.counters) return { changed: false, before: 0, after: 0, key: null };
  const before = Math.max(0, parseInt(player.counters[key], 10) || 0);
  const after = Math.max(0, before + (parseInt(delta, 10) || 0));
  player.counters[key] = after;
  return { changed: after !== before, before, after, key };
}

// applyStatChange (Statics-specificatie besluit 5, ModifyStat, 2026-12-02): verhoogt of verlaagt de BASIS-stat van een
// speler (counters.bodyStat/mindStat/soulStat) blijvend; nooit onder 0, geen maximum. Statics zitten hier NIET in (die
// worden bij het lezen opgeteld, zie effectiveStat). Zelfde teruggavevorm als applyShieldChange.
const STAT_KEY_BY_TYPE = { body: "bodyStat", mind: "mindStat", soul: "soulStat" };

function applyStatChange(player, type, delta){
  const key = Object.prototype.hasOwnProperty.call(STAT_KEY_BY_TYPE, type) ? STAT_KEY_BY_TYPE[type] : null;
  if (!key || !player || !player.counters) return { changed: false, before: 0, after: 0, key: null };
  const before = Math.max(0, parseInt(player.counters[key], 10) || 0);
  const after = Math.max(0, before + (parseInt(delta, 10) || 0));
  player.counters[key] = after;
  return { changed: after !== before, before, after, key };
}

// ---------- Statics (Statics-specificatie, Stap 2, 2026-12-02) ----------
// Passieve effecten uit het kaartveld statics[]. Pure functies: players en findCardFn komen als argument, er wordt niets
// gemuteerd. Een static geldt zolang de bronkaart in een in-play zone ligt; exhausted/Vulnerable tellen mee (vraag 5).

// Alle in-play kaarten van BEIDE spelers (scope kan elke kant raken), in vaste volgorde: speler 0 dan 1, per speler
// Body, Mind, Soul, daarna arrayvolgorde. Geeft [{ ci, ownerIdx, zone, card }] (card = findCardFn(ci.cardId), kaarten
// zonder opzoekbare data worden overgeslagen).
// Modus (Hiaat 7, big bang: Familiar "Choose a Familiar"): een static of effect met een `mode` telt enkel als de kaart bij
// het casten die modus kreeg (ci.chosenMode).
function staticModeMatches(s, ci){
  if (!s || s.mode === undefined || s.mode === null || s.mode === "") return true;
  return !!ci && ci.chosenMode === s.mode;
}
function collectStaticSources(players, findCardFn){
  const find = typeof findCardFn === "function" ? findCardFn : () => null;
  const out = [];
  (players || []).forEach((player, ownerIdx) => {
    if (!player) return;
    ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
      (player[zone] || []).forEach(ci => {
        const card = (ci && !instanceSuppressed(ci)) ? find(ci.cardId) : null;
        if (card) out.push({ ci, ownerIdx, zone, card });
      });
    });
  });
  return out;
}

// Bewaker tegen een lus (Expressietaal Stap 6, vraag 2): een static-conditie die stat() leest roept sumStatics aan, dat weer
// staticApplies. Zolang er een static-conditie geëvalueerd wordt, tellen conditionele statics (met whenExpr) niet mee: de
// conditie ziet de basis plus de onvoorwaardelijke statics. Elke keer dat dit een static kost die er echt toe doet, komt er
// een notitie (eenmalig per paar kaarten) die de engine bij het eerstvolgende opslaan in het log zet (takeStaticGuardNotes).
let STATIC_COND_DEPTH = 0;
let STATIC_COND_READER = "";
const STATIC_GUARD_NOTES = new Map();
function takeStaticGuardNotes(){
  const out = Array.from(STATIC_GUARD_NOTES.values());
  STATIC_GUARD_NOTES.clear();
  return out;
}

// Telt een static mee voor speler playerIdx? Alleen bekende (type, key), geldige scope en een LEGE condition (besluit 2:
// de vrije tekst blokkeert nog altijd). Een whenExpr (Stap 6) wordt geëvalueerd als ctx = { players, findCardFn, card,
// sourceRef } meekomt (de bronkaart en haar plek); zonder ctx blijft het oude gedrag: een static met whenExpr telt niet mee.
function staticApplies(s, ownerIdx, playerIdx, ctx){
  if (!s || typeof s !== "object") return false;
  if (typeof STATIC_KEYS_BY_TYPE !== "undefined"){
    const keys = STATIC_KEYS_BY_TYPE[s.type];
    if (!keys) return false;
    if (keys.length && !keys.includes(s.key)) return false;
  }
  if (s.condition && String(s.condition).trim()) return false;
  if (s.whenExpr !== undefined && s.whenExpr !== null){
    if (!ctx || typeof evalConditionChecked !== "function" || typeof EXPR_SUPPORT === "undefined" || !EXPR_SUPPORT.whenExpr) return false;
    const cardName = (ctx.card && ctx.card.name) || "(naamloos)";
    if (STATIC_COND_DEPTH > 0){
      STATIC_GUARD_NOTES.set(STATIC_COND_READER + "\u0001" + cardName, { reader: STATIC_COND_READER, skipped: cardName });
      return false;
    }
    STATIC_COND_DEPTH++;
    const prevReader = STATIC_COND_READER;
    STATIC_COND_READER = cardName;
    let res;
    try {
      res = evalConditionChecked(s.whenExpr, { players: ctx.players, controllerIdx: ownerIdx, findCardFn: ctx.findCardFn, sourceCard: ctx.card || null, sourceRef: ctx.sourceRef || null });
    } finally { STATIC_COND_DEPTH--; STATIC_COND_READER = prevReader; }
    if (!res.ok || !res.value) return false;
  }
  if (s.scope === "allPlayers") return true;
  if (s.scope === "opponent") return ownerIdx !== playerIdx;
  return ownerIdx === playerIdx; // "controller" (default)
}

// De evaluatiecontext van een static: de bronrij van collectStaticSources plus de spelers (Stap 6).
function staticCtx(src, players, findCardFn){
  return { players: players, findCardFn: findCardFn, card: src.card, sourceRef: { playerIdx: src.ownerIdx, zone: src.zone, instanceId: src.ci.instanceId } };
}

// Som van alle toepasselijke statics van dit type/key voor speler playerIdx. Negatief toegestaan, geen afkapping hier.
// Geeft { total, sources: [{ cardName, value }] } (sources voor een tooltip).
function sumStatics(players, playerIdx, type, key, findCardFn){
  let total = 0;
  const sources = [];
  collectStaticSources(players, findCardFn).forEach(src => {
    (Array.isArray(src.card.statics) ? src.card.statics : []).forEach(s => {
      if (!s || s.type !== type || (key !== undefined && key !== null && s.key !== key)) return;
      if (!staticModeMatches(s, src.ci)) return;
      if (!staticApplies(s, src.ownerIdx, playerIdx, staticCtx(src, players, findCardFn))) return;
      const v = Number(s.value);
      if (!Number.isFinite(v) || v === 0) return;
      total += v;
      sources.push({ cardName: src.card.name || "", value: v });
    });
  });
  return { total, sources };
}

// Effectieve stat = max(0, basis + statics). Basis = counters.bodyStat/mindStat/soulStat. Onbekende key: 0.
function effectiveStat(players, playerIdx, key, findCardFn){
  const ck = Object.prototype.hasOwnProperty.call(STAT_KEY_BY_TYPE, key) ? STAT_KEY_BY_TYPE[key] : null;
  const player = (players || [])[playerIdx];
  if (!ck || !player || !player.counters) return 0;
  const base = Math.max(0, parseInt(player.counters[ck], 10) || 0);
  return Math.max(0, base + sumStatics(players, playerIdx, "stat", key, findCardFn).total);
}

// Voor de weergave (besluit 4): { base, effective, direction } met direction "up" | "down" | "none" (groen/rood/gewoon).
function statDisplayInfo(players, playerIdx, key, findCardFn){
  const ck = Object.prototype.hasOwnProperty.call(STAT_KEY_BY_TYPE, key) ? STAT_KEY_BY_TYPE[key] : null;
  const player = (players || [])[playerIdx];
  const base = (ck && player && player.counters) ? Math.max(0, parseInt(player.counters[ck], 10) || 0) : 0;
  const effective = effectiveStat(players, playerIdx, key, findCardFn);
  return { base, effective, direction: effective > base ? "up" : (effective < base ? "down" : "none") };
}

// Effectieve limiet (handSize/spiteCap) = max(0, base + statics van type "limit"). base komt van de aanroeper.
function effectiveLimit(players, playerIdx, key, base, findCardFn){
  const b = Math.max(0, parseInt(base, 10) || 0);
  return Math.max(0, b + sumStatics(players, playerIdx, "limit", key, findCardFn).total);
}

// ---------- Statics Fase B (Statics-Fase-B-specificatie.txt, 2026-12-02) ----------
// Aantal Actions dat een rust oplevert: effectieve Body-stat + som van de statics type "restActions" (besluit B1: een
// aparte delta, los van de Body-stat zodat Body-vergelijkingen niet meeschuiven). Nooit onder 0. Geen statics = effectieve Body-stat.
function effectiveRestActions(players, playerIdx, findCardFn){
  return Math.max(0, effectiveStat(players, playerIdx, "body", findCardFn) + sumStatics(players, playerIdx, "restActions", undefined, findCardFn).total);
}

// Is de hand van speler ownerIdx onthuld (besluit B5: dan ziet ELKE speler de inhoud)? Een static type "rule" met key
// "handRevealed" en een scope die ownerIdx raakt (controller = de eigenaar van de bronkaart, opponent = de tegenstander,
// allPlayers = beide). Bij een rule betekent een lege/0-waarde "aan" (de waarde is niet van belang). Zelfde regels als de
// andere statics: enkel kaarten in play, exhausted telt mee, een static met condition wordt niet toegepast.
// Geeft { revealed, sources: [kaartnamen] }. Muteert niets.
function handRevealInfo(players, ownerIdx, findCardFn){
  const sources = [];
  collectStaticSources(players, findCardFn).forEach(src => {
    (Array.isArray(src.card.statics) ? src.card.statics : []).forEach(s => {
      if (!s || s.type !== "rule" || s.key !== "handRevealed") return;
      if (!staticApplies(s, src.ownerIdx, ownerIdx, staticCtx(src, players, findCardFn))) return;
      sources.push(src.card.name || "");
    });
  });
  return { revealed: sources.length > 0, sources };
}

// canPayCosts: kan deze speler/kaart de costs[] van een activated ability betalen?
// Muteert niets. Geeft { ok:true } of { ok:false, reason }.
//   costs: array van { type, value } (COST_TYPE_LIST, card-data.js)
//   player: arena.players[idx]; ci: de kaart-instantie van de bron; card: de
//   kaartdata (findCard); zone: de zone waarin de bron nu ligt (bv. "inPlayBody").
// ExhaustSelf: kaart ligt in play en is ready. SelfVulnerable: kaart is een
// Manifestation/Destiny in play die nog NIET Vulnerable/Confused/Forlorn is
// (Effecten-specificatie vraag 2). Discard: nog niet ondersteund.
// Discard als kost (fase 1.2): hoeveel kaarten in de hand passen bij het filter van de kost ({ type, subtype }).
function discardCostPool(player, filter, findCardFn){
  const f = filter || {};
  const fc = typeof findCardFn === "function" ? findCardFn : (typeof findCard === "function" ? findCard : null);
  return ((player && player.hand) || []).filter(h => {
    if (!f.type && !f.subtype) return true;
    const c = fc ? fc(h.cardId) : null;
    if (!c) return false;
    if (f.type && c.type !== f.type) return false;
    if (f.subtype && !(c.subtypes || []).includes(f.subtype)) return false;
    return true;
  });
}
function canPayCosts(costs, player, ci, card, zone, findCardFn){
  const list = Array.isArray(costs) ? costs : [];
  let needSpite = 0, needAction = 0;
  const discardNeed = [];
  let exhaust = false, vulnerable = false;
  for (const c of list){
    const value = Math.max(0, parseInt(c && c.value, 10) || 0);
    switch (c && c.type){
      case "ExhaustSelf": exhaust = true; break;
      case "Spite": needSpite += value; break;
      case "Action": needAction += value; break;
      case "SelfVulnerable": vulnerable = true; break;
      // Big bang (Hiaat 7): de bronkaart offeren (Diary, Lotus Leaves). Enkel een kaart in play.
      case "SacrificeSelf": if (!ci || !card || !isInPlayZone(zone)) return { ok: false, reason: "Enkel een kaart in play kan zichzelf offeren." }; break;
      case "Discard": discardNeed.push({ value: value, filter: c.filter || null }); break;
      default: return { ok: false, reason: `Onbekende cost "${c && c.type}".` };
    }
  }
  if (discardNeed.length){
    const total = discardNeed.reduce((a, d) => a + d.value, 0);
    const f = discardNeed[0].filter;
    const have = discardCostPool(player, f, findCardFn).filter(h => !ci || h.instanceId !== ci.instanceId).length;
    if (have < total) return { ok: false, reason: `Je moet ${total} ${f && f.type ? f.type : "kaart"}${total > 1 ? "(en)" : ""} uit je hand kunnen discarden.` };
  }
  const inPlay = isInPlayZone(zone);
  if (exhaust || vulnerable){
    if (!ci || !card) return { ok: false, reason: "Geen bron-kaart om te betalen." };
    if (!inPlay) return { ok: false, reason: "Deze cost kan enkel betaald worden door een kaart die in play ligt." };
  }
  if (exhaust && ci.tapped) return { ok: false, reason: "De kaart is al exhausted." };
  if (vulnerable){
    if (!permanentTakesZoneDamage(card)) return { ok: false, reason: "Enkel een Manifestation of Destiny kan zichzelf Vulnerable maken." };
    if (isPermanentVulnerable(card, zone, ci.counters)) return { ok: false, reason: `De kaart is al ${permanentStatusLabel(card, zone, ci.counters)}.` };
  }
  if (needSpite > 0 || needAction > 0){
    if (!player || !player.counters) return { ok: false, reason: "Geen speler om kosten van te betalen." };
    const afford = checkAffordable(player, needAction, needSpite);
    if (!afford.ok) return afford;
  }
  return { ok: true };
}

// payCosts: betaalt de costs[] en muteert player/ci in-place. Controleert zelf EERST
// canPayCosts (bij falen: { ok:false, reason } en NIETS gemuteerd), zodat een
// aanroeper nooit een half-betaalde ability overhoudt.
// Volgorde (Effecten-specificatie vraag 1): Spite, Action (elke actie tikt Slumber af,
// beslist 2026-11-20), SelfVulnerable, en ExhaustSelf ALTIJD ALS LAATSTE — anders
// readiet de tick van een Action-cost de bron-kaart zelf meteen weer.
// Geeft { ok:true, tickedCount, readiedCount, parts[] } terug; parts zijn leesbare
// stukjes voor de logregel (bv. "2⚡", "1🔥", "Vulnerable", "⤵ Exhaust").
// Discard-kost: payCosts zelf discardt NIET (dat moet via de engine, zodat OnDiscard en de Burden-stack lopen); het geeft
// discard: [{ value, filter }] terug en de engine kiest de kaart(en) en discardt ze (game-engine.js payDiscardCosts).
function payCosts(costs, player, ci, card, zone, canReady, findCardFn){
  const check = canPayCosts(costs, player, ci, card, zone, findCardFn);
  if (!check.ok) return check;
  const list = Array.isArray(costs) ? costs : [];
  const discard = list.filter(c => c && c.type === "Discard").map(c => ({ value: Math.max(0, parseInt(c.value, 10) || 0), filter: c.filter || null }));
  let spite = 0, action = 0, exhaust = false, vulnerable = false, sacrifice = false;
  list.forEach(c => {
    const value = Math.max(0, parseInt(c.value, 10) || 0);
    if (c.type === "Spite") spite += value;
    else if (c.type === "Action") action += value;
    else if (c.type === "ExhaustSelf") exhaust = true;
    else if (c.type === "SelfVulnerable") vulnerable = true;
    else if (c.type === "SacrificeSelf") sacrifice = true;
  });
  const parts = [];
  let tickedCount = 0, readiedCount = 0;
  const readied = []; // Fase D (OnReady): welke kaarten door de Slumber-tikken ready werden, [{ ci, zone }]
  const ticked = []; // Big bang (OnTimeCounterRemoved): welke kaarten een tijdteller verloren
  // Spite en Actions betalen (incl. Slumber-tikken) via de gedeelde spendResources, dezelfde plek die
  // ook het casten van een kaart en een klik op "Actions" gebruiken.
  const spent = spendResources(player, spite, action, canReady);
  tickedCount += spent.tickedCount;
  readiedCount += spent.readiedCount;
  spent.readied.forEach(x => readied.push(x));
  (spent.ticked || []).forEach(x => ticked.push(x));
  spent.parts.forEach(p => parts.push(p));
  if (vulnerable){
    if (!ci.counters) ci.counters = freshCounters();
    ci.counters.black = permanentRelevantStat(card, zone, ci.counters);
    parts.push(permanentStatusLabel(card, zone, ci.counters) || "Vulnerable");
  }
  let exhausted = false; // Fase D (OnExhausted): de bron-kaart werd door deze betaling echt exhausted
  if (exhaust){
    exhausted = setTappedState(ci, card, true, true).changed;
    parts.push("⤵ Exhaust");
  }
  // actions (Hiaat 3): aantal betaalde Actions, voor OnActionTaken.
  if (sacrifice) parts.push("🗡 Sacrifice");
  discard.forEach(d => parts.push(`🗑️ Discard ${d.value}${d.filter && d.filter.type ? " " + d.filter.type : ""}`));
  return { ok: true, tickedCount, readiedCount, parts, readied, ticked, exhausted, actions: action, sacrifice: sacrifice, discard: discard };
}

// resolveAbilityTargetIdx (Stap 7): speler-index waarop een activated ability (isAbility-entry)
// mikt, bepaald bij Resolve. Hergebruikt resolveInflictTargetIdx; "opponentZone" (enkel Damage)
// telt als de tegenstander. Geeft { idx, reason } (idx null = overslaan, reason = uitleg).
function resolveAbilityTargetIdx(effect, casterIdx){
  if (!effect) return { idx: null, reason: "geen effect" };
  if (effect.target === "opponentZone"){
    if (effect.action !== "Damage") return { idx: null, reason: "target opponentZone werkt enkel voor Damage" };
    return resolveInflictTargetIdx({ target: "opponent" }, { casterIdx });
  }
  if (!["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"].includes(effect.target)){
    return { idx: null, reason: `target ${effect.target} wordt bij een ability nog niet ondersteund` };
  }
  return resolveInflictTargetIdx(effect, { casterIdx });
}

// describeAbilityEffect (Stap 7): korte leesbare tekst van een activated effect, voor de knop
// in de zoom-overlay en de stack-entry. Muteert niets. Voorbeeld: "Draw 2 → controller".
function describeAbilityEffect(eff, burdenName){
  if (!eff) return "";
  const v = Math.max(0, parseInt(eff.value, 10) || 0);
  const what = eff.action === "Damage" ? `${v} ${eff.damageType || "?"}-schade`
    : eff.action === "Inflict" ? `${v}× Burden${burdenName ? ` "${burdenName}"` : ""}`
    : (eff.action === "PreventDamage" && eff.preventAll) ? "volgende schade negeren"
    : eff.action === "ReduceCost" ? `volgende ${(eff.reduceFilter && (eff.reduceFilter.subtype || eff.reduceFilter.type)) || "kaart"} kost ${v} ${eff.reduceCost === "action" ? "Action(s)" : "Spite"} minder`
    : `${eff.action || "?"} ${v}`;
  const who = eff.target === "opponentZone" ? "opponent" : (eff.target || "?");
  return `${what} → ${who}`;
}

// describeCosts (Effecten-specificatie Stap 6): leesbare lijst van costs[] voor knoppen en hints,
// in dezelfde BETAALVOLGORDE als payCosts (Spite, Action, Discard, SelfVulnerable, ExhaustSelf),
// waarden van dezelfde soort opgeteld, waarde 0 telt niet. Muteert niets. Geeft een array van
// strings terug; join(", ") voor weergave.
function describeCosts(costs){
  const list = Array.isArray(costs) ? costs : [];
  let spite = 0, action = 0, discard = 0, exhaust = false, vulnerable = false;
  list.forEach(c => {
    const value = Math.max(0, parseInt(c && c.value, 10) || 0);
    switch (c && c.type){
      case "Spite": spite += value; break;
      case "Action": action += value; break;
      case "Discard": discard += value; break;
      case "SelfVulnerable": vulnerable = true; break;
      case "ExhaustSelf": exhaust = true; break;
    }
  });
  const parts = [];
  if (spite > 0) parts.push(`${spite}🔥`);
  if (action > 0) parts.push(`${action}⚡`);
  if (discard > 0) parts.push(`${discard}× Discard`);
  if (vulnerable) parts.push("zichzelf Vulnerable");
  if (exhaust) parts.push("⤵ Exhaust");
  return parts;
}

// ---- Reactieve triggers (Effecten-specificatie Fase D, Stap 10, 2026-11-24) -------------
// OnExhausted / OnReady / OnDamaged / OnBanish vuren voor DE KAART DIE HET OVERKOMT (D3) en enkel bij
// automatische bronnen (D2). De arena zet een gebeurtenis in een wachtrij (D7) en handelt die af nadat het
// huidige effecten-blok klaar is. Gebeurtenissen die door een reactief effect zelf veroorzaakt worden vuren
// geen reactieve triggers meer (D1, REACTIVE_MAX_DEPTH = 1). Deze hulpfuncties zijn puur: ze lezen geen
// globale arena-state.
// OnEnterHand (Consult-spec C5b, 2026-11-27): de kaart zelf komt in een hand (trekken, Consult naar de hand, ReturnToHand).
const REACTIVE_TRIGGERS = ["OnExhausted", "OnReady", "OnDamaged", "OnBanish", "OnEnterHand", "OnAttack", "OnDies", "OnSacrificed", "OnTimeCounterRemoved"];
const REACTIVE_MAX_DEPTH = 1;

// De trigger-effecten van een kaart voor een bepaalde trigger (effects = getEffectiveEffects(card)).
function reactiveEffectsOf(effects, trigger){
  return (Array.isArray(effects) ? effects : []).filter(e => e && e.kind === "trigger" && e.trigger === trigger);
}

// Moet deze gebeurtenis in de wachtrij? opts: { enabled (instelling reactiveEffects), trigger, effects,
// depth (diepte van het effect dat dit veroorzaakt; 0 = niet door een reactief effect), maxDepth }.
// Geeft { queue, code } terug; code: "" (in de rij), "onbekend" (geen reactieve trigger), "uit" (instelling
// uit), "geen-effect" (de kaart heeft er geen effect voor: stil niets doen) of "diepte" (te diep: de arena
// logt dan een reactief-skip). "diepte" wordt enkel teruggegeven als de kaart wel een effect heeft.
function decideReactiveEvent(opts){
  opts = opts || {};
  if (!REACTIVE_TRIGGERS.includes(opts.trigger)) return { queue: false, code: "onbekend" };
  if (!opts.enabled) return { queue: false, code: "uit" };
  if (reactiveEffectsOf(opts.effects, opts.trigger).length === 0) return { queue: false, code: "geen-effect" };
  const parsedMax = parseInt(opts.maxDepth, 10);
  const maxDepth = Number.isFinite(parsedMax) ? parsedMax : REACTIVE_MAX_DEPTH;
  const depth = Math.max(0, parseInt(opts.depth, 10) || 0);
  if (depth >= maxDepth) return { queue: false, code: "diepte" };
  return { queue: true, code: "" };
}

// Een wachtrij-item. sourceRef = { playerIdx, zone, instanceId } van de kaart (voor target "self"), of null
// als de kaart niet in play ligt (OnBanish). Geeft null bij een ongeldige trigger of ontbrekende gegevens.
function makeReactiveEvent(trigger, ownerIdx, cardId, sourceRef, depth){
  if (!REACTIVE_TRIGGERS.includes(trigger)) return null;
  if (ownerIdx !== 0 && ownerIdx !== 1) return null;
  if (!cardId) return null;
  const ok = sourceRef && (sourceRef.playerIdx === 0 || sourceRef.playerIdx === 1) && sourceRef.instanceId;
  return {
    trigger: trigger,
    ownerIdx: ownerIdx,
    cardId: cardId,
    sourceRef: ok ? { playerIdx: sourceRef.playerIdx, zone: sourceRef.zone, instanceId: sourceRef.instanceId } : null,
    depth: Math.max(0, parseInt(depth, 10) || 0)
  };
}

// Haalt het EERSTE item uit de wachtrij dat aan het filter voldoet (zonder filter: het eerste item) en geeft
// het terug; null als er niets (meer) is. Muteert de rij (FIFO, D7).
function dequeueReactiveEvent(queue, filter){
  if (!Array.isArray(queue)) return null;
  for (let i = 0; i < queue.length; i++){
    if (!filter || filter(queue[i])) return queue.splice(i, 1)[0];
  }
  return null;
}

// ---- Consult (Consult-specificatie.txt, 2026-11-27) -----------------------------------------------
// Pure hulpfuncties voor het effect "Consult" (kijk naar kaarten van een zone, kies er enkele, verplaats ze). Net als de
// rest van dit bestand lezen/schrijven ze geen globale arena-state: players en een findCard-functie komen als argument
// binnen. De CONSULT_*-lijsten staan in shared/card-data.js.
//
// Entry (isConsult, een wachtende spelerskeuze op de stack):
//   { instanceId, isConsult:true, sourceCardId, sourceLabel, casterIdx, ownerIdx, zone, from, count, action, rest,
//     filter:{type,subtype}, shown:[instanceIds], pickable:[instanceIds], pickMin, pickMax, manual, priorityWith }
//   - shown: de bekeken kaarten (momentopname); pickable: het deel dat gekozen mag worden (filter).
//   - pickMin/pickMax zijn al teruggebracht tot wat mogelijk is (nooit meer dan pickable.length); pickMax 0 = enkel kijken.
//   - action: een van CONSULT_ACTION_LIST, of "any" (handmatig): dan kiest de speler de bestemming in de decision.
// Decision (puur data, dus ook door een toekomstige host uitvoerbaar): { picks:[instanceIds in gekozen volgorde], action? }.
// Bestemmingen zijn altijd de zones van de EIGENAAR van de bekeken zone (ownerIdx).

// Past een kaart bij het filter? Geen filter = alles. Een onbekende (verwijderde) kaart past enkel zonder filter.
function matchesConsultFilter(card, filter){
  const f = filter || {};
  const type = f.type || "";
  const subtype = String(f.subtype || "").trim().toLowerCase();
  if (!type && !subtype) return true;
  if (!card) return false;
  if (type && card.type !== type) return false;
  if (subtype && !(card.subtypes || []).some(s => String(s).toLowerCase() === subtype)) return false;
  return true;
}

// Welke kaarten worden getoond? Deck: de top (index 0 = bovenste) of de onderkant, `count` stuks of "all". Andere zones:
// altijd alles (count genegeerd). Geeft instanceIds terug in zone-volgorde.
function consultWindow(list, zone, from, count){
  const arr = Array.isArray(list) ? list : [];
  if (zone !== "deck") return arr.map(ci => ci.instanceId);
  const n = (count === "all" || count === null || count === undefined) ? arr.length : Math.max(0, parseInt(count, 10) || 0);
  const slice = from === "bottom" ? arr.slice(Math.max(0, arr.length - n)) : arr.slice(0, n);
  return slice.map(ci => ci.instanceId);
}

// Bouwt een isConsult-entry uit een spec: { casterIdx, ownerIdx, zone, from, count, all, pickMin, pickMax, action, rest,
// filter, sourceCardId, sourceLabel, manual }. Geeft { entry, reason }: entry null (met reden) als er niets te bekijken
// valt of de spec ongeldig is. Te weinig kaarten is geen fout: pickMax/pickMin worden teruggebracht tot wat kan.
function planConsultEntry(spec, players, findCardFn){
  spec = spec || {};
  const owner = (players || [])[spec.ownerIdx];
  if (!owner) return { entry: null, reason: "onbekende speler" };
  if (!CONSULT_ZONE_LIST.includes(spec.zone)) return { entry: null, reason: `onbekende zone "${spec.zone}"` };
  const action = (spec.action === "any" || CONSULT_ACTION_LIST.includes(spec.action)) ? spec.action : null;
  if (!action) return { entry: null, reason: "geen bestemming ingesteld voor de gekozen kaarten" };
  const rest = CONSULT_REST_LIST.includes(spec.rest) ? spec.rest : "stay";
  const from = spec.from === "bottom" ? "bottom" : "top";
  const count = spec.all ? "all" : Math.max(0, parseInt(spec.count, 10) || 0);
  if (spec.zone === "deck" && count !== "all" && count <= 0) return { entry: null, reason: "het aantal te bekijken kaarten is 0" };
  const list = Array.isArray(owner[spec.zone]) ? owner[spec.zone] : [];
  const shown = consultWindow(list, spec.zone, from, count);
  if (shown.length === 0) return { entry: null, reason: `de zone "${spec.zone}" is leeg` };
  const byId = {};
  list.forEach(ci => { byId[ci.instanceId] = ci; });
  const find = typeof findCardFn === "function" ? findCardFn : () => null;
  const f = spec.filter || {};
  const filter = { type: f.type || "", subtype: String(f.subtype || "").trim() };
  const pickable = shown.filter(id => matchesConsultFilter(find(byId[id].cardId), filter));
  let max = Math.max(0, parseInt(spec.pickMax, 10) || 0);
  let min = Math.max(0, parseInt(spec.pickMin, 10) || 0);
  if (max < min) max = min;
  max = Math.min(max, pickable.length);
  min = Math.min(min, max);
  return {
    entry: {
      instanceId: uid(),
      isConsult: true,
      sourceCardId: spec.sourceCardId || null,
      sourceLabel: spec.sourceLabel || "",
      casterIdx: spec.casterIdx,
      ownerIdx: spec.ownerIdx,
      zone: spec.zone,
      from: from,
      count: count,
      action: action,
      rest: rest,
      filter: filter,
      shown: shown,
      pickable: pickable,
      pickMin: min,
      pickMax: max,
      manual: !!spec.manual,
      // De caster beslist: tot hij bevestigt kan niemand anders reageren (Consult-spec V1).
      priorityWith: spec.casterIdx
    },
    reason: ""
  };
}

// Is deze keuze geldig voor deze entry? Muteert niets. players (optioneel) laat ook controleren dat de bekeken kaarten
// nog in de zone liggen. Geeft { ok, reason }.
function validateConsultDecision(entry, decision, players){
  if (!entry || !entry.isConsult) return { ok: false, reason: "geen consult-entry" };
  if (!decision || typeof decision !== "object" || !Array.isArray(decision.picks)) return { ok: false, reason: "ongeldige keuze" };
  const picks = decision.picks;
  if (new Set(picks).size !== picks.length) return { ok: false, reason: "een kaart is dubbel gekozen" };
  if (picks.some(id => !(entry.pickable || []).includes(id))) return { ok: false, reason: "een gekozen kaart is niet kiesbaar" };
  if (picks.length < entry.pickMin) return { ok: false, reason: `kies minstens ${entry.pickMin} kaart(en)` };
  if (picks.length > entry.pickMax) return { ok: false, reason: `kies hoogstens ${entry.pickMax} kaart(en)` };
  if (entry.action === "any" && picks.length > 0 && !CONSULT_ACTION_LIST.includes(decision.action)) return { ok: false, reason: "kies eerst een bestemming" };
  if (players){
    const owner = players[entry.ownerIdx];
    if (!owner) return { ok: false, reason: "onbekende speler" };
    const here = new Set((owner[entry.zone] || []).map(ci => ci.instanceId));
    if ((entry.shown || []).some(id => !here.has(id))) return { ok: false, reason: "de bekeken kaarten zijn intussen verplaatst" };
  }
  return { ok: true, reason: "" };
}

// Zet een (geldige) keuze om naar verplaatsingen in de volgorde waarin ze toegepast moeten worden. Eerst de niet-gekozen
// kaarten (consultRest), dan de gekozen kaarten, zodat gekozen kaarten "het meest top" liggen. Bij topDeck wordt de volgorde
// omgekeerd toegepast, zodat de EERST gekozen/getoonde kaart bovenaan eindigt; bij bottomDeck eindigt de eerste het hoogst
// van de nieuwe onderste kaarten. Verplaatsingen naar dezelfde (niet-deck) zone worden weggelaten (hand->hand = niets).
// Move: { instanceId, fromPlayerIdx, fromZone, toPlayerIdx, toZone, position:"top"|"bottom"|"any" }.
function planConsultMoves(entry, decision){
  if (!entry || !entry.isConsult) return [];
  const picks = (decision && Array.isArray(decision.picks)) ? decision.picks : [];
  const action = entry.action === "any" ? (decision && decision.action) : entry.action;
  const DEST = {
    discard: { zone: "discard", position: "any" },
    hand: { zone: "hand", position: "any" },
    banish: { zone: "banished", position: "any" },
    banished: { zone: "banished", position: "any" },
    topDeck: { zone: "deck", position: "top" },
    bottomDeck: { zone: "deck", position: "bottom" }
  };
  const pickSet = new Set(picks);
  const restIds = (entry.shown || []).filter(id => !pickSet.has(id));
  const moves = [];
  const add = (ids, dest) => {
    if (!dest) return;
    const ordered = dest.position === "top" ? ids.slice().reverse() : ids.slice();
    ordered.forEach(id => {
      if (dest.zone === entry.zone && dest.zone !== "deck") return;
      moves.push({ instanceId: id, fromPlayerIdx: entry.ownerIdx, fromZone: entry.zone, toPlayerIdx: entry.ownerIdx, toZone: dest.zone, position: dest.position });
    });
  };
  add(restIds, DEST[entry.rest] || null);
  add(picks, DEST[action] || null);
  return moves;
}

// ---- Gedeelde basisregels (2026-11-25) ----------------------------------------------
// Eén plek voor drie dingen die voorheen op meerdere manieren in arena.html en hierboven stonden.

// Welke zones zijn "in play"? Voorheen op vier manieren geschreven (zoneAllowsCounters, een lookup in
// PERMANENT_DAMAGE_STATKEY, startsWith/indexOf("inPlay")).
const IN_PLAY_ZONES = ["inPlayBody", "inPlayMind", "inPlaySoul"];
function isInPlayZone(zone){ return IN_PLAY_ZONES.includes(zone); }

// Welke kaarttypes betalen bij het CASTEN actionCost/spiteCost? Dit was TYPE_CONFIG[type].cost uit
// card-render.js, maar dat bestand stuurt enkel de weergave aan; een spelregel hoort daar niet van af te hangen.
// (TYPE_CONFIG.cost blijft bestaan voor het tonen/verbergen van het kostveld.)
const CAST_COST_TYPES = ["Manifestation", "Incantation", "Hex", "Burden"];
function castPaysCost(card){ return !!card && CAST_COST_TYPES.includes(card.type); }

// Kan deze speler needAction Actions en needSpite Spite betalen? Geeft { ok:true } of { ok:false, reason }.
// Zelfde meldingen als voorheen in checkCastLegality en canPayCosts. Niets nodig = altijd ok.
function checkAffordable(player, needAction, needSpite){
  const nA = Math.max(0, parseInt(needAction, 10) || 0);
  const nS = Math.max(0, parseInt(needSpite, 10) || 0);
  if (nA <= 0 && nS <= 0) return { ok: true };
  if (!player || !player.counters) return { ok: false, reason: "Geen speler om kosten van te betalen." };
  const haveActions = player.counters.actions || 0;
  const haveSpite = player.counters.spite || 0;
  if (nA > haveActions) return { ok: false, reason: `Onvoldoende Actions: ${nA} nodig, ${haveActions} beschikbaar.` };
  if (nS > haveSpite) return { ok: false, reason: `Onvoldoende Spite: ${nS} nodig, ${haveSpite} beschikbaar.` };
  return { ok: true };
}

// Besteedt Spite en Actions (zonder te controleren of het kan: tellers zakken niet onder 0, zoals het
// casten van een kaart al deed) en tikt per besteede Action de Slumber af (tickSlumberOnce). Volgorde: Spite,
// dan Actions. Muteert enkel player. Geeft { tickedCount, readiedCount, readied[], parts[] } terug.
function spendResources(player, spite, action, canReady){
  const s = Math.max(0, parseInt(spite, 10) || 0);
  const a = Math.max(0, parseInt(action, 10) || 0);
  const parts = [], readied = [], ticked = [];
  let tickedCount = 0, readiedCount = 0;
  if (s > 0){
    player.counters.spite = Math.max(0, (player.counters.spite || 0) - s);
    parts.push(`${s}🔥`);
  }
  if (a > 0){
    player.counters.actions = Math.max(0, (player.counters.actions || 0) - a);
    for (let i = 0; i < a; i++){
      const r = tickSlumberOnce(player, canReady);
      tickedCount += r.tickedCount;
      readiedCount += r.readiedCount;
      r.readied.forEach(x => readied.push(x));
      (r.ticked || []).forEach(x => ticked.push(x));
    }
    parts.push(`${a}⚡`);
  }
  return { tickedCount, readiedCount, readied, ticked, parts };
}

// ---------- Expressietaal-evaluator (Expressietaal-specificatie.txt, Stap 3, 2026-12-03) ----------
// Zuivere functies in dezelfde stijl als de rest van dit bestand: alle state komt expliciet binnen via ctx, er wordt niets
// gemuteerd en er wordt nooit een exception naar buiten gegooid. De vorm van de expressies staat in de spec (sectie 5.1);
// de lijsten (EXPR_*) in card-data.js.
//   ctx = { players, controllerIdx, findCardFn, sourceCard, sourceRef, targetRef, triggeringIdx, restingIdx,
//           event, prev, choices }
//     controllerIdx: de speler die de bron controleert ("self"). findCardFn(cardId): kaartdata (ook voor statics: geef
//     staticFind mee zodat de instelling "Statics uit" de basisstats geeft). sourceCard: de kaartdata van de bron;
//     sourceRef/targetRef: { playerIdx, zone, instanceId }. triggeringIdx: de speler van de gebeurtenis (OnRest/...).
//     restingIdx: de speler die op dit moment rust (enkel binnen een rust-trigger). event: { amount, card, source, ... }.
//     prev: uitkomst van de vorige actie van deze kaart. choices: { naam: getal } (hiaat 7).
// Faalt gesloten (besluit 5): onbekende sleutel, ontbrekende speler of onbekend gegeven = waarde 0 / conditie onwaar /
// filter geen match. De *Checked-varianten geven daarbij ook de reden terug ({ ok, value, reason }) voor de logregel
// "expr-skip"; evalValue/evalCondition/matchesFilter geven enkel het resultaat.
const EXPR_MAX_DEPTH = 12;

function exprFail(msg){ const e = new Error(msg); e.isExprError = true; return e; }
function exprErrorText(e){ return (e && e.isExprError) ? e.message : `interne fout: ${e && e.message ? e.message : e}`; }
function exprHas(o, k){ return Object.prototype.hasOwnProperty.call(o, k); }

function exprPlayerIdx(who, ctx){
  const c = ctx.controllerIdx;
  if (who === "self" || who === "opponent"){
    if (c !== 0 && c !== 1) throw exprFail("de controller is onbekend");
    return who === "self" ? c : (c === 0 ? 1 : 0);
  }
  if (who === "triggering"){
    const t = ctx.triggeringIdx;
    if (t !== 0 && t !== 1) throw exprFail("\"triggering\" bestaat niet in deze context");
    return t;
  }
  throw exprFail(`onbekende speler "${who}"`);
}

function exprPlayer(who, ctx){
  const idx = exprPlayerIdx(who, ctx);
  const p = (ctx.players || [])[idx];
  if (!p) throw exprFail(`speler ${idx} bestaat niet`);
  return p;
}

function exprStatKey(key){
  if (!EXPR_STAT_KEYS.includes(key)) throw exprFail(`onbekende sleutel "${key}" (body, mind of soul)`);
  return key;
}

function exprFindCard(ctx, cardId){
  return typeof ctx.findCardFn === "function" ? ctx.findCardFn(cardId) : null;
}

// Zoekt de kaart-instantie van een ref { playerIdx, zone, instanceId } (enkel lezen).
function exprInstance(ref, ctx){
  if (!ref || (ref.playerIdx !== 0 && ref.playerIdx !== 1) || !ref.instanceId) return null;
  const p = (ctx.players || [])[ref.playerIdx];
  const list = p && p[ref.zone];
  return Array.isArray(list) ? (list.find(ci => ci && ci.instanceId === ref.instanceId) || null) : null;
}

function exprRefOf(of, ctx){
  if (of !== "target" && of !== "source") throw exprFail(`onbekende kaartverwijzing "${of}" (target of source)`);
  const ref = of === "target" ? ctx.targetRef : ctx.sourceRef;
  const ci = exprInstance(ref, ctx);
  if (!ci) throw exprFail(`het ${of === "target" ? "doelwit" : "de bron"} ligt niet (meer) op de opgegeven plek`);
  return ci;
}

function exprCardField(card, field){
  const raw = card ? card[field] : undefined;
  return (raw === "" || raw === null || raw === undefined) ? 0 : (parseInt(raw, 10) || 0);
}

function exprCmp(op, a, b){
  switch (op){
    case "=": return a === b;
    case "!=": return a !== b;
    case "<": return a < b;
    case "<=": return a <= b;
    case ">": return a > b;
    case ">=": return a >= b;
  }
  throw exprFail(`onbekende operator "${op}"`);
}

function exprFilterIsEmpty(f){
  if (f === undefined || f === null) return true;
  if (typeof f !== "object" || Array.isArray(f)) return false;
  return Object.keys(f).every(k => Array.isArray(f[k]) && f[k].length === 0);
}

function exprValue(e, ctx, depth){
  if (depth > EXPR_MAX_DEPTH) throw exprFail("de expressie is te diep genest");
  if (typeof e === "number"){
    if (!Number.isFinite(e)) throw exprFail("ongeldig getal");
    return Math.trunc(e);
  }
  if (!e || typeof e !== "object" || Array.isArray(e)) throw exprFail("een waarde-expressie moet een getal of een object zijn");
  const keys = Object.keys(e);
  if (keys.length !== 1) throw exprFail(`een waarde-expressie moet precies één sleutel hebben (nu ${keys.length})`);
  const k = keys[0], a = e[k];
  if (EXPR_ARITH_KEYS.includes(k)){
    if (!Array.isArray(a) || a.length !== 2) throw exprFail(`"${k}" vraagt precies twee waarden`);
    const x = exprValue(a[0], ctx, depth + 1), y = exprValue(a[1], ctx, depth + 1);
    switch (k){
      case "add": return x + y;
      case "sub": return x - y;
      case "mul": return x * y;
      case "min": return Math.min(x, y);
      case "max": return Math.max(x, y);
      case "diff": return x > y ? x - y : 0; // Snub: het verschil enkel als a > b, anders 0
    }
  }
  if (!a || typeof a !== "object") {
    if (k !== "prev" && k !== "choice" && k !== "event") throw exprFail(`"${k}" vraagt een object`);
  }
  switch (k){
    case "stat": {
      const idx = exprPlayerIdx(a.who, ctx);
      return effectiveStat(ctx.players, idx, exprStatKey(a.key), ctx.findCardFn);
    }
    case "shield": {
      const p = exprPlayer(a.who, ctx);
      const ck = exprHas(SHIELD_KEY_BY_TYPE, exprStatKey(a.key)) ? SHIELD_KEY_BY_TYPE[a.key] : null;
      return Math.max(0, parseInt(p.counters && p.counters[ck], 10) || 0);
    }
    case "counter": {
      const p = exprPlayer(a.who, ctx);
      if (!EXPR_COUNTER_KEYS.includes(a.key)) throw exprFail(`onbekende teller "${a.key}" (spite of actions)`);
      return Math.max(0, parseInt(p.counters && p.counters[a.key], 10) || 0);
    }
    case "count": {
      const p = exprPlayer(a.who, ctx);
      if (!EXPR_COUNT_ZONES.includes(a.zone)) throw exprFail(`onbekende zone "${a.zone}"`);
      const list = a.zone === "inPlay" ? [].concat(p.inPlayBody || [], p.inPlayMind || [], p.inPlaySoul || []) : (Array.isArray(p[a.zone]) ? p[a.zone] : []);
      if (exprFilterIsEmpty(a.filter)) return list.length;
      return list.filter(ci => exprFilter(ci ? exprFindCard(ctx, ci.cardId) : null, a.filter, ctx, depth + 1)).length;
    }
    case "cardStat": {
      if (!EXPR_STAT_KEYS.includes(a.key)) throw exprFail(`onbekende sleutel "${a.key}" (body, mind of soul)`);
      const ci = exprRefOf(a.of, ctx);
      const card = exprFindCard(ctx, ci.cardId);
      if (!card) throw exprFail("de kaartgegevens zijn niet beschikbaar");
      return exprCardField(card, a.key);
    }
    case "timeCounters": {
      const ci = exprRefOf(a.of, ctx);
      return Math.max(0, parseInt(ci.counters && ci.counters.white, 10) || 0);
    }
    case "prev": {
      if (typeof ctx.prev !== "number" || !Number.isFinite(ctx.prev)) throw exprFail("\"prev\": er is geen uitkomst van een vorige actie");
      return Math.trunc(ctx.prev);
    }
    case "choice": {
      const v = ctx.choices && typeof a === "string" && exprHas(ctx.choices, a) ? ctx.choices[a] : undefined;
      if (typeof v !== "number" || !Number.isFinite(v)) throw exprFail(`de keuze "${a}" is niet (als getal) gemaakt`);
      return Math.trunc(v);
    }
    case "event": {
      if (a !== "amount") throw exprFail("\"event\" levert als getal enkel \"amount\"");
      const v = ctx.event ? ctx.event.amount : undefined;
      if (typeof v !== "number" || !Number.isFinite(v)) throw exprFail("\"event\": er is geen gebeurtenis met een aantal");
      return Math.trunc(v);
    }
  }
  throw exprFail(`onbekende waarde-sleutel "${k}"`);
}

function exprFilter(card, f, ctx, depth){
  if (depth > EXPR_MAX_DEPTH) throw exprFail("de expressie is te diep genest");
  if (f === undefined || f === null) return true;
  if (typeof f !== "object" || Array.isArray(f)) throw exprFail("een filter moet een object zijn");
  Object.keys(f).forEach(k => {
    if (!EXPR_FILTER_KEYS.includes(k)) throw exprFail(`onbekende filter-sleutel "${k}"`);
    if (!Array.isArray(f[k])) throw exprFail(`filter-sleutel "${k}" moet een lijst zijn`);
  });
  if (exprFilterIsEmpty(f)) return true; // een lege lijst of ontbrekend veld = geen beperking
  if (!card) return false;
  const lower = (v) => String(v === undefined || v === null ? "" : v).trim().toLowerCase();
  const inList = (list, v) => list.some(x => lower(x) === lower(v));
  if (f.type && f.type.length){
    // "Spell" is een alias voor type [Incantation, Hex] (spec vraag 9)
    const types = [].concat(...f.type.map(t => lower(t) === "spell" ? ["Incantation", "Hex"] : [t]));
    if (!inList(types, card.type)) return false;
  }
  if (f.subtype && f.subtype.length && !(card.subtypes || []).some(s => inList(f.subtype, s))) return false;
  if (f.theme && f.theme.length && !inList(f.theme, card.theme)) return false;
  if (f.name && f.name.length && !inList(f.name, card.name)) return false;
  if (f.cmp && f.cmp.length){
    for (const c of f.cmp){
      if (!c || typeof c !== "object") throw exprFail("een filter-cmp moet een object zijn");
      if (!EXPR_FILTER_CMP_FIELDS.includes(c.field)) throw exprFail(`onbekend veld "${c.field}" in een filter-cmp`);
      if (!exprCmp(c.op, exprCardField(card, c.field), exprValue(c.value, ctx, depth + 1))) return false;
    }
  }
  return true;
}

function exprCondition(e, ctx, depth){
  if (depth > EXPR_MAX_DEPTH) throw exprFail("de expressie is te diep genest");
  if (!e || typeof e !== "object" || Array.isArray(e)) throw exprFail("een conditie moet een object zijn");
  const keys = Object.keys(e);
  if (keys.length !== 1) throw exprFail(`een conditie moet precies één sleutel hebben (nu ${keys.length})`);
  const k = keys[0], a = e[k];
  switch (k){
    case "cmp":
      if (!a || typeof a !== "object") throw exprFail("cmp vraagt { op, a, b }");
      return exprCmp(a.op, exprValue(a.a, ctx, depth + 1), exprValue(a.b, ctx, depth + 1));
    case "status": {
      if (!a || typeof a !== "object") throw exprFail("status vraagt { who, is }");
      const idx = exprPlayerIdx(a.who, ctx);
      if (a.is === "resting"){
        // De arena bewaart geen rust-toestand: dit kan enkel binnen een rust-trigger (restingIdx wordt dan meegegeven).
        if (ctx.restingIdx !== 0 && ctx.restingIdx !== 1) throw exprFail("\"resting\" is enkel te bepalen binnen een rust-trigger");
        return ctx.restingIdx === idx;
      }
      const shieldKey = { vulnerable: "bodyShield", confused: "mindShield", forlorn: "soulShield" }[a.is];
      if (!shieldKey) throw exprFail(`onbekende status "${a.is}"`);
      const p = (ctx.players || [])[idx];
      if (!p) throw exprFail(`speler ${idx} bestaat niet`);
      // Zelfde regel als shieldStatusBadge in arena.html: een schild op 0 = Vulnerable/Confused/Forlorn.
      return (parseInt(p.counters && p.counters[shieldKey], 10) || 0) <= 0;
    }
    case "match": {
      if (!a || typeof a !== "object") throw exprFail("match vraagt { subject, filter }");
      let card = null;
      if (a.subject === "target"){
        const ci = exprRefOf("target", ctx); card = exprFindCard(ctx, ci.cardId);
      } else if (a.subject === "source"){
        card = ctx.sourceCard || null;
      } else if (a.subject === "event.card"){
        card = ctx.event ? (ctx.event.card || null) : null;
      } else if (a.subject === "event.source"){
        card = ctx.event ? (ctx.event.source || null) : null;
      } else throw exprFail(`onbekend onderwerp "${a.subject}"`);
      if (!card && !exprFilterIsEmpty(a.filter)) throw exprFail(`het onderwerp "${a.subject}" bestaat niet in deze context`);
      return exprFilter(card, a.filter, ctx, depth + 1);
    }
    case "all":
      if (!Array.isArray(a)) throw exprFail("all vraagt een lijst");
      return a.every(x => exprCondition(x, ctx, depth + 1)); // lege lijst = waar
    case "any":
      if (!Array.isArray(a)) throw exprFail("any vraagt een lijst");
      return a.some(x => exprCondition(x, ctx, depth + 1)); // lege lijst = onwaar
    case "not":
      return !exprCondition(a, ctx, depth + 1);
  }
  throw exprFail(`onbekende conditie-sleutel "${k}"`);
}

// Publieke API. Alle varianten vangen elke fout af (besluit 5, faalt gesloten).
function evalValueChecked(expr, ctx){
  try { return { ok: true, value: exprValue(expr, ctx || {}, 0), reason: "" }; }
  catch (e){ return { ok: false, value: 0, reason: exprErrorText(e) }; }
}
function evalConditionChecked(expr, ctx){
  try { return { ok: true, value: !!exprCondition(expr, ctx || {}, 0), reason: "" }; }
  catch (e){ return { ok: false, value: false, reason: exprErrorText(e) }; }
}
function matchesFilterChecked(card, filter, ctx){
  try { return { ok: true, value: !!exprFilter(card || null, filter, ctx || {}, 0), reason: "" }; }
  catch (e){ return { ok: false, value: false, reason: exprErrorText(e) }; }
}
// ---- Doelwit-filter (Expressietaal Stap 7a, 2026-12-05) --------------------------------------
// targetFilterCheck(filter, targetRef, ctx): mag dit doelwit? Een filter gaat altijd over een KAART IN PLAY
// (besluiten V2 en V4): een zone, een Wizard, een kaart buiten play of een verdwenen kaart voldoet niet.
// ctx zoals bij evalCondition (players, controllerIdx, findCardFn, sourceCard). Geeft { ok, reason } terug;
// een kapotte filter faalt gesloten (besluit 5).
function targetFilterCheck(filter, targetRef, ctx){
  ctx = ctx || {};
  const want = (typeof describeExpr === "function") ? describeExpr(filter, "filter") : "het doelwit-filter";
  // Een kaartverwijzing heeft een instanceId (resolveCardTargetRef geeft er een zonder kind:"card").
  if (!targetRef || targetRef.kind === "zone" || !targetRef.instanceId) return { ok: false, reason: `kies een kaart als doelwit (${want})` };
  if (!isInPlayZone(targetRef.zone)) return { ok: false, reason: `het doelwit moet een kaart in play zijn (${want})` };
  const p = (ctx.players || [])[targetRef.playerIdx];
  const ci = p && Array.isArray(p[targetRef.zone]) ? p[targetRef.zone].find(x => x && x.instanceId === targetRef.instanceId) : null;
  const card = ci && typeof ctx.findCardFn === "function" ? ctx.findCardFn(ci.cardId) : null;
  if (!card) return { ok: false, reason: "het doelwit ligt niet (meer) in play" };
  const res = matchesFilterChecked(card, filter, Object.assign({}, ctx, { targetRef: targetRef }));
  if (!res.ok) return { ok: false, reason: `doelwit-filter mislukt: ${res.reason}` };
  if (!res.value) return { ok: false, reason: `"${card.name || "(naamloos)"}" voldoet niet aan het doelwit-filter (${want})` };
  return { ok: true, reason: "" };
}

// checkCastTargetFilters(card, targetRef, ctx): alle effecten van de kaart met target "chosen" en een targetFilter
// moeten het gekozen doelwit toelaten (besluit V3: ALLE filters). Geen zulke effecten = altijd ok.
// Enkel effecten waarvan het doelwit bij het CASTEN gekozen wordt (triggers). Een activated ability kiest haar doelwit pas
// bij het activeren (2026-12-06, gevonden door de simulator: Barn Owl, Fox, Saltie ... konden anders nooit gecast worden).
function checkCastTargetFilters(card, targetRef, ctx){
  if (!card || typeof EXPR_SUPPORT === "undefined" || !EXPR_SUPPORT.targetFilter) return { ok: true, reason: "" };
  const effs = (Array.isArray(card.effects) ? card.effects : []).filter(e => e && e.kind !== "activated" && e.target === "chosen" && e.targetFilter !== undefined);
  for (const e of effs){
    const r = targetFilterCheck(e.targetFilter, targetRef, ctx);
    if (!r.ok) return r;
  }
  return { ok: true, reason: "" };
}

function evalValue(expr, ctx){ return evalValueChecked(expr, ctx).value; }
function evalCondition(expr, ctx){ return evalConditionChecked(expr, ctx).value; }
function matchesFilter(card, filter, ctx){ return matchesFilterChecked(card, filter, ctx).value; }

// ---- In welke zone mag een kaart liggen? (auteur 2026-12-15) -------------------------------------
// Een Manifestation of Destiny mag enkel in een zone liggen waarvoor ze een stat heeft. Een stat 0 telt ook; enkel een
// LEGE stat ("" / null) betekent "geen stat". Een kaart zonder enige stat kan dus nergens liggen.
function cardFitsZone(card, zone){
  const key = PERMANENT_DAMAGE_STATKEY[zone];
  if (!card || !key) return false;
  const v = card[key];
  return !(v === "" || v === null || v === undefined);
}
function zonesForCard(card){ return IN_PLAY_ZONES.filter(z => cardFitsZone(card, z)); }
// { ok, reason } voor "mag deze kaart in deze zone liggen?".
function checkZoneForCard(card, zone){
  if (cardFitsZone(card, zone)) return { ok: true, reason: "" };
  const name = (card && card.name) || "(naamloos)";
  const label = (z) => ({ inPlayBody: "Body", inPlayMind: "Mind", inPlaySoul: "Soul" })[z] || z;
  const fits = zonesForCard(card);
  if (!fits.length) return { ok: false, reason: `"${name}" heeft geen Body-, Mind- of Soul-stat en kan dus in geen enkele zone liggen.` };
  return { ok: false, reason: `"${name}" heeft geen ${label(zone)}-stat. Ze mag enkel in: ${fits.map(label).join(", ")}.` };
}

// ---- De start van een partij (2026-12-15) --------------------------------------------------------
// Eén plek voor de arena EN de simulator (stond vroeger in beide apart).
// createMatchPlayer(name, qty, startStats, findCardFn): het deck (kaart-id -> aantal) wordt geschud; Destinies gaan apart naar de
// hand (de speler legt ze voor beurt 1 in een zone). startStats { body, mind, soul } zet de tellers volgens Spelregels §7:
// Actions en Body-schild = Body, Mind-schild = Mind, Soul-schild en Spite = Soul. Zonder startStats blijft alles 0.
function createMatchPlayer(name, qty, startStats, findCardFn){
  const p = { name: name, deck: [], hand: [], inPlayBody: [], inPlayMind: [], inPlaySoul: [], discard: [], banished: [],
    counters: { actions: 0, spite: 0, bodyShield: 0, mindShield: 0, soulShield: 0, bodyStat: 0, mindStat: 0, soulStat: 0 }, avatar: null };
  // Big bang (Hiaat 2): swap/seek van de Wizard in het deck.
  const finalQty = applyWizardDeckEffects(qty, findCardFn).qty;
  Object.entries(finalQty || {}).forEach(([cardId, n]) => {
    const card = findCardFn(cardId);
    for (let i = 0; i < (n || 0); i++){
      const ci = { instanceId: uid(), cardId: cardId, tapped: false, counters: freshCounters() };
      (card && card.type === "Destiny" ? p.hand : p.deck).push(ci);
    }
  });
  shuffleArray(p.deck);
  if (startStats){
    const c = p.counters;
    c.bodyStat = startStats.body; c.mindStat = startStats.mind; c.soulStat = startStats.soul;
    c.actions = startStats.body; c.bodyShield = startStats.body; c.mindShield = startStats.mind;
    c.soulShield = startStats.soul; c.spite = startStats.soul;
  }
  return p;
}

// ---- Wanneer mag een kaart in play Actions spenderen of aanvallen? (auteur 2026-12-15) ----------------
// Aanvallen, en elke ability die een Action kost, kan enkel in je eigen beurt (en met een lege stack, tenzij freeActionSpending). In de
// beurt van de tegenstander is expliciete toestemming nodig: een keyword uit deze lijst, met wat het toelaat. "Ambush" is een
// gereserveerde naam (auteur): nog geen kaart heeft het en de Kaartbuilder biedt het nog niet aan. Komt die kaart er, dan volstaan
// KEYWORD_LIST (card-data.js) en een rij in Spelregels par. 11. Een ability zonder Action-kost (Spite, Exhaust) mag altijd.
const OFF_TURN_PERMISSIONS = { Ambush: ["attack"] };
function actionCostOf(costs){
  return (Array.isArray(costs) ? costs : []).reduce((n, c) => n + (c && c.type === "Action" ? Math.max(0, parseInt(c.value, 10) || 0) : 0), 0);
}
// what = "attack" | "ability"; state = { settings, stack, turn }
function checkActionTiming(state, playerIdx, card, what, costs){
  if (what !== "attack" && actionCostOf(costs) <= 0) return { ok: true };
  if (state.turn !== playerIdx){
    if (card && (card.keywords || []).some(k => (OFF_TURN_PERMISSIONS[k] || []).includes(what))) return { ok: true };
    return { ok: false, reason: what === "attack" ? "Je kan enkel in je eigen beurt aanvallen." : "Deze ability kost een Action, en Actions spendeer je enkel in je eigen beurt." };
  }
  if (restPending(state.stack)) return { ok: false, reason: REST_PENDING };
  if ((state.stack || []).length && !(state.settings && state.settings.freeActionSpending)) return { ok: false, reason: "Er ligt nog iets op de stack." };
  return { ok: true };
}
