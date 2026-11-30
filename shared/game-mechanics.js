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
    const afford = checkAffordable(players[casterIdx], parseInt(card.actionCost, 10) || 0, parseInt(card.spiteCost, 10) || 0);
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
function tickSlumberOnce(player){
  let tickedCount = 0, readiedCount = 0;
  const readied = [];
  ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
    player[zone].forEach(ci => {
      if (!ci.tapped) return;
      if (!ci.counters) ci.counters = freshCounters();
      if ((ci.counters.white || 0) > 0){
        ci.counters.white -= 1;
        tickedCount++;
      } else {
        ci.tapped = false;
        readiedCount++;
        readied.push({ ci, zone });
      }
    });
  });
  return { tickedCount, readiedCount, readied };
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
    if (ctx.trigger && ctx.trigger !== "OnResolve") return { ref: null, reason: "target \"chosen\" werkt enkel bij OnResolve" };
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
//   - Destiny: overslaan, tot er een expliciete Destiny-regel bestaat.
//   - Wizard: overslaan (een Wizard is geen kaart-instantie in een zone).
//   - Burden in play gedraagt zich als een Manifestation en mag dus wel.
//   - Manifestation/Hex/Incantation/overige: toegestaan.
// De kaart gaat naar de hand resp. de banished-zone van haar EIGENAAR (de aanroeper gebruikt
// daarvoor ref.playerIdx, ook bij een vijandelijke kaart). Geeft { ok, reason, destZone }.
function canMoveCardByEffect(action, card){
  if (action !== "ReturnToHand" && action !== "Banish") return { ok: false, reason: `de actie "${action}" verplaatst geen kaart`, destZone: null };
  const verb = action === "Banish" ? "gebanisht" : "naar de hand teruggebracht";
  if (!card) return { ok: false, reason: "de kaartgegevens van het doelwit zijn niet meer beschikbaar", destZone: null };
  if (card.type === "Destiny") return { ok: false, reason: `Destiny kan nog niet ${verb} worden`, destZone: null };
  if (card.type === "Wizard") return { ok: false, reason: `een Wizard kan niet via een effect ${verb} worden`, destZone: null };
  return { ok: true, reason: "", destZone: action === "Banish" ? "banished" : "hand" };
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

function permanentRelevantStat(card, zone){
  const statKey = PERMANENT_DAMAGE_STATKEY[zone];
  if (!statKey) return 0;
  const raw = card[statKey];
  return (raw === "" || raw === null || raw === undefined) ? 0 : (parseInt(raw, 10) || 0);
}

function isPermanentVulnerable(card, zone, counters){
  if (!permanentTakesZoneDamage(card) || !PERMANENT_DAMAGE_LABELS[zone]) return false;
  const dmg = (counters && counters.black) || 0;
  return dmg >= permanentRelevantStat(card, zone);
}

function permanentStatusLabel(card, zone, counters){
  return isPermanentVulnerable(card, zone, counters) ? PERMANENT_DAMAGE_LABELS[zone] : "";
}

// ---- banishForWizardDamage -------------------------------------------------
// Gevolg van schade aan een WIZARD (los van de permanent-schaderegel hierboven,
// die geldt voor schade aan een specifieke kaart-instantie): elk schadepunt
// banisht exact 1 kaart, per schadetype uit een vaste bron — Body: top van het
// deck (index 0, zoals drawCard/shift), Mind: willekeurig uit de hand, Soul:
// willekeurig uit de discard (cfr. Interpreter-specificatie sectie 3 stap 3 en
// Gamerules-specificatie.txt 2f punt 3). Schild en offeren zitten er bewust NIET
// in: die mitigatie gebeurt (voorlopig) manueel door het schadebedrag aan te
// passen vóór deze functie wordt aangeroepen.
//
// player: het player-object uit arena.players[idx]. Muteert dat object in-place
// (kaarten gaan naar player.banished, met tapped/counters gereset zoals bij een
// gewone zone-wissel). Zijn er minder kaarten in de bron dan schade, dan wordt
// gebanisht wat er is. Geeft { sourceZone, wanted, banished[], shortfall } terug.
const WIZARD_DAMAGE_SOURCE_ZONE = { body: "deck", mind: "hand", soul: "discard" };

function banishForWizardDamage(player, damageType, amount){
  const wanted = Math.max(0, parseInt(amount, 10) || 0);
  const sourceZone = WIZARD_DAMAGE_SOURCE_ZONE[damageType] || null;
  const banished = [];
  if (!sourceZone) return { sourceZone: null, wanted, banished, shortfall: wanted };
  const pile = player[sourceZone];
  while (banished.length < wanted && pile.length > 0){
    const idx = damageType === "body" ? 0 : Math.floor(Math.random() * pile.length);
    const ci = pile.splice(idx, 1)[0];
    ci.tapped = false;
    ci.counters = freshCounters();
    player.banished.push(ci);
    banished.push(ci);
  }
  return { sourceZone, wanted, banished, shortfall: wanted - banished.length };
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
function collectRestTriggerSources(players, restingIdx, triggerName){
  const sources = [];
  if (triggerName !== "OnRest" && triggerName !== "OnOpponentRest") return sources;
  (players || []).forEach((player, ownerIdx) => {
    if (!player) return;
    const wanted = triggerName === "OnRest" ? ownerIdx === restingIdx : ownerIdx !== restingIdx;
    if (!wanted) return;
    ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
      (player[zone] || []).forEach(ci => sources.push({ ci, ownerIdx, zone }));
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
  if (target === "opponent" || target === "opponentActiveWizard"){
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
    (player[zone] || []).forEach(ci => sources.push({ ci, ownerIdx, zone }));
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
// zonder counters (dan changed:false). Het schild wordt nergens bij schade afgetrokken (bekend gat).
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

// canPayCosts: kan deze speler/kaart de costs[] van een activated ability betalen?
// Muteert niets. Geeft { ok:true } of { ok:false, reason }.
//   costs: array van { type, value } (COST_TYPE_LIST, card-data.js)
//   player: arena.players[idx]; ci: de kaart-instantie van de bron; card: de
//   kaartdata (findCard); zone: de zone waarin de bron nu ligt (bv. "inPlayBody").
// ExhaustSelf: kaart ligt in play en is ready. SelfVulnerable: kaart is een
// Manifestation/Destiny in play die nog NIET Vulnerable/Confused/Forlorn is
// (Effecten-specificatie vraag 2). Discard: nog niet ondersteund.
function canPayCosts(costs, player, ci, card, zone){
  const list = Array.isArray(costs) ? costs : [];
  let needSpite = 0, needAction = 0;
  let exhaust = false, vulnerable = false;
  for (const c of list){
    const value = Math.max(0, parseInt(c && c.value, 10) || 0);
    switch (c && c.type){
      case "ExhaustSelf": exhaust = true; break;
      case "Spite": needSpite += value; break;
      case "Action": needAction += value; break;
      case "SelfVulnerable": vulnerable = true; break;
      case "Discard": return { ok: false, reason: "De cost \"Discard\" wordt nog niet ondersteund." };
      default: return { ok: false, reason: `Onbekende cost "${c && c.type}".` };
    }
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
function payCosts(costs, player, ci, card, zone){
  const check = canPayCosts(costs, player, ci, card, zone);
  if (!check.ok) return check;
  const list = Array.isArray(costs) ? costs : [];
  let spite = 0, action = 0, exhaust = false, vulnerable = false;
  list.forEach(c => {
    const value = Math.max(0, parseInt(c.value, 10) || 0);
    if (c.type === "Spite") spite += value;
    else if (c.type === "Action") action += value;
    else if (c.type === "ExhaustSelf") exhaust = true;
    else if (c.type === "SelfVulnerable") vulnerable = true;
  });
  const parts = [];
  let tickedCount = 0, readiedCount = 0;
  const readied = []; // Fase D (OnReady): welke kaarten door de Slumber-tikken ready werden, [{ ci, zone }]
  // Spite en Actions betalen (incl. Slumber-tikken) via de gedeelde spendResources, dezelfde plek die
  // ook het casten van een kaart en een klik op "Actions" gebruiken.
  const spent = spendResources(player, spite, action);
  tickedCount += spent.tickedCount;
  readiedCount += spent.readiedCount;
  spent.readied.forEach(x => readied.push(x));
  spent.parts.forEach(p => parts.push(p));
  if (vulnerable){
    if (!ci.counters) ci.counters = freshCounters();
    ci.counters.black = permanentRelevantStat(card, zone);
    parts.push(permanentStatusLabel(card, zone, ci.counters) || "Vulnerable");
  }
  let exhausted = false; // Fase D (OnExhausted): de bron-kaart werd door deze betaling echt exhausted
  if (exhaust){
    exhausted = setTappedState(ci, card, true, true).changed;
    parts.push("⤵ Exhaust");
  }
  return { ok: true, tickedCount, readiedCount, parts, readied, exhausted };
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
const REACTIVE_TRIGGERS = ["OnExhausted", "OnReady", "OnDamaged", "OnBanish", "OnEnterHand"];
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
function spendResources(player, spite, action){
  const s = Math.max(0, parseInt(spite, 10) || 0);
  const a = Math.max(0, parseInt(action, 10) || 0);
  const parts = [], readied = [];
  let tickedCount = 0, readiedCount = 0;
  if (s > 0){
    player.counters.spite = Math.max(0, (player.counters.spite || 0) - s);
    parts.push(`${s}🔥`);
  }
  if (a > 0){
    player.counters.actions = Math.max(0, (player.counters.actions || 0) - a);
    for (let i = 0; i < a; i++){
      const r = tickSlumberOnce(player);
      tickedCount += r.tickedCount;
      readiedCount += r.readiedCount;
      r.readied.forEach(x => readied.push(x));
    }
    parts.push(`${a}⚡`);
  }
  return { tickedCount, readiedCount, readied, parts };
}
