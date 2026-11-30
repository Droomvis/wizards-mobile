/* ==========================================================================
   shared/game-engine.js — de effecten-/schade-engine van de Test-arena
   (2026-11-25, engine/UI-scheiding; zie Architectuur.txt)

   Wat hier zit: het uitvoeren van spelregels op de arena-state: zone-helpers en
   verplaatsen, tellers/exhaust, schade en Inflict op de stack, de effect-handlers
   (Draw/Gain/ModifyShield, Exhaust/Ready/AddCounter/RemoveCounter/ReturnToHand/Banish),
   alle fire*-dispatchers (OnResolve, OnDiscard, OnPlayed, OnEnterPlay/OnLeavePlay,
   turn- en rest-triggers), de reactieve wachtrij, het nemen van schade/Burdens van de
   stack, de Minion-Attack en generieke abilities.

   Wat hier NIET zit: DOM, popups, drag & drop, tabbladen, multiplayer-transport,
   en de flow van casten/resolven/beurten (die blijft voorlopig in arena.html).

   Gebruik: const engine = createGameEngine(env);  met env =
     getArena()        -> de huidige arena-state (mag niet gecachet worden: arena.html vervangt ze soms)
     findCard(id)      -> kaartdata uit de collectie (of undefined)
     ensureSettings()  -> vult ontbrekende arena.settings aan (ensureArenaSettings)
     save()            -> bewaren + doorsturen naar de tegenstander (saveArena)
     render()          -> het bord opnieuw tekenen
   De engine praat nooit zelf met de gebruiker: functies die iets kunnen weigeren geven
   { ok:false, title?, reason? } terug en de UI beslist of ze dat als melding toont. Wie de
   actie uitvoert (de speler van deze client) komt als actingIdx mee (null = geen restrictie,
   bv. solo-modus) i.p.v. dat de engine de sessie leest.

   silent: effect-gedreven functies (addCounterToInstance, pushDamageToStack, pushInflictToStack,
   performCardMove, setTapped) krijgen opts.silent:true van hun effect-aanroepers; die slaan zelf
   een keer op, zodat een klik niet meerdere half-afgewerkte standen naar de tegenstander stuurt.

   Afhankelijkheden (globals, pas gelezen bij het AANROEPEN): uit shared/card-data.js
   (freshCounters, uid, shuffleArray, ZONE_LABELS, DAMAGE_TYPE_LIST, getEffectiveEffects,
   isInPlayZone/...) en shared/game-mechanics.js (payCosts, canPayCosts, applyInflict, ...).
   ========================================================================== */

function createGameEngine(env){
  const A = () => env.getArena();
  const findCard = (id) => env.findCard(id);
  const ensureArenaSettings = () => env.ensureSettings();
  const saveArena = () => env.save();
  const renderArenaBoard = () => env.render();
  // Standaard weigering: de UI toont title/reason als melding (zonder reason: stil negeren).
  const refuse = (title, reason) => ({ ok: false, title: title, reason: reason });

  const DAMAGE_TYPE_LABELS = { body: "Body", mind: "Mind", soul: "Soul" };
  const DAMAGE_TYPE_ICONS = { body: "🛡️", mind: "🧠", soul: "👻" };
  const ZONE_LABELS = { deck: "Deck", "deck-bottom": "Deck (onder)", hand: "Hand", inPlayBody: "In Play — Body", inPlayMind: "In Play — Mind", inPlaySoul: "In Play — Soul", discard: "Discard", banished: "Banished", stack: "Stack" };
  const DAMAGE_TYPE_ZONE_TEXT = { body: "top van het deck", mind: "willekeurig uit de hand", soul: "willekeurig uit de discard" };

  function getZoneArray(playerIdx, zone){
    if (zone === "stack") return A().stack;
    return A().players[playerIdx][zone];
  }

  function findInstance(playerIdx, zone, instanceId){
    const list = getZoneArray(playerIdx, zone);
    return list.find(ci => ci.instanceId === instanceId) || null;
  }

  function removeInstance(playerIdx, zone, instanceId){
    const list = getZoneArray(playerIdx, zone);
    const idx = list.findIndex(ci => ci.instanceId === instanceId);
    if (idx !== -1) return list.splice(idx, 1)[0];
    return null;
  }

  // Registreert een automatisch verwerkte actie in het gedeelde log. `type`
  // is puur informatieve metadata (bv. "move","tap","rest","inflict","draw",
  // "shuffle","counter") naast de leestekst — nu nergens voor gebruikt, maar
  // laat een latere engine acties herkennen zonder de tekst te moeten
  // parsen. Wordt door de actiefuncties zelf aangeroepen, net vóór hun
  // saveArena().
  function logAction(text, type){
    if (!A()) return;
    if (!Array.isArray(A().log)) A().log = [];
    A().log.push({ text, type: type || "misc", time: Date.now() });
    if (A().log.length > 300) A().log.splice(0, A().log.length - 300);
  }

  // opts (Stap 9b-3): { source: naam van de kaart die deze verplaatsing veroorzaakt (komt in de logregel),
  // silent: true = geen saveArena/render (de aanroeper van een effect slaat zelf op) }. Zonder opts
  // ongewijzigd gedrag. performCardMove vuurt zelf GEEN OnLeavePlay (besluit 2): dat doet enkel de
  // effect-handler (moveCardByEffect).
  function performCardMove(srcPlayerIdx, srcZone, instanceId, destPlayerIdx, destZone, opts){
    opts = opts || {};
    if (srcZone === "stack" && destZone === "stack") return;
    if (srcZone !== "stack" && destZone !== "stack" && srcPlayerIdx === destPlayerIdx && srcZone === destZone) return;
    const ci = removeInstance(srcPlayerIdx, srcZone, instanceId);
    if (!ci) return;
    if (srcZone === "stack"){
      // Kaart verlaat de stack via een handmatige sleepactie (i.p.v. via
      // Resolve) — de cast-metadata (caster/target/prioriteit) is dan niet
      // meer relevant en wordt opgekuist.
      delete ci.casterIdx; delete ci.targetLabel; delete ci.destPlayerIdx; delete ci.destZone; delete ci.priorityWith; delete ci.isDiscardTrigger;
    }
    if (destZone === "stack"){
      A().stack.push(ci);
    } else {
      const destPlayer = A().players[destPlayerIdx];
      if (destZone === "deck") destPlayer.deck.unshift(ci);
      else if (destZone === "deck-bottom") destPlayer.deck.push(ci);
      else destPlayer[destZone].push(ci);
    }
    const staysInPlay = srcPlayerIdx === destPlayerIdx && isInPlayZone(srcZone) && isInPlayZone(destZone);
    if (!staysInPlay){
      ci.tapped = false;
      ci.counters = freshCounters();
    }
    const card = findCard(ci.cardId);
    const cardName = card ? (card.name || "(naamloos)") : "(verwijderde kaart)";
    const srcPlayer = (srcZone !== "stack" && A().players[srcPlayerIdx]) ? A().players[srcPlayerIdx].name : null;
    const destPlayer = (destZone !== "stack" && A().players[destPlayerIdx] !== undefined && A().players[destPlayerIdx]) ? A().players[destPlayerIdx].name : null;
    const fromLabel = srcPlayer ? `${ZONE_LABELS[srcZone] || srcZone} (${srcPlayer})` : (ZONE_LABELS[srcZone] || srcZone);
    const toLabel = destPlayer ? `${ZONE_LABELS[destZone] || destZone} (${destPlayer})` : (ZONE_LABELS[destZone] || destZone);
    const byTxt = opts.source ? ` — door "${opts.source}"` : "";
    logAction(`${cardName}: ${fromLabel} → ${toLabel}${byTxt}`, "move");
    if (!opts.silent){
      saveArena();
      renderArenaBoard();
    }
  }

  function addCounterToInstance(playerIdx, zone, instanceId, color, opts){
    const ci = findInstance(playerIdx, zone, instanceId);
    if (!ci) return;
    if (!ci.counters) ci.counters = freshCounters();
    // opts.silent (2026-11-25): geen saveArena/render per teller; de aanroeper van een effect slaat zelf op.
    const silent = !!(opts && opts.silent);

    // Manifestation/Destiny-schade & dood (cfr. Gamerules-specificatie.txt,
    // sectie 2c): is deze permanent AL Vulnerable/Confused/Forlorn (zwarte
    // Damage-teller >= de stat van de zone waarin ze ligt) vóór deze nieuwe
    // schade, dan doodt ELKE volgende schade 'm meteen — naar discard, i.p.v.
    // de teller nog verder te verhogen. Enkel van toepassing op Manifestation/
    // Destiny (de twee typen waarvoor deze regel geldt) en enkel op de zwarte
    // (Damage-)teller in een in-play zone.
    if (color === "black" && isInPlayZone(zone)){
      const card = findCard(ci.cardId);
      if (isPermanentVulnerable(card, zone, ci.counters)){
        const label = permanentStatusLabel(card, zone, ci.counters);
        const nameForLog = card ? (card.name || "(naamloos)") : "(verwijderde kaart)";
        logAction(`💀 "${nameForLog}" was al ${label} en sterft door nieuwe schade`, "death");
        // Fase D (D4): bij dodelijke schade door een effect vuurt eerst OnDamaged (de kaart ligt nog in play, dus
        // target self werkt), pas daarna de dood en OnLeavePlay. Een nog wachtende OnDamaged van deze kaart (uit een
        // eerdere teller van hetzelfde effect) wordt hier meteen afgehandeld.
        if (opts && opts.auto && card){
          if (opts.reactiveDamage) emitReactiveEvent("OnDamaged", playerIdx, card, { playerIdx: playerIdx, zone: zone, instanceId: instanceId });
          flushReactiveEvents(e => e.trigger === "OnDamaged" && e.sourceRef && e.sourceRef.instanceId === instanceId);
        }
        performCardMove(playerIdx, zone, instanceId, playerIdx, "discard", silent ? { silent: true } : undefined);
        if (opts && opts.auto && card){
          fireLeavePlayEffects(card, playerIdx);
          if (!silent){
            saveArena();
            renderArenaBoard();
          }
        }
        return;
      }
    }

    ci.counters[color] = (ci.counters[color] || 0) + 1;
    // Fase D: OnDamaged, een keer per schade-effect (opts.reactiveDamage staat enkel bij de eerste teller aan) en enkel
    // bij schade door een effect (opts.auto); de handmatige teller-knoppen geven dat niet mee (besluit D2).
    if (color === "black" && opts && opts.auto && opts.reactiveDamage && isInPlayZone(zone)){
      const dmgCard = findCard(ci.cardId);
      if (dmgCard) emitReactiveEvent("OnDamaged", playerIdx, dmgCard, { playerIdx: playerIdx, zone: zone, instanceId: instanceId });
    }
    if (!silent){
      saveArena();
      renderArenaBoard();
    }
  }

  function removeCounterFromInstance(playerIdx, zone, instanceId, color){
    const ci = findInstance(playerIdx, zone, instanceId);
    if (!ci || !ci.counters) return;
    ci.counters[color] = Math.max(0, (ci.counters[color] || 0) - 1);
    saveArena();
    renderArenaBoard();
  }

  // setTapped (Stap 9a): de ene plek voor exhaust/ready van een kaart-instantie in een zone,
  // incl. de Slumber-teller (zie setTappedState in shared/game-mechanics.js). Gebruikt door de
  // zoom-knop; de Fase C-acties Exhaust/Ready sluiten hier later op aan. Geeft het resultaat
  // van setTappedState terug ({ changed, tapped, white }). Staat de kaart al in de gevraagde
  // toestand, dan verandert er niets en komt er een logregel (type "tap-skip"), geen fout.
  // opts (Stap 9b): { source: naam van de kaart die dit effect veroorzaakt (komt in de logregel),
  // silent: true = geen saveArena/render (de aanroeper van een effect slaat zelf op) }.
  function setTapped(playerIdx, zone, instanceId, tapped, opts){
    opts = opts || {};
    const byTxt = opts.source ? ` — door "${opts.source}"` : "";
    const ci = findInstance(playerIdx, zone, instanceId);
    if (!ci) return { changed: false, tapped: false, white: 0 };
    const card = findCard(ci.cardId);
    const nameForLog = card ? (card.name || "(naamloos)") : "(verwijderde kaart)";
    const ownerForLog = (playerIdx !== null && playerIdx !== undefined && A().players[playerIdx]) ? ` (${A().players[playerIdx].name})` : "";
    // Slumber (printed op de kaart, default 0): bij het exhausten wordt het witte Time Counter-getal
    // meteen op de Slumber-waarde gezet — die telt daarna bij elke actie van de eigenaar af (zie
    // spendAction) tot de kaart vanzelf weer ready wordt. Enkel relevant in een zone die tellers
    // toont (in-play); bij Slumber 0 blijft de teller op 0 en readiet de kaart bij de eerstvolgende actie.
    const res = setTappedState(ci, card, tapped, isInPlayZone(zone));
    if (!res.changed){
      logAction(`${tapped ? "⤵ Exhaust" : "↺ Ready"} overgeslagen: ${nameForLog}${ownerForLog} was al ${tapped ? "exhausted" : "ready"}${byTxt}`, "tap-skip");
      return res;
    }
    logAction(`${res.tapped ? "⤵ Exhaust" : "↺ Ready"}: ${nameForLog}${ownerForLog}${byTxt}`, "tap");
    // Fase D (Stap 10): enkel een AUTOMATISCHE bron (opts.reactive, de Exhaust/Ready-acties) vuurt OnExhausted/OnReady
    // voor deze kaart; de zoom-knop geeft dat niet mee (besluit D2). Vuurt enkel bij een echte wijziging.
    if (opts.reactive && card){
      emitReactiveEvent(res.tapped ? "OnExhausted" : "OnReady", playerIdx, card, { playerIdx: playerIdx, zone: zone, instanceId: instanceId });
    }
    if (!opts.silent){
      saveArena();
      renderArenaBoard();
    }
    return res;
  }

  function otherPlayerIdx(playerIdx){ return playerIdx === 0 ? 1 : 0; }

  // Trekt tot n kaarten voor deze speler. Is de deck-pile op tijdens het
  // trekken, dan wordt de discard automatisch terug in het deck geschud
  // (één keer, mid-draw) en gaat het trekken daarna verder — cfr. objectief
  // "als er 5 kaarten getrokken worden en er zitten er 3 in de pile, trekt
  // het spel 3 kaarten, dan reshuffle, dan nog 2 kaarten". Is ook de
  // discard leeg, dan stopt het trekken gewoon vroegtijdig (geen kaarten
  // meer voorradig).
  function drawCards(playerIdx, n){
    const p = A().players[playerIdx];
    let drawn = 0;
    const drawnCards = [];
    for (let i = 0; i < n; i++){
      if (p.deck.length === 0){
        if (p.discard.length === 0) break;
        p.deck = p.deck.concat(p.discard);
        p.discard = [];
        shuffleArray(p.deck);
        logAction(`🔀 ${p.name} schudt de discard (${p.deck.length} kaart(en)) terug in het deck`, "shuffle");
      }
      const top = p.deck.shift();
      p.hand.push(top);
      drawnCards.push(top);
      drawn++;
    }
    // OnEnterHand (Consult-spec C5b): elke getrokken kaart met zo'n effect vuurt voor zichzelf (reactieve wachtrij).
    emitEnterHandEvents(playerIdx, drawnCards);
    return drawn;
  }

  // Een kaart komt in een hand (trekken, Consult naar de hand, ReturnToHand): OnEnterHand vuurt voor die kaart zelf.
  // Zet enkel een gebeurtenis in de reactieve wachtrij als de kaart zo'n effect heeft (decideReactiveEvent);
  // handmatig slepen roept dit niet aan (besluit 2).
  function emitEnterHandEvents(ownerIdx, cis){
    if (!Array.isArray(cis) || cis.length === 0) return;
    reactiveBlock(() => {
      cis.forEach(ci => {
        const c = ci ? findCard(ci.cardId) : null;
        if (c) emitReactiveEvent("OnEnterHand", ownerIdx, c, null);
      });
    });
  }

  // ---------- Discard met gevolgen (Consult-specificatie stap C1, 2026-11-27) ----------
  // Verhuisd uit arena.html (pushBurdenToStack + het discard-blok van endPlayerTurn), ZONDER gedragswijziging,
  // zodat elk pad dat kaarten in een discard legt (hand-limiet nu, Consult straks) dezelfde gevolgen heeft:
  // een Burden gaat (setting burdenDiscardStack) eerst op de stack, alle andere kaarten gaan direct naar de
  // discard en vuren daarna hun OnDiscard-effecten (fireOnDiscardEffects).

  // Burden die uit een zone gediscard wordt (2026-10-10): gedraagt zich als een gespeelde kaart zonder target.
  // Geen kost, geen Spite-winst: de eigenaar is de "caster", de tegenstander krijgt eerst priority, en bij
  // Resolve van de eigenaar verhuist de kaart naar zijn discard (resolveStackTop in arena.html) en vuren
  // OnResolve- en OnDiscard-effecten af. De instantie moet al uit haar bronzone gehaald zijn.
  // opts.silent: geen saveArena/render (de aanroeper slaat zelf op).
  function pushBurdenToStack(ownerIdx, ci, opts){
    opts = opts || {};
    const card = findCard(ci.cardId);
    ci.tapped = false;
    ci.counters = freshCounters();
    ci.casterIdx = ownerIdx;
    ci.targetLabel = "(geen specifiek doel)";
    ci.destPlayerIdx = ownerIdx;
    ci.destZone = "discard";
    ci.targetRef = null;
    ci.priorityWith = otherPlayerIdx(ownerIdx);
    ci.isDiscardTrigger = true;
    A().stack.push(ci);
    logAction(`☠️ Burden "${card ? (card.name || "(naamloos)") : "(verwijderde kaart)"}" van ${A().players[ownerIdx].name} gaat op de stack (discard)`, "burden-stack");
    if (!opts.silent){
      saveArena();
      renderArenaBoard();
    }
  }

  // Legt reeds uit hun bronzone gehaalde kaart-instanties in de discard van ownerIdx, met de discard-gevolgen.
  // Volgorde (zoals voorheen in endPlayerTurn): eerst de Burdens op de stack, daarna de OnDiscard-effecten van de
  // rechtstreeks gediscarde kaarten (Burdens op de stack vuren pas bij hun Resolve). Geeft { toStack, direct }.
  // opts.silent wordt doorgegeven aan pushBurdenToStack.
  function discardCardsWithTriggers(ownerIdx, cards, opts){
    const p = A().players[ownerIdx];
    const result = { toStack: 0, direct: 0 };
    if (!p || !Array.isArray(cards) || cards.length === 0) return result;
    ensureArenaSettings();
    const burdensToStack = [], discardedCards = [];
    cards.forEach(ci => {
      const dCard = findCard(ci.cardId);
      if (A().settings.burdenDiscardStack && dCard && dCard.type === "Burden"){ burdensToStack.push(ci); return; }
      ci.tapped = false; ci.counters = freshCounters(); p.discard.push(ci);
      discardedCards.push(dCard);
    });
    burdensToStack.forEach(ci => pushBurdenToStack(ownerIdx, ci, opts));
    discardedCards.forEach(dCard => { if (dCard) fireOnDiscardEffects(dCard, ownerIdx); });
    result.toStack = burdensToStack.length;
    result.direct = discardedCards.length;
    return result;
  }

  // ---------- Consult (Consult-specificatie.txt, stap C3, 2026-11-27) ----------
  // Kijk naar kaarten van een zone (deck/discard/hand/banished van jezelf of de tegenstander), kies er enkele en
  // verplaats ze. De keuze is een wachtende isConsult-entry bovenaan de stack (priority bij de caster, V1): pas als de
  // caster bevestigt (resolveConsult) gebeurt er iets. De pure kant (entry bouwen, keuze valideren, verplaatsingen
  // plannen) staat in game-mechanics.js; hier enkel de state-wijzigingen. Een lopende keuze (draft) staat nooit in de
  // arena-state, enkel de bevestiging. Alle commando's krijgen actingIdx mee (null = geen restrictie, solo), zodat een
  // toekomstige host ze kan uitvoeren voor een joiner.

  const PUBLIC_ZONES = ["discard", "banished"];

  // Verplaatst kaarten tussen zones van (mogelijk verschillende) spelers. moves: zie planConsultMoves. Eerst worden ALLE
  // kaarten verplaatst; pas daarna vuren de gevolgen, in vaste volgorde: discard-gevolgen (Burden op de stack, OnDiscard),
  // dan OnBanish, dan OnEnterHand. Zelfde zone -> zelfde zone doet niets (behalve deck -> deck: herordening). Kaartnamen
  // komen enkel in het log als een kant van de verplaatsing openbaar is (discard/banished); anders "een kaart".
  // Geen save/render: de aanroeper slaat zelf op. Geeft { moved }.
  function moveCardsBetweenZones(moves, opts){
    opts = opts || {};
    const by = opts.source ? ` — door "${opts.source}"` : "";
    const discards = {}, banished = [], entered = [];
    let moved = 0;
    (Array.isArray(moves) ? moves : []).forEach(m => {
      if (!m) return;
      const fromP = A().players[m.fromPlayerIdx], toP = A().players[m.toPlayerIdx];
      if (!fromP || !toP || !Array.isArray(fromP[m.fromZone]) || !Array.isArray(toP[m.toZone])) return;
      if (m.fromPlayerIdx === m.toPlayerIdx && m.fromZone === m.toZone && m.fromZone !== "deck") return;
      const ci = removeInstance(m.fromPlayerIdx, m.fromZone, m.instanceId);
      if (!ci){
        logAction(`⚠️ Consult: een kaart lag niet meer in ${ZONE_LABELS[m.fromZone] || m.fromZone} (${fromP.name})${by}`, "consult-skip");
        return;
      }
      ci.tapped = false;
      ci.counters = freshCounters();
      const card = findCard(ci.cardId);
      const isPublic = PUBLIC_ZONES.includes(m.fromZone) || PUBLIC_ZONES.includes(m.toZone);
      const name = isPublic ? (card ? (card.name || "(naamloos)") : "(verwijderde kaart)") : "een kaart";
      const posTxt = m.toZone === "deck" ? (m.position === "bottom" ? " (onderaan)" : " (bovenaan)") : "";
      logAction(`${name}: ${ZONE_LABELS[m.fromZone] || m.fromZone} (${fromP.name}) → ${ZONE_LABELS[m.toZone] || m.toZone}${posTxt} (${toP.name})${by}`, "move");
      if (m.toZone === "discard"){
        (discards[m.toPlayerIdx] = discards[m.toPlayerIdx] || []).push(ci);
      } else if (m.toZone === "deck"){
        if (m.position === "bottom") toP.deck.push(ci); else toP.deck.unshift(ci);
      } else {
        toP[m.toZone].push(ci);
        if (m.toZone === "banished") banished.push({ ownerIdx: m.toPlayerIdx, card: card });
        if (m.toZone === "hand") entered.push({ ownerIdx: m.toPlayerIdx, ci: ci });
      }
      moved++;
    });
    Object.keys(discards).forEach(k => discardCardsWithTriggers(parseInt(k, 10), discards[k], { silent: true }));
    reactiveBlock(() => {
      banished.forEach(b => { if (b.card) emitReactiveEvent("OnBanish", b.ownerIdx, b.card, null); });
      entered.forEach(e => {
        const c = findCard(e.ci.cardId);
        if (c) emitReactiveEvent("OnEnterHand", e.ownerIdx, c, null);
      });
    });
    return { moved: moved };
  }

  // Zet een wachtende consult op de stack (spec: zie planConsultEntry in game-mechanics.js). Geeft { ok:true, entryId }
  // of { ok:false, title, reason } (de UI mag reason tonen; de effect-dispatcher negeert het, de reden staat al in het log).
  // opts.silent: geen saveArena/render (de aanroeper slaat zelf op).
  function startConsult(spec, opts){
    opts = opts || {};
    if (!A() || !Array.isArray(A().stack)) return { ok: false };
    ensureArenaSettings();
    const label = (spec && spec.sourceLabel) ? `"${spec.sourceLabel}": ` : "";
    if (!A().settings.consultEffects){
      logAction(`⚠️ ${label}Consult niet toegepast — de instelling Consult staat uit`, "consult-skip");
      return refuse("Consult staat uit", "De instelling Consult staat uit (tandwiel-menu).");
    }
    const plan = planConsultEntry(spec, A().players, findCard);
    if (!plan.entry){
      logAction(`⚠️ ${label}Consult niet toegepast — ${plan.reason}`, "consult-skip");
      return refuse("Niets om te bekijken", plan.reason);
    }
    const e = plan.entry;
    A().stack.push(e);
    const caster = A().players[e.casterIdx], owner = A().players[e.ownerIdx];
    const what = e.zone === "deck"
      ? (e.count === "all" ? "het hele deck" : `de ${e.from === "bottom" ? "onderste" : "bovenste"} ${e.shown.length} kaart(en) van het deck`)
      : `de ${ZONE_LABELS[e.zone] || e.zone} (${e.shown.length} kaart(en))`;
    logAction(`🔍 ${caster ? caster.name : "?"} bekijkt ${what} van ${owner ? owner.name : "?"}${e.sourceLabel ? ` — door "${e.sourceLabel}"` : ""}`, "consult");
    if (!opts.silent){
      saveArena();
      renderArenaBoard();
    }
    return { ok: true, entryId: e.instanceId };
  }

  // De caster bevestigt zijn keuze: decision = { picks:[instanceIds in gekozen volgorde], action? }. Enkel op de bovenste
  // stack-entry en enkel door de caster (solo: null = geen restrictie). De entry wordt EERST gepopt, zodat een dubbele
  // klik niets twee keer doet en Burdens die hierdoor gediscard worden erbovenop komen. Geeft { ok:true } of
  // { ok:false, title?, reason? }.
  function resolveConsult(actingIdx, entryId, decision){
    if (!A() || !Array.isArray(A().stack) || A().stack.length === 0) return { ok: false };
    const entry = A().stack[A().stack.length - 1];
    if (!entry || !entry.isConsult || entry.instanceId !== entryId) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== entry.casterIdx){
      return refuse("Consult niet toegestaan", "Enkel de speler die dit effect speelt kiest de kaarten.");
    }
    const check = validateConsultDecision(entry, decision, A().players);
    if (!check.ok) return refuse("Ongeldige keuze", check.reason);
    const moves = planConsultMoves(entry, decision);
    A().stack.pop();
    const caster = A().players[entry.casterIdx], owner = A().players[entry.ownerIdx];
    const nPicks = decision.picks.length;
    logAction(`✅ ${caster ? caster.name : "?"} ${nPicks > 0 ? `kiest ${nPicks} kaart(en)` : "kiest niets"} uit ${ZONE_LABELS[entry.zone] || entry.zone} van ${owner ? owner.name : "?"}${entry.sourceLabel ? ` — door "${entry.sourceLabel}"` : ""}`, "consult");
    reactiveBlock(() => { moveCardsBetweenZones(moves, { source: entry.sourceLabel }); });
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }

  // Een HANDMATIG gestarte consult (entry.manual) mag de caster annuleren; een door een kaart-effect gestarte niet
  // (die kan altijd bevestigd worden, eventueel met niets kiezen als pickMin 0 is).
  function cancelConsult(actingIdx, entryId){
    if (!A() || !Array.isArray(A().stack) || A().stack.length === 0) return { ok: false };
    const entry = A().stack[A().stack.length - 1];
    if (!entry || !entry.isConsult || entry.instanceId !== entryId || !entry.manual) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== entry.casterIdx) return refuse("Niet toegestaan", "Enkel de speler die dit startte kan het annuleren.");
    A().stack.pop();
    const caster = A().players[entry.casterIdx];
    logAction(`🔍 ${caster ? caster.name : "?"} sluit de handmatige consult zonder iets te verplaatsen`, "consult");
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }

  // Dispatcher: Consult-effecten van een kaart bij een trigger. Zet per effect een wachtende consult op de stack (nooit direct
  // uitvoeren: de speler kiest). Wiens zone: het target (controller/opponent/...), via resolveInflictTargetIdx. Vuurt enkel
  // als de instelling van de trigger (settingKey) EN consultEffects aanstaan. Geen saveArena: de aanroepers slaan zelf op.
  // Wordt aangeroepen door fireDirectTriggerEffects (volgorde: direct, kaart, Consult, dan Damage, dan Inflict; de
  // stack is LIFO, dus Damage/Inflict-entries liggen BOVEN de consult en worden eerst afgehandeld).
  function fireConsultTriggerEffects(triggerName, settingKey, card, ownerIdx, ctx){
    if (!A() || !card || ownerIdx === undefined || ownerIdx === null) return;
    ensureArenaSettings();
    if (!A().settings[settingKey] || !A().settings.consultEffects) return;
    ctx = ctx || {};
    const label = card.name || "(naamloos)";
    getEffectiveEffects(card)
      .filter(e => e.kind === "trigger" && e.trigger === triggerName && e.action === "Consult")
      .forEach(eff => {
        const skip = (why) => logAction(`⚠️ "${label}": ${triggerName}-Consult niet toegepast — ${why}`, "consult-skip");
        if (!EFFECT_SUPPORT.consultTargets.includes(eff.target)) return skip(`target "${eff.target}" wordt bij Consult niet ondersteund`);
        const res = resolveInflictTargetIdx(eff, { casterIdx: ownerIdx, triggeringIdx: ctx.triggeringIdx, targetRef: ctx.targetRef });
        if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
        startConsult({
          casterIdx: ownerIdx, ownerIdx: res.idx,
          zone: eff.consultZone, from: eff.consultFrom, count: eff.value, all: eff.consultAll,
          pickMin: eff.consultPickMin, pickMax: eff.consultPickMax,
          action: eff.consultAction, rest: eff.consultRest, filter: eff.consultFilter,
          sourceCardId: card.id, sourceLabel: label
        }, { silent: true });
      });
  }

  // ---------- Damage op de stack (playtest-versie, 2026-10-09) ----------
  // Zonder server/scheidsrechter beslist de GETROFFEN speler zelf: schade ligt
  // als aparte entry (isDamage:true, geen kaart) op de stack en enkel de client
  // van het doelwit kan op "Take X ... damage" klikken. Die client voert de
  // gevolgen uit (kaarten banishen) en de nieuwe stand gaat via saveArena()
  // naar de tegenstander, zoals elke andere wijziging.
  // Mitigatie (schild, kaarten offeren, "prevent"-effecten) is bewust nog
  // MANUEEL: pas X aan vóór je klikt. Schade aan een WIZARD banisht 1 kaart per
  // punt: Body = top van het deck, Mind = willekeurig uit de hand, Soul =
  // willekeurig uit de discard (banishForWizardDamage, shared/game-mechanics.js).
  // Entry: { instanceId, isDamage:true, sourceCardId, sourceLabel, casterIdx,
  //          targetIdx, damageType:"body"|"mind"|"soul", amount, baseAmount,
  //          priorityWith: targetIdx }
  function pushDamageToStack(opts){
    if (!A() || !Array.isArray(A().stack)) return;
    const amt = Math.max(0, parseInt(opts.amount, 10) || 0);
    const type = opts.damageType;
    A().stack.push({
      instanceId: uid(),
      isDamage: true,
      sourceCardId: opts.sourceCardId || null,
      sourceLabel: opts.sourceLabel || "",
      casterIdx: opts.casterIdx,
      targetIdx: opts.targetIdx,
      damageType: type,
      amount: amt,
      baseAmount: amt,
      // Fase D (D9): een schade-entry die door een reactief effect op de stack komt zet bij het nemen geen nieuwe
      // reactieve triggers (OnBanish) in gang.
      fromReactive: reactiveDepth > 0,
      // De getroffen speler krijgt priority: die mag eerst reageren (iets
      // bovenop casten) of de schade nemen.
      priorityWith: opts.targetIdx
    });
    const caster = A().players[opts.casterIdx];
    const target = A().players[opts.targetIdx];
    logAction(`💥 ${opts.sourceLabel ? `"${opts.sourceLabel}"` : (caster ? caster.name : "?")} — ${amt} ${DAMAGE_TYPE_LABELS[type] || type}-schade op de stack → ${target ? target.name : "?"}`, "damage-stack");
    if (!opts.silent){
      saveArena();
      renderArenaBoard();
    }
  }

  // OnResolve-effecten (2026-10-10): eerste, bewust smalle trigger-interpreter —
  // enkel kind:"trigger" + trigger:"OnResolve" + action:"Damage". Draait op de
  // client van de caster, vlak nadat de kaart van de stack resolvet.
  //  - target "chosen": het doelwit uit het casten (ci.targetRef). Een kaart:
  //    enkel Manifestation/Destiny in play, schade = zwarte teller per punt via
  //    addCounterToInstance (regel 2c, incl. dood). Een zone: damage-entry op de
  //    stack tegen de Wizard van die speler, type = de zone (precies als een
  //    Minion-Attack). Eigen kaarten/zones mogen ook gekozen worden.
  //  - opponent/opponentActiveWizard/opponentZone: Wizard van de tegenstander;
  //    controller/ownActiveWizard: de caster zelf. Type = effect.damageType.
  //  - Al het andere wordt overgeslagen met een logregel (geen stille mislukking).
  // sourceRef (Stap 9b): waar de bronkaart na het resolven ligt (enkel bij een in-play bestemming), voor
  // kaart-effecten met target "self".
  function fireOnResolveEffects(card, casterIdx, targetRef, sourceRef){
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnResolve", "resolveEffects", card, casterIdx, { targetRef: targetRef, sourceRef: sourceRef || null });
      fireDamageTriggerEffects("OnResolve", "resolveEffects", card, casterIdx, targetRef);
      fireInflictTriggerEffects("OnResolve", "resolveEffects", card, casterIdx, { targetRef: targetRef });
    });
  }

  // OnDiscard (2026-10-10): zelfde smalle interpreter, enkel action:"Damage". Afgevuurd
  // voor de eigenaar van de gediscarde kaart (= "controller"); een "chosen"-target heeft
  // hier geen doelwit en wordt dus netjes overgeslagen met een logregel.
  function fireOnDiscardEffects(card, ownerIdx){
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnDiscard", "discardEffects", card, ownerIdx, {});
      fireDamageTriggerEffects("OnDiscard", "discardEffects", card, ownerIdx, null);
      fireInflictTriggerEffects("OnDiscard", "discardEffects", card, ownerIdx, {});
    });
  }

  function fireDamageTriggerEffects(triggerName, settingKey, card, casterIdx, targetRef){
    if (!A() || !card || casterIdx === undefined || casterIdx === null) return;
    ensureArenaSettings();
    if (!A().settings[settingKey]) return;
    const label = card.name || "(naamloos)";
    const effects = getEffectiveEffects(card).filter(e => e.kind === "trigger" && e.trigger === triggerName && e.action === "Damage");
    effects.forEach(eff => {
      const amount = Math.max(0, parseInt(eff.value, 10) || 0);
      if (amount <= 0) return;
      const skip = (why) => logAction(`⚠️ "${label}": ${triggerName}-schade niet toegepast — ${why}`, "damage-skip");
      const base = { sourceCardId: card.id, sourceLabel: label, casterIdx: casterIdx };

      if (eff.target === "chosen"){
        if (!targetRef || !A().players[targetRef.playerIdx]) return skip("geen doelwit gekozen bij het casten (sleep de spell op een kaart of een In Play-zone)");
        if (targetRef.kind === "zone"){
          const zoneType = PERMANENT_DAMAGE_STATKEY[targetRef.zone];
          if (!zoneType) return skip("de gekozen zone is geen Body/Mind/Soul-zone");
          pushDamageToStack(Object.assign({}, base, { targetIdx: targetRef.playerIdx, damageType: zoneType, amount: amount, silent: true }));
          return;
        }
        const targetCi = findInstance(targetRef.playerIdx, targetRef.zone, targetRef.instanceId);
        const targetCard = targetCi ? findCard(targetCi.cardId) : null;
        if (!targetCi || !targetCard) return skip("het doelwit ligt niet meer op dezelfde plek");
        const tName = targetCard.name || "(naamloos)";
        if (!isInPlayZone(targetRef.zone) || !permanentTakesZoneDamage(targetCard)) return skip(`"${tName}" is geen Manifestation/Destiny in play`);
        const type = PERMANENT_DAMAGE_STATKEY[targetRef.zone];
        if (eff.damageType && eff.damageType !== type) return skip(`schadetype ${eff.damageType} past niet bij de zone van "${tName}" (${type})`);
        logAction(`💥 "${label}" doet ${amount} ${DAMAGE_TYPE_LABELS[type]}-schade aan "${tName}"`, "damage-permanent");
        for (let i = 0; i < amount; i++) addCounterToInstance(targetRef.playerIdx, targetRef.zone, targetRef.instanceId, "black", { auto: true, reactiveDamage: i === 0, silent: true });
        return;
      }

      let targetIdx = null;
      if (eff.target === "opponent" || eff.target === "opponentActiveWizard" || eff.target === "opponentZone") targetIdx = otherPlayerIdx(casterIdx);
      else if (eff.target === "controller" || eff.target === "ownActiveWizard") targetIdx = casterIdx;
      if (targetIdx === null) return skip(`target "${eff.target}" wordt nog niet ondersteund`);
      if (!DAMAGE_TYPE_LIST.includes(eff.damageType)) return skip("geen schadetype ingesteld op het effect");
      pushDamageToStack(Object.assign({}, base, { targetIdx: targetIdx, damageType: eff.damageType, amount: amount, silent: true }));
    });
  }

  // ---------- Directe effecten (Effecten-specificatie.txt, Stap 3, 2026-11-21) ----------
  // Acties die enkel de eigen kant helpen (Draw, GainAction, GainSpite) worden DIRECT
  // uitgevoerd op het moment dat hun trigger afgaat, zonder eigen stack-entry (besluit 1:
  // de tegenstander kon al reageren toen de bronkaart zelf op de stack lag). Het doelwit
  // volgt uit resolveInflictTargetIdx (game-mechanics.js), dus enkel speler-targets.
  // Aanroepers: fireOnResolveEffects, fireOnDiscardEffects en fireRestTriggers, steeds
  // VOOR de Damage- en Inflict-aanroep (vraag 5: direct, dan Damage, dan Inflict).
  // Vuurt enkel als de instelling van de trigger (settingKey) EN directEffects aanstaan.
  // ctx: { targetRef, triggeringIdx }. Geen saveArena() hier: de aanroepers slaan zelf op
  // direct na hun fire*-aanroepen.
  const DIRECT_ACTION_HANDLERS = {
    Draw(idx, amount, label){
      const p = A().players[idx];
      const drawn = drawCards(idx, amount);
      logAction(`🎴 ${p.name} trekt ${drawn} kaart(en) door "${label}"` +
        (drawn < amount ? ` — ${amount - drawn} minder dan gevraagd (deck en discard zijn leeg)` : ""), "direct");
    },
    GainAction(idx, amount, label){
      const p = A().players[idx];
      const now = applyGain(p, "actions", amount);
      logAction(`⚡ ${p.name} krijgt +${amount} Action(s) door "${label}" (nu ${now})`, "direct");
    },
    // ModifyShield (Stap 9b-4): schild +/- op een speler; amount is GETEKEND (negatief = verlagen), het schild
    // blijft >= 0 (applyShieldChange). Het schildtype staat in eff.damageType; ontbreekt het, dan overslaan met
    // een logregel (type "shield-skip"). Het schild wordt nog niet afgetrokken bij schade (bekend gat).
    ModifyShield(idx, amount, label, eff){
      const p = A().players[idx];
      const type = eff && eff.damageType;
      if (!DAMAGE_TYPE_LIST.includes(type)){
        logAction(`⚠️ "${label}": ModifyShield niet toegepast — geen schildtype ingesteld op het effect`, "shield-skip");
        return;
      }
      const tName = DAMAGE_TYPE_LABELS[type];
      const res = applyShieldChange(p, type, amount);
      if (!res.changed){
        logAction(`🛡️ ${p.name}: ${tName}-schild blijft ${res.after} — door "${label}"` + (amount < 0 ? " (al op 0)" : " (geen wijziging)"), "shield-skip");
        return;
      }
      const moved = Math.abs(res.after - res.before);
      logAction(`🛡️ ${p.name} ${amount > 0 ? "krijgt +" + moved : "verliest " + moved} ${tName}-schild door "${label}" (nu ${res.after})` +
        (moved < Math.abs(amount) ? ` — ${Math.abs(amount) - moved} minder dan gevraagd` : ""), "shield");
    },
    GainSpite(idx, amount, label){
      const p = A().players[idx];
      const now = applyGain(p, "spite", amount);
      logAction(`🔥 ${p.name} krijgt +${amount} Spite door "${label}" (nu ${now})`, "direct");
    }
  };

  // ---------- Kaart-effecten (Effecten-specificatie Fase C, Stap 9b, 2026-11-22) ----------
  // Acties op een KAART in play (niet op een speler): nu Exhaust en Ready, later AddCounter/RemoveCounter/
  // ReturnToHand/Banish. Direct uitgevoerd, zonder stack-entry (besluit C7: het reactievenster zat al in
  // OnResolve van de bronkaart). Doelwit via resolveCardTargetRef (game-mechanics.js): "self" (de bronkaart,
  // mits in play; ctx.sourceRef) of "chosen" (enkel OnResolve; ctx.targetRef). Is het doelwit weg of niet in
  // play: logregel "niet toegepast" (type "card-skip"), geen crash (besluit C2). Exhaust/Ready lopen via
  // setTapped (dus inclusief de Slumber-teller, C4; al in de gevraagde toestand = geen wijziging + logregel, C3).
  // Vuurt enkel als de instelling van de trigger (settingKey) EN cardEffects aanstaan. Geen saveArena() hier:
  // de aanroepers slaan zelf op. Wordt aangeroepen door fireDirectTriggerEffects (volgorde: direct, kaart,
  // dan Damage, dan Inflict).
  // Handlers krijgen (ref, label, eff): eff is het effect zelf (nodig voor counterColor/value bij
  // AddCounter/RemoveCounter, Stap 9b-2).
  const CARD_ACTION_HANDLERS = {
    Exhaust(ref, label){ setTapped(ref.playerIdx, ref.zone, ref.instanceId, true, { source: label, silent: true, reactive: true }); },
    Ready(ref, label){ setTapped(ref.playerIdx, ref.zone, ref.instanceId, false, { source: label, silent: true, reactive: true }); },
    AddCounter(ref, label, eff){ applyCounterEffect(ref, label, eff, +1); },
    RemoveCounter(ref, label, eff){ applyCounterEffect(ref, label, eff, -1); },
    ReturnToHand(ref, label){ moveCardByEffect(ref, label, "ReturnToHand"); },
    Banish(ref, label){ moveCardByEffect(ref, label, "Banish"); }
  };

  // ReturnToHand/Banish (Stap 9b-3, 2026-11-23): haalt de doelkaart uit play. De kaart gaat naar de hand
  // resp. de banished-zone van haar EIGENAAR (ref.playerIdx, ook bij een vijandelijke kaart; mini-spec Q1).
  //  - canMoveCardByEffect (game-mechanics.js) beslist: Destiny en Wizard worden overgeslagen met een
  //    logregel (type "card-skip"); Burden telt als Manifestation.
  //  - Verplaatsen via performCardMove met silent:true (de aanroeper van het effect slaat zelf op); die
  //    zet tapped/tellers terug en logt de verplaatsing met de bronkaart.
  //  - OnLeavePlay vuurt hier eenmalig, voor de eigenaar van de kaart (Q3). performCardMove zelf blijft
  //    hook-vrij, zodat handmatig slepen en de zoom-knoppen niets vuren (besluit 2).
  //  - OnBanish (Fase D) vuurt enkel bij Banish, na afloop van het effecten-blok (zie emitReactiveEvent). Resterende effecten van een kaart die zichzelf verplaatste
  //    worden door fireCardTriggerEffects overgeslagen (het doelwit ligt dan niet meer in play).
  function moveCardByEffect(ref, label, action){
    const skip = (why) => logAction(`⚠️ "${label}": ${action} niet toegepast — ${why}`, "card-skip");
    const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
    if (!ci) return skip("het doelwit ligt niet meer in spel");
    const card = findCard(ci.cardId);
    const check = canMoveCardByEffect(action, card);
    if (!check.ok) return skip(check.reason);
    performCardMove(ref.playerIdx, ref.zone, ref.instanceId, ref.playerIdx, check.destZone, { source: label, silent: true });
    fireLeavePlayEffects(card, ref.playerIdx);
    // Fase D: OnBanish voor de gebanishte kaart zelf (eigenaar = ref.playerIdx; de kaart ligt niet meer in play, dus geen sourceRef).
    if (action === "Banish") emitReactiveEvent("OnBanish", ref.playerIdx, card, null);
    // OnEnterHand (Consult-spec C5b): de kaart komt via een effect in de hand van haar eigenaar.
    if (action === "ReturnToHand") emitEnterHandEvents(ref.playerIdx, [ci]);
  }

  // AddCounter/RemoveCounter (Stap 9b-2): `eff.value` tellers van kleur `eff.counterColor` op de kaart.
  //  - Geen kleur of waarde 0: overslaan met logregel (type "card-skip").
  //  - wit (Time Counter): adjustCounterState (nooit onder 0; niets te verwijderen = logregel).
  //  - zwart (damage): Add loopt per teller via addCounterToInstance met auto:true, dus mét de
  //    Vulnerable/Confused/Forlorn-regel en dood (OnLeavePlay vuurt dan voor de eigenaar); sterft de kaart
  //    halverwege, dan stopt de lus. Remove (genezen) via adjustCounterState.
  // Geen saveArena/render hier (de aanroepers slaan op); addCounterToInstance doet dat zelf per teller.
  function applyCounterEffect(ref, label, eff, sign){
    const verb = sign > 0 ? "AddCounter" : "RemoveCounter";
    const skip = (why) => logAction(`⚠️ "${label}": ${verb} niet toegepast — ${why}`, "card-skip");
    const color = eff && eff.counterColor;
    if (color !== "white" && color !== "black") return skip("geen tellerkleur ingesteld op het effect");
    const amount = Math.max(0, parseInt(eff.value, 10) || 0);
    if (amount <= 0) return skip("waarde is 0");
    const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
    if (!ci) return skip("het doelwit ligt niet meer op dezelfde plek");
    const tCard = findCard(ci.cardId);
    const tName = tCard ? (tCard.name || "(naamloos)") : "(verwijderde kaart)";
    const owner = A().players[ref.playerIdx] ? ` (${A().players[ref.playerIdx].name})` : "";
    const colorTxt = color === "white" ? "witte (Time)" : "zwarte (damage)";
    if (sign < 0 || color === "white"){
      const res = adjustCounterState(ci, color, sign * amount);
      if (sign < 0 && !res.changed){
        logAction(`➖ Geen ${colorTxt} teller om te verwijderen van "${tName}"${owner} — door "${label}"`, "card-skip");
        return;
      }
      const moved = Math.abs(res.after - res.before);
      logAction(`${sign > 0 ? "➕" : "➖"} ${moved}× ${colorTxt} teller ${sign > 0 ? "op" : "van"} "${tName}"${owner} (nu ${res.after}) — door "${label}"` +
        (sign < 0 && moved < amount ? ` — ${amount - moved} minder dan gevraagd` : ""), "counter");
      return;
    }
    // AddCounter black: per teller via addCounterToInstance (Vulnerable/dood-regel, auto:true).
    logAction(`💥 "${label}" legt ${amount}× ${colorTxt} teller op "${tName}"${owner}`, "damage-permanent");
    let applied = 0;
    for (let i = 0; i < amount; i++){
      if (!findInstance(ref.playerIdx, ref.zone, ref.instanceId)) break; // al gestorven door een vorige teller
      addCounterToInstance(ref.playerIdx, ref.zone, ref.instanceId, "black", { auto: true, reactiveDamage: applied === 0, silent: true });
      applied++;
    }
    if (applied < amount) logAction(`⚠️ "${label}": ${amount - applied} van de ${amount} zwarte tellers niet geplaatst — "${tName}" is gestorven`, "card-skip");
  }

  function fireCardTriggerEffects(triggerName, settingKey, card, ownerIdx, ctx){
    if (!A() || !card || ownerIdx === undefined || ownerIdx === null) return;
    ensureArenaSettings();
    if (!A().settings[settingKey] || !A().settings.cardEffects) return;
    ctx = ctx || {};
    const label = card.name || "(naamloos)";
    getEffectiveEffects(card)
      .filter(e => e.kind === "trigger" && e.trigger === triggerName && CARD_ACTION_HANDLERS[e.action])
      .forEach(eff => {
        const skip = (why) => logAction(`⚠️ "${label}": ${triggerName}-${eff.action} niet toegepast — ${why}`, "card-skip");
        const res = resolveCardTargetRef(eff, { trigger: triggerName, sourceRef: ctx.sourceRef, targetRef: ctx.targetRef });
        if (!res.ref) return skip(res.reason || "geen doelwit");
        if (!A().players[res.ref.playerIdx] || !findInstance(res.ref.playerIdx, res.ref.zone, res.ref.instanceId)) return skip("het doelwit ligt niet meer in spel (of niet meer op dezelfde plek)");
        CARD_ACTION_HANDLERS[eff.action](res.ref, label, eff);
      });
  }

  // Alle effecten die DIRECT afgaan bij een trigger: eerst de speler-acties (Draw/Gain...), dan de
  // kaart-effecten (Exhaust/Ready...). Alle bestaande aanroepers blijven fireDirectTriggerEffects gebruiken.
  // ctx: { targetRef, triggeringIdx, sourceRef }.
  function fireDirectTriggerEffects(triggerName, settingKey, card, ownerIdx, ctx){
    fireDirectActionEffects(triggerName, settingKey, card, ownerIdx, ctx);
    fireCardTriggerEffects(triggerName, settingKey, card, ownerIdx, ctx);
    fireConsultTriggerEffects(triggerName, settingKey, card, ownerIdx, ctx);
  }

  function fireDirectActionEffects(triggerName, settingKey, card, ownerIdx, ctx){
    if (!A() || !card || ownerIdx === undefined || ownerIdx === null) return;
    ensureArenaSettings();
    if (!A().settings[settingKey] || !A().settings.directEffects) return;
    ctx = ctx || {};
    const label = card.name || "(naamloos)";
    getEffectiveEffects(card)
      .filter(e => e.kind === "trigger" && e.trigger === triggerName && DIRECT_ACTION_HANDLERS[e.action])
      .forEach(eff => {
        // ModifyShield (Stap 9b-4) is de enige directe actie met een GETEKENDE waarde (negatief = schild verlagen).
        const signed = eff.action === "ModifyShield";
        const rawAmount = parseInt(eff.value, 10) || 0;
        const amount = signed ? rawAmount : Math.max(0, rawAmount);
        if (signed ? amount === 0 : amount <= 0) return;
        const skip = (why) => logAction(`⚠️ "${label}": ${triggerName}-${eff.action} niet toegepast — ${why}`, "direct-skip");
        if (eff.target === "chosen" && triggerName !== "OnResolve") return skip("target \"chosen\" werkt enkel bij OnResolve");
        const res = resolveInflictTargetIdx(eff, { casterIdx: ownerIdx, triggeringIdx: ctx.triggeringIdx, targetRef: ctx.targetRef });
        if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
        DIRECT_ACTION_HANDLERS[eff.action](res.idx, amount, label, eff);
      });
  }

  // ---------- Turn-triggers en OnPlayed (Effecten-specificatie Stap 4, 2026-11-21) ----------
  // StartOfTurn vuurt in startPlayerTurn NA het trekken van de 5 kaarten (besluit 3); EndOfTurn
  // onderaan endPlayerTurn, NA de hand-limiet, de OnDiscard-effecten en de directe rest-effecten
  // (vraag 3). Enkel de in-play kaarten van de speler wiens beurt het is (collectTurnTriggerSources,
  // game-mechanics.js); exhausted kaarten tellen mee. Voorlopig enkel directe acties (Draw/Gain...).
  // Vuurt enkel als turnEffects EN directEffects aanstaan. Het target "triggeringPlayer" werkt hier
  // niet (enkel bij rest-triggers) en wordt met een logregel overgeslagen.
  function fireTurnTriggers(triggerName, turnIdx){
    if (!A()) return;
    ensureArenaSettings();
    if (!A().settings.turnEffects) return;
    reactiveBlock(() => {
      collectTurnTriggerSources(A().players, turnIdx).forEach(src => {
        const card = findCard(src.ci.cardId);
        if (!card) return;
        fireDirectTriggerEffects(triggerName, "turnEffects", card, src.ownerIdx, { sourceRef: { playerIdx: src.ownerIdx, zone: src.zone, instanceId: src.ci.instanceId } });
      });
    });
  }

  // OnPlayed: effecten van de gecaste kaart zelf, direct bij het casten (castCardToStack, nadat ze
  // op de stack ligt en de kost betaald is). Een Burden die bij END TURN op de stack komt telt NIET
  // als gespeeld (die wordt niet gecast, zie pushBurdenToStack). Setting: playedEffects + directEffects.
  function fireOnPlayedEffects(card, casterIdx){
    reactiveBlock(() => fireDirectTriggerEffects("OnPlayed", "playedEffects", card, casterIdx, {}));
  }

  // OnEnterPlay / OnLeavePlay (Effecten-specificatie Stap 8, 2026-11-22, besluit 2): enkel AUTOMATISCHE
  // bronnen. OnEnterPlay: resolveStackTop, nadat de kaart in een in-play zone staat (eigenaar = de
  // bestemmingsspeler). OnLeavePlay: de dood-tak van addCounterToInstance met auto:true (schade door een
  // effect), nadat de kaart naar de discard is verplaatst. Handmatig slepen, de zoom-knoppen en de
  // pre-game Destiny-plaatsing vuren NIETS. Alle drie de dispatchers; "chosen" heeft hier geen doelwit
  // en wordt met een logregel overgeslagen. Setting: enterPlayEffects (+ directEffects / inflictEffects).
  function fireEnterPlayEffects(card, ownerIdx, sourceRef){
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnEnterPlay", "enterPlayEffects", card, ownerIdx, { sourceRef: sourceRef || null });
      fireDamageTriggerEffects("OnEnterPlay", "enterPlayEffects", card, ownerIdx, null);
      fireInflictTriggerEffects("OnEnterPlay", "enterPlayEffects", card, ownerIdx, {});
    });
  }

  function fireLeavePlayEffects(card, ownerIdx){
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnLeavePlay", "enterPlayEffects", card, ownerIdx, {});
      fireDamageTriggerEffects("OnLeavePlay", "enterPlayEffects", card, ownerIdx, null);
      fireInflictTriggerEffects("OnLeavePlay", "enterPlayEffects", card, ownerIdx, {});
    });
  }

  // ---------- Reactieve triggers (Effecten-specificatie Fase D, Stap 10, 2026-11-24) ----------
  // OnExhausted / OnReady / OnDamaged / OnBanish vuren voor DE KAART DIE HET OVERKOMT (D3), enkel bij automatische
  // bronnen (D2): de Exhaust/Ready-acties (setTapped met opts.reactive), de cost ExhaustSelf en Slumber-tikken
  // (payCosts/tickSlumberOnce via emitPaymentReactions/emitReadiedEvents), schade aan een permanent door een effect
  // (addCounterToInstance met opts.auto + opts.reactiveDamage), Banish (moveCardByEffect) en de Wizard-schade-banish
  // (takeStackDamage; OnBanish vuurt vanuit elke zone, een keer per gebanishte kaart, D6). Handmatige knoppen,
  // handmatige tellers en 'een kaart komt exhausted in spel' (summoning sickness) vuren niets.
  // Wachtrij (D7): emitReactiveEvent zet de gebeurtenis in reactiveQueue; zodra het buitenste effecten-blok
  // (reactiveBlock) klaar is, handelt flushReactiveEvents ze af, eerst-erin-eerst-eruit. Buiten een blok worden ze
  // meteen afgehandeld. Diepte (D1): gebeurtenissen die door een reactief effect zelf veroorzaakt worden
  // (reactiveDepth >= REACTIVE_MAX_DEPTH) vuren niet meer; logregel type "reactief-skip". Per gebeurtenis geldt
  // dezelfde volgorde als elders: direct -> kaart -> Damage -> Inflict. Instelling: reactiveEffects.
  let reactiveQueue = [];
  let reactiveBlockDepth = 0;
  let reactiveDepth = 0;

  function reactiveBlock(fn){
    reactiveBlockDepth++;
    try { return fn(); }
    finally {
      reactiveBlockDepth--;
      if (reactiveBlockDepth === 0) flushReactiveEvents();
    }
  }

  function emitReactiveEvent(trigger, ownerIdx, card, sourceRef){
    if (!A() || !card) return;
    ensureArenaSettings();
    const verdict = decideReactiveEvent({ enabled: !!A().settings.reactiveEffects, trigger: trigger, effects: getEffectiveEffects(card), depth: reactiveDepth });
    if (verdict.code === "diepte"){
      logAction(`⚠️ "${card.name || "(naamloos)"}": ${trigger} niet afgevuurd — veroorzaakt door een reactief effect (maximale diepte ${REACTIVE_MAX_DEPTH})`, "reactief-skip");
      return;
    }
    if (!verdict.queue) return;
    const ev = makeReactiveEvent(trigger, ownerIdx, card.id, sourceRef, reactiveDepth);
    if (!ev) return;
    reactiveQueue.push(ev);
    if (reactiveBlockDepth === 0) flushReactiveEvents();
  }

  function emitReadiedEvents(ownerIdx, readied){
    (readied || []).forEach(r => {
      const c = (r && r.ci) ? findCard(r.ci.cardId) : null;
      if (c) emitReactiveEvent("OnReady", ownerIdx, c, { playerIdx: ownerIdx, zone: r.zone, instanceId: r.ci.instanceId });
    });
  }

  // Na het betalen van kosten (payCosts): OnReady voor de kaarten die door de Slumber-tikken ready werden, daarna
  // OnExhausted voor de bron-kaart zelf als ExhaustSelf betaald werd (betaalvolgorde: Action-tikken, dan Exhaust).
  function emitPaymentReactions(ownerIdx, zone, ci, card, paid){
    reactiveBlock(() => {
      emitReadiedEvents(ownerIdx, paid && paid.readied);
      if (paid && paid.exhausted && ci && card) emitReactiveEvent("OnExhausted", ownerIdx, card, { playerIdx: ownerIdx, zone: zone, instanceId: ci.instanceId });
    });
  }

  function fireReactiveTriggerEffects(ev, card){
    const owner = A().players[ev.ownerIdx];
    logAction(`🔔 ${ev.trigger}: "${card.name || "(naamloos)"}"${owner ? ` (${owner.name})` : ""}`, "reactive");
    fireDirectTriggerEffects(ev.trigger, "reactiveEffects", card, ev.ownerIdx, { sourceRef: ev.sourceRef });
    fireDamageTriggerEffects(ev.trigger, "reactiveEffects", card, ev.ownerIdx, null);
    fireInflictTriggerEffects(ev.trigger, "reactiveEffects", card, ev.ownerIdx, {});
  }

  // Handelt wachtende gebeurtenissen af (zonder filter: alle; met filter: enkel de passende, bv. de OnDamaged van een
  // kaart die op het punt staat te sterven, D4). Tijdens een handler telt alles als een blok, zodat geneste blokken
  // niet vroegtijdig de rest van de rij afhandelen.
  function flushReactiveEvents(filter){
    let ev, processed = 0;
    while ((ev = dequeueReactiveEvent(reactiveQueue, filter))){
      const card = findCard(ev.cardId);
      if (!card) continue;
      const prevDepth = reactiveDepth;
      reactiveDepth = ev.depth + 1;
      reactiveBlockDepth++;
      try { fireReactiveTriggerEffects(ev, card); processed++; }
      finally { reactiveBlockDepth--; reactiveDepth = prevDepth; }
    }
    if (processed && reactiveBlockDepth === 0){
      saveArena();
      renderArenaBoard();
    }
  }

  // ---------- Inflict op de stack (2026-11-07) ----------
  // Zie Inflict-specificatie (Burden-infliction).txt. Een Inflict-effect zet een aparte
  // stack-entry (geen kaart) op de stack; het SLACHTOFFER krijgt priority en klikt
  // "Receive Burden" (zoals bij schade). Pas dan komen er verse Burden-instanties in zijn
  // discard (applyInflict, game-mechanics.js). Een geinflicte Burden wordt geplaatst,
  // niet gecast of gediscard: haar eigen OnResolve/OnDiscard-effecten vuren niet.
  // Entry: { instanceId, isInflict:true, sourceCardId, sourceLabel, casterIdx, targetIdx,
  //          burdenCardId, amount, baseAmount, priorityWith: targetIdx }
  // Elk Inflict-effect = een eigen entry, dus een kaart met Damage- EN Inflict-effect geeft
  // het slachtoffer twee aparte acties.
  // Vuurt enkel als de instelling van de trigger (settingKey) EN inflictEffects aanstaan.
  // ctx: { targetRef, triggeringIdx } (zie resolveInflictTargetIdx).
  function fireInflictTriggerEffects(triggerName, settingKey, card, casterIdx, ctx){
    if (!A() || !card || casterIdx === undefined || casterIdx === null) return;
    ensureArenaSettings();
    if (!A().settings[settingKey] || !A().settings.inflictEffects) return;
    ctx = ctx || {};
    const label = card.name || "(naamloos)";
    getEffectiveEffects(card)
      .filter(e => e.kind === "trigger" && e.trigger === triggerName && e.action === "Inflict")
      .forEach(eff => {
        const amount = Math.max(0, parseInt(eff.value, 10) || 0);
        if (amount <= 0) return;
        const skip = (why) => logAction(`⚠️ "${label}": ${triggerName}-inflict niet toegepast — ${why}`, "inflict-skip");
        if (!eff.burdenId) return skip("geen Burden gekozen op het effect");
        const burden = findCard(eff.burdenId);
        if (!burden || burden.type !== "Burden") return skip("de gekozen Burden bestaat niet (meer) in de collectie");
        const res = resolveInflictTargetIdx(eff, { casterIdx: casterIdx, triggeringIdx: ctx.triggeringIdx, targetRef: ctx.targetRef });
        if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
        pushInflictToStack({ sourceCardId: card.id, sourceLabel: label, casterIdx: casterIdx, targetIdx: res.idx, burdenCardId: burden.id, amount: amount, silent: true });
      });
  }

  function pushInflictToStack(opts){
    if (!A() || !Array.isArray(A().stack)) return;
    const amt = Math.max(0, parseInt(opts.amount, 10) || 0);
    const burden = findCard(opts.burdenCardId);
    const burdenName = burden ? (burden.name || "(naamloos)") : "(verwijderde kaart)";
    const target = A().players[opts.targetIdx];
    A().stack.push({
      instanceId: uid(),
      isInflict: true,
      sourceCardId: opts.sourceCardId || null,
      sourceLabel: opts.sourceLabel || "",
      casterIdx: opts.casterIdx,
      targetIdx: opts.targetIdx,
      burdenCardId: opts.burdenCardId,
      amount: amt,
      baseAmount: amt,
      // Het slachtoffer krijgt priority: die mag eerst reageren of de Burden(s) nemen.
      priorityWith: opts.targetIdx
    });
    logAction(`☠️ ${opts.sourceLabel ? `"${opts.sourceLabel}"` : "?"} — ${amt}× Burden "${burdenName}" op de stack → ${target ? target.name : "?"}`, "inflict-stack");
    if (!opts.silent){
      saveArena();
      renderArenaBoard();
    }
  }

  function setStackInflictAmount(entryId, value){
    if (!A() || !Array.isArray(A().stack)) return;
    const entry = A().stack.find(e => e && e.isInflict && e.instanceId === entryId);
    if (!entry) return;
    entry.amount = Math.max(0, parseInt(value, 10) || 0);
    saveArena();
    renderArenaBoard();
  }

  // Klik op "Receive X Burden(s)": enkel op de bovenste stack-entry, enkel door de client
  // van het slachtoffer (solo-modus: altijd), enkel als Resolve aanstaat. De entry wordt
  // eerst gepopt, dus een dubbele klik kan de Burden niet twee keer toepassen.
  function takeStackInflict(actingIdx, entryId){
    if (!A() || !Array.isArray(A().stack) || A().stack.length === 0) return;
    const entry = A().stack[A().stack.length - 1];
    if (!entry || !entry.isInflict || entry.instanceId !== entryId) return;
    if (A().settings && A().settings.resolveEnabled === false) return;
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== entry.targetIdx) return;

    A().stack.pop();
    const target = A().players[entry.targetIdx];
    if (!target){ saveArena(); renderArenaBoard(); return; }

    const amount = Math.max(0, parseInt(entry.amount, 10) || 0);
    const created = applyInflict(target, entry.burdenCardId, amount);
    const burden = findCard(entry.burdenCardId);
    const burdenName = burden ? (burden.name || "(naamloos)") : "(verwijderde kaart)";
    const adjusted = (entry.baseAmount !== undefined && entry.baseAmount !== amount) ? ` (oorspronkelijk ${entry.baseAmount})` : "";
    const sourceTxt = entry.sourceLabel ? ` van "${entry.sourceLabel}"` : "";
    let text;
    if (created.length === 0) text = `☠️ ${target.name} krijgt geen Burden "${burdenName}"${adjusted}${sourceTxt}`;
    else text = `☠️ ${target.name} krijgt ${created.length}× Burden "${burdenName}" in de discard${adjusted}${sourceTxt}`;
    logAction(text, "inflict");
    saveArena();
    renderArenaBoard();
  }

  function setStackDamageAmount(entryId, value){
    if (!A() || !Array.isArray(A().stack)) return;
    const entry = A().stack.find(e => e && e.isDamage && e.instanceId === entryId);
    if (!entry) return;
    entry.amount = Math.max(0, parseInt(value, 10) || 0);
    saveArena();
    renderArenaBoard();
  }

  // Klik op "Take X ... damage": enkel op de bovenste stack-entry, enkel door de
  // client van het doelwit (solo-modus: altijd), en enkel als Resolve aanstaat.
  // De entry wordt eerst van de stack gehaald, dus een dubbele klik of een
  // heraangeboden stand kan de schade niet twee keer toepassen.
  function takeStackDamage(actingIdx, entryId){
    if (!A() || !Array.isArray(A().stack) || A().stack.length === 0) return;
    const entry = A().stack[A().stack.length - 1];
    if (!entry || !entry.isDamage || entry.instanceId !== entryId) return;
    if (A().settings && A().settings.resolveEnabled === false) return;
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== entry.targetIdx) return;

    A().stack.pop();
    const target = A().players[entry.targetIdx];
    if (!target){ saveArena(); renderArenaBoard(); return; }

    const type = entry.damageType;
    const amount = Math.max(0, parseInt(entry.amount, 10) || 0);
    const result = banishForWizardDamage(target, type, amount);
    const names = result.banished.map(b => {
      const c = findCard(b.cardId);
      return c ? (c.name || "(naamloos)") : "(verwijderde kaart)";
    });
    const adjusted = (entry.baseAmount !== undefined && entry.baseAmount !== amount) ? ` (oorspronkelijk ${entry.baseAmount})` : "";
    const sourceTxt = entry.sourceLabel ? ` van "${entry.sourceLabel}"` : "";
    let text = `💥 ${target.name} neemt ${amount} ${DAMAGE_TYPE_LABELS[type] || type}-schade${adjusted}${sourceTxt}`;
    if (amount === 0) text += " — niets gebanisht";
    else text += ` — ${result.banished.length} kaart(en) gebanisht (${DAMAGE_TYPE_ZONE_TEXT[type] || "?"})` + (names.length ? `: ${names.join(", ")}` : "");
    if (result.shortfall > 0) text += ` — ${result.shortfall} schadepunt(en) zonder kaart om te banishen`;
    logAction(text, "damage");
    // Fase D (D6/D9): OnBanish voor elke door de Wizard-schade gebanishte kaart (uit deck/hand/discard), tenzij de
    // schade-entry zelf door een reactief effect op de stack kwam.
    if (!entry.fromReactive){
      reactiveBlock(() => {
        result.banished.forEach(b => {
          const bc = findCard(b.cardId);
          if (bc) emitReactiveEvent("OnBanish", entry.targetIdx, bc, null);
        });
      });
    }
    saveArena();
    renderArenaBoard();
  }

  // Minion-Attack activeren (vanuit de zoom-overlay van een in-play kaart): de
  // Minion exhaust en een damage-entry (waarde = haar stat in de zone waarin ze
  // ligt, type = die zone) komt op de stack tegen de Wizard van de tegenstander.
  // Waarde en type zijn een momentopname bij activatie (Interpreter-spec L2).
  // actingIdx = welke speler deze client bedient (null = geen restrictie). Geeft { ok:true } of
  // { ok:false, title?, reason? } terug; de UI toont reason als melding (2026-11-25: geen popups in de engine).
  function attackWithMinion(actingIdx, playerIdx, zone, instanceId){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!ci || !card) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx){
      return refuse("Attack niet toegestaan", "Je kan enkel aanvallen met je eigen kaarten.");
    }
    const damageType = PERMANENT_DAMAGE_STATKEY[zone];
    const attackEffect = damageType ? getEffectiveEffects(card).find(e => e.kind === "activated" && e.isAttack) : null;
    if (!attackEffect) return { ok: false };
    // Stap 6: alle kosten (Spite/Action/SelfVulnerable/ExhaustSelf) eerst controleren, daarna pas betalen.
    const owner = A().players[playerIdx];
    const costCheck = canPayCosts(attackEffect.costs, owner, ci, card, zone);
    if (!costCheck.ok) return refuse("Attack niet toegestaan", costCheck.reason);
    const amount = permanentRelevantStat(card, zone);
    if (amount <= 0){
      return refuse("Geen schade", `"${card.name || "(naamloos)"}" heeft ${DAMAGE_TYPE_LABELS[damageType]}-stat 0 in deze zone en doet dus geen schade.`);
    }
    // Betalen in vaste volgorde (game-mechanics.js payCosts): Spite, Action (tikt Slumber), SelfVulnerable, ExhaustSelf als laatste.
    const paid = payCosts(attackEffect.costs, owner, ci, card, zone);
    if (!paid.ok) return refuse("Attack niet toegestaan", paid.reason);
    let costTxt = paid.parts.length ? ` (${paid.parts.join(", ")})` : "";
    if (paid.tickedCount || paid.readiedCount){
      costTxt += ` — Slumber: ${paid.tickedCount} getikt, ${paid.readiedCount} ready`;
    }
    logAction(`⚔️ ${owner ? owner.name : "?"} valt aan met "${card.name || "(naamloos)"}"${costTxt}`, "attack");
    pushDamageToStack({
      sourceCardId: card.id,
      sourceLabel: card.name || "(naamloos)",
      casterIdx: playerIdx,
      targetIdx: otherPlayerIdx(playerIdx),
      damageType: damageType,
      amount: amount,
      silent: true
    });
    // Fase D: OnReady/OnExhausted door de betaalde kosten (Slumber-tikken, ExhaustSelf), na de Attack zelf.
    emitPaymentReactions(playerIdx, zone, ci, card, paid);
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }

  // ---------- Generieke activated abilities (Effecten-specificatie Stap 7, 2026-11-22) ----------
  // Een activated effect dat geen Attack is: de eigenaar betaalt de kosten bij activatie (canPayCosts/
  // payCosts, zoals de Attack) en er komt een isAbility-entry op de stack. De TEGENSTANDER krijgt eerst
  // priority; na zijn Resolve-pass resolvet de eigenaar en wordt het effect uitgevoerd (resolveAbilityEntry).
  // Het effect is een momentopname bij activatie. Eerste versie: Draw/GainAction/GainSpite (direct),
  // Damage en Inflict (nieuwe damage-/inflict-entry), enkel doelwitten zonder keuze
  // (resolveAbilityTargetIdx). Instellingen: abilityEffects (+ directEffects / inflictEffects).
  // Entry: { instanceId, isAbility:true, sourceCardId, sourceLabel, casterIdx, effect, priorityWith }
  function listAbilityEffects(card){
    return card ? getEffectiveEffects(card).filter(e => e.kind === "activated" && !e.isAttack) : [];
  }

  // Waarom deze ability nu niet kan ("" = kan wel). Enkel regels die niet van de kosten afhangen.
  function abilityUnsupportedReason(eff){
    ensureArenaSettings();
    if (!A().settings.abilityEffects) return "Ability-effecten staan uit (tandwiel-menu).";
    if (!eff || !EFFECT_SUPPORT.abilityActions.includes(eff.action)) return `De actie "${eff ? eff.action : "?"}" wordt bij een ability nog niet ondersteund.`;
    if (EFFECT_SUPPORT.directActions.includes(eff.action) && !A().settings.directEffects) return "Directe effecten staan uit (tandwiel-menu).";
    if (eff.action === "Inflict" && !A().settings.inflictEffects) return "Inflict-effecten staan uit (tandwiel-menu).";
    return "";
  }

  function abilityActivationCheck(playerIdx, zone, ci, card, eff){
    const why = abilityUnsupportedReason(eff);
    if (why) return { ok: false, reason: why };
    return canPayCosts(eff.costs, A().players[playerIdx], ci, card, zone);
  }

  // Activeert een generieke ability (vanuit de zoom-overlay van een in-play kaart). actingIdx = welke speler
  // deze client bedient (null = geen restrictie, bv. solo). Geeft { ok:true } of { ok:false, title?, reason? }
  // terug; de UI toont reason als melding (2026-11-25: geen popups meer in de engine).
  function activateAbility(actingIdx, playerIdx, zone, instanceId, abilityIdx){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!ci || !card || !isInPlayZone(zone)) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx){
      return refuse("Ability niet toegestaan", "Je kan enkel abilities activeren van je eigen kaarten.");
    }
    const eff = listAbilityEffects(card)[abilityIdx];
    if (!eff) return { ok: false };
    const check = abilityActivationCheck(playerIdx, zone, ci, card, eff);
    if (!check.ok) return refuse("Ability niet toegestaan", check.reason);
    const owner = A().players[playerIdx];
    const paid = payCosts(eff.costs, owner, ci, card, zone);
    if (!paid.ok) return refuse("Ability niet toegestaan", paid.reason);
    let costTxt = paid.parts.length ? ` (${paid.parts.join(", ")})` : "";
    if (paid.tickedCount || paid.readiedCount){
      costTxt += ` — Slumber: ${paid.tickedCount} getikt, ${paid.readiedCount} ready`;
    }
    const label = card.name || "(naamloos)";
    const burden = eff.burdenId ? findCard(eff.burdenId) : null;
    A().stack.push({
      instanceId: uid(),
      isAbility: true,
      sourceCardId: card.id,
      sourceLabel: label,
      casterIdx: playerIdx,
      effect: JSON.parse(JSON.stringify(eff)),
      effectText: describeAbilityEffect(eff, burden ? (burden.name || "") : ""),
      // Net als bij een gecaste kaart krijgt eerst de tegenstander de kans om te reageren.
      priorityWith: otherPlayerIdx(playerIdx)
    });
    logAction(`🔧 ${owner ? owner.name : "?"} activeert een ability van "${label}"${costTxt}: ${describeAbilityEffect(eff, burden ? (burden.name || "") : "")}`, "ability");
    // Fase D: OnReady/OnExhausted door de betaalde kosten (Slumber-tikken, ExhaustSelf), na de activatie zelf.
    emitPaymentReactions(playerIdx, zone, ci, card, paid);
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }

  // Voert het effect van een geresolvede ability uit (de entry is al van de stack gehaald).
  // Geen saveArena/render hier: de aanroeper (resolveStackTop) slaat zelf op.
  function resolveAbilityEntry(entry){
    const eff = entry.effect;
    const label = entry.sourceLabel || "(naamloos)";
    const casterIdx = entry.casterIdx;
    const skip = (why) => logAction(`⚠️ "${label}": ability niet toegepast — ${why}`, "ability-skip");
    ensureArenaSettings();
    const why = abilityUnsupportedReason(eff);
    if (why) return skip(why);
    const amount = Math.max(0, parseInt(eff.value, 10) || 0);
    if (amount <= 0) return skip("waarde is 0");
    const res = resolveAbilityTargetIdx(eff, casterIdx);
    if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
    logAction(`🔧 Ability van "${label}" resolvet: ${entry.effectText || describeAbilityEffect(eff)}`, "ability");
    if (DIRECT_ACTION_HANDLERS[eff.action]){
      DIRECT_ACTION_HANDLERS[eff.action](res.idx, amount, label);
    } else if (eff.action === "Damage"){
      if (!eff.damageType) return skip("geen schadetype gekozen op het effect");
      pushDamageToStack({ sourceCardId: entry.sourceCardId, sourceLabel: label, casterIdx: casterIdx, targetIdx: res.idx, damageType: eff.damageType, amount: amount, silent: true });
    } else if (eff.action === "Inflict"){
      if (!eff.burdenId) return skip("geen Burden gekozen op het effect");
      const burden = findCard(eff.burdenId);
      if (!burden || burden.type !== "Burden") return skip("de gekozen Burden bestaat niet (meer) in de collectie");
      pushInflictToStack({ sourceCardId: entry.sourceCardId, sourceLabel: label, casterIdx: casterIdx, targetIdx: res.idx, burdenCardId: burden.id, amount: amount, silent: true });
    }
  }

  // Direct damage (bv. een spell): vanuit de zoom-overlay van een kaart die op de
  // stack ligt. Het schadetype is (nog) geen veld op een effect, dus de caster
  // kiest het soms zelf; X start op de waarde van het eerste Damage-effect van de
  // kaart (of 1) en is daarna nog aan te passen op de damage-entry zelf.
  // Sinds 2026-11-25 (engine/UI-scheiding): geen popups hier. Geeft { ok:false, title?, reason? } terug
  // (reason aanwezig = de UI toont die als melding), { ok:true } als de schade al op de stack gezet is, of
  // { ok:true, choose:{ title, base } } als de UI de caster eerst een schadetype moet laten kiezen; die
  // roept daarna pushChosenDamage(base, typeKey) aan.
  function planStackDamage(actingIdx, ci){
    const card = findCard(ci.cardId);
    const casterIdx = ci.casterIdx;
    if (!card || casterIdx === undefined || !A().players[casterIdx]) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== casterIdx){
      return refuse("Niet toegestaan", "Enkel de caster kan schade van deze kaart op de stack leggen.");
    }
    const dmgEffect = getEffectiveEffects(card).find(e => e.action === "Damage" && e.value > 0);
    const amount = dmgEffect ? dmgEffect.value : 1;
    const base = {
      sourceCardId: card.id,
      sourceLabel: card.name || "(naamloos)",
      casterIdx: casterIdx,
      targetIdx: otherPlayerIdx(casterIdx),
      amount: amount
    };
    // Sinds 2026-10-10 kan een Damage-effect zijn schadetype zelf vastleggen
    // (cardbuilder, veld damageType): dan hoeft de caster het niet meer te kiezen.
    if (dmgEffect && DAMAGE_TYPE_LIST.includes(dmgEffect.damageType)){
      pushDamageToStack(Object.assign({}, base, { damageType: dmgEffect.damageType }));
      return { ok: true };
    }
    return { ok: true, choose: { title: `💥 "${card.name || "(naamloos)"}" — ${amount} schade, welk type?`, base: base } };
  }

  // Tweede helft van planStackDamage: de caster koos in de UI een schadetype.
  function pushChosenDamage(base, typeKey){
    if (!A() || !base || !DAMAGE_TYPE_LIST.includes(typeKey)) return;
    pushDamageToStack(Object.assign({}, base, { damageType: typeKey }));
  }

  // Rest-triggers (2026-11-07): OnRest (eigen kaarten van wie rust) en OnOpponentRest
  // (kaarten van de andere speler) vuren enkel bij de Rest van END TURN (turnRedux),
  // niet bij de losse Rest-knop. Elke bron-kaart in een in-play zone vuurt, in vaste
  // volgorde; exhausted kaarten tellen mee. Draait op de client die END TURN uitvoert.
  // phase (2026-11-21): "stack" vuurt de Inflict-effecten (stack-entries, vóór de discard);
  // "direct" vuurt de directe effecten (Draw/Gain...), aangeroepen NA de discard via de
  // afterDiscard-hook van endPlayerTurn. Elke fase vuurt dus precies één keer per END TURN.
  function fireRestTriggers(restingIdx, phase){
    if (!A()) return;
    ensureArenaSettings();
    if (!A().settings.restEffects) return;
    reactiveBlock(() => {
      ["OnRest", "OnOpponentRest"].forEach(triggerName => {
        collectRestTriggerSources(A().players, restingIdx, triggerName).forEach(src => {
          const card = findCard(src.ci.cardId);
          if (!card) return;
          if (phase === "direct") fireDirectTriggerEffects(triggerName, "restEffects", card, src.ownerIdx, { triggeringIdx: restingIdx, sourceRef: { playerIdx: src.ownerIdx, zone: src.zone, instanceId: src.ci.instanceId } });
          else fireInflictTriggerEffects(triggerName, "restEffects", card, src.ownerIdx, { triggeringIdx: restingIdx });
        });
      });
    });
  }

  return {
    getZoneArray,
    findInstance,
    removeInstance,
    logAction,
    performCardMove,
    addCounterToInstance,
    removeCounterFromInstance,
    setTapped,
    otherPlayerIdx,
    drawCards,
    pushBurdenToStack,
    discardCardsWithTriggers,
    moveCardsBetweenZones,
    startConsult,
    resolveConsult,
    cancelConsult,
    fireConsultTriggerEffects,
    emitEnterHandEvents,
    pushDamageToStack,
    fireOnResolveEffects,
    fireOnDiscardEffects,
    fireDamageTriggerEffects,
    moveCardByEffect,
    applyCounterEffect,
    fireCardTriggerEffects,
    fireDirectTriggerEffects,
    fireDirectActionEffects,
    fireTurnTriggers,
    fireOnPlayedEffects,
    fireEnterPlayEffects,
    fireLeavePlayEffects,
    reactiveBlock,
    emitReactiveEvent,
    emitReadiedEvents,
    emitPaymentReactions,
    fireReactiveTriggerEffects,
    flushReactiveEvents,
    fireInflictTriggerEffects,
    pushInflictToStack,
    setStackInflictAmount,
    takeStackInflict,
    setStackDamageAmount,
    takeStackDamage,
    attackWithMinion,
    listAbilityEffects,
    abilityUnsupportedReason,
    abilityActivationCheck,
    activateAbility,
    resolveAbilityEntry,
    planStackDamage,
    pushChosenDamage,
    fireRestTriggers,
    ZONE_LABELS,
    DIRECT_ACTION_HANDLERS,
    CARD_ACTION_HANDLERS,
    DAMAGE_TYPE_LABELS,
    DAMAGE_TYPE_ICONS,
    DAMAGE_TYPE_ZONE_TEXT
  };
}

// Node (tests): module.exports voor `require`; in de browser is createGameEngine gewoon een global.
if (typeof module !== "undefined" && module.exports) module.exports = { createGameEngine };
