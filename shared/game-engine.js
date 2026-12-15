/* ==========================================================================
   shared/game-engine.js — de effecten-/schade-engine van de Test-arena
   (2026-11-25, engine/UI-scheiding; zie Architectuur.txt)

   Wat hier zit: het uitvoeren van spelregels op de arena-state: zone-helpers en
   verplaatsen, tellers/exhaust, schade en Inflict op de stack, de effect-handlers
   (Draw/Gain/ModifyShield, Exhaust/Ready/AddCounter/RemoveCounter/ReturnToHand/Banish),
   alle fire*-dispatchers (OnResolve, OnDiscard, OnPlayed, OnEnterPlay/OnLeavePlay,
   turn- en rest-triggers), de reactieve wachtrij, het nemen van schade/Burdens van de
   stack, de Minion-Attack en generieke abilities.

   Sinds 2.4 ook het beurtverloop en legalActions/performAction, en sinds 2026-12-15 ALLE spelregels: de engine
   controleert zelf beurt, priority, kosten, zone en doelwit, ook als de UI dat niet doet.
   Wat hier NIET zit: DOM, popups, drag & drop, tabbladen en multiplayer-transport. De arena toont en geeft door.
   Vrije ingrepen (tellers, vrij verplaatsen, schudden ...) zijn geen zetten: die zitten apart in engine.manual en worden
   onder "Volledige regels" geweigerd tot iemand de correcties aanzet (setCorrections).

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
  // Stap 6: bij elke save eerst de notities van de static-bewaker in het log zetten (eenmalig per tekst).
  const saveArena = () => {
    if (typeof takeStaticGuardNotes === "function" && A()){
      takeStaticGuardNotes().forEach(n => {
        const text = n.reader === n.skipped
          ? `ℹ️ Voorwaardelijke statics: de voorwaarde van "${n.reader}" negeert de eigen static van die kaart (een voorwaarde ziet geen voorwaardelijke statics)`
          : `ℹ️ Voorwaardelijke statics: de voorwaarde van "${n.reader}" negeert de voorwaardelijke static van "${n.skipped}" (een voorwaarde ziet geen andere voorwaardelijke statics)`;
        if (!Array.isArray(A().log) || !A().log.some(l => l.text === text)) logAction(text, "static-guard");
      });
    }
    env.save();
  };
  const renderArenaBoard = () => env.render();
  // Standaard weigering: de UI toont title/reason als melding (zonder reason: stil negeren).
  const refuse = (title, reason) => ({ ok: false, title: title, reason: reason });
  // Dwingt deze partij de regels af? (instelling enforceCastLegality; aan bij "Volledige regels", uit bij "Handmatig")
  const rulesOn = () => { ensureArenaSettings(); return !!(A() && A().settings && A().settings.enforceCastLegality); };
  const NOT_STARTED = "Het spel is nog niet gestart — wacht tot beide spelers Ready zijn.";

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
    // Fase 1.3 (auteur 2026-12-06): een Destiny die het spel verlaat wordt ALTIJD gebanisht, op elke manier (offeren,
    // Destroy, sterven, terug naar hand of deck, ook handmatig slepen). Van een in-play zone naar hand/deck/discard -> banished.
    const movedCard = findCard(ci.cardId);
    let destinyNote = "";
    if (movedCard && movedCard.type === "Destiny" && isInPlayZone(srcZone) && destZone !== "stack" && destZone !== "banished" && !isInPlayZone(destZone)){
      destinyNote = ` (Destiny: altijd gebanisht i.p.v. ${ZONE_LABELS[destZone] || destZone})`;
      destZone = "banished";
    }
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
    logAction(`${cardName}: ${fromLabel} → ${toLabel}${byTxt}${destinyNote}`, "move");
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
      if (isPermanentVulnerable(card, zone, ci.counters) && cardHasRule(card, ci, "cannotDie")){
        logAction(`🪳 "${card ? (card.name || "(naamloos)") : "?"}" zou sterven, maar sterft niet`, "death");
        if (opts && opts.auto && opts.reactiveDamage && card) emitReactiveEvent("OnDamaged", playerIdx, card, { playerIdx: playerIdx, zone: zone, instanceId: instanceId });
        if (!silent){ saveArena(); renderArenaBoard(); }
        return;
      }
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
          // Big bang (Hiaat 3): OnDies voor de gestorven kaart zelf (niet bij Sacrifice).
          emitReactiveEvent("OnDies", playerIdx, card, null);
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
  // Careful (fase 1.2): hoeveel kaarten blijven er bij het schudden in de discard van deze speler? Een per eigen kaart in play
  // met static rule keepOnShuffle (scope controller). Aanname: de laatst gediscarde kaart(en) blijven liggen.
  function keepOnShuffleCount(playerIdx){
    if (!staticsOn()) return 0;
    const p = A().players[playerIdx];
    let n = 0;
    IN_PLAY_ZONES.forEach(z => ((p && p[z]) || []).forEach(ci => {
      const card = findCard(ci.cardId);
      if (card && cardHasRule(card, ci, "keepOnShuffle")) n++;
    }));
    return n;
  }
  function drawCards(playerIdx, n){
    const p = A().players[playerIdx];
    let drawn = 0;
    const drawnCards = [];
    for (let i = 0; i < n; i++){
      if (p.deck.length === 0){
        const keep = keepOnShuffleCount(playerIdx);
        if (p.discard.length <= keep) break;
        const kept = keep ? p.discard.slice(p.discard.length - keep) : [];
        p.deck = p.deck.concat(keep ? p.discard.slice(0, p.discard.length - keep) : p.discard);
        p.discard = kept;
        shuffleArray(p.deck);
        logAction(`🔀 ${p.name} schudt de discard (${p.deck.length} kaart(en)) terug in het deck` +
          (kept.length ? ` — ${kept.map(x => { const c = findCard(x.cardId); return `"${c ? (c.name || "(naamloos)") : "?"}"`; }).join(", ")} blijft liggen (Careful)` : ""), "shuffle");
        firePlayerEvent("OnShuffle", playerIdx, { amount: p.deck.length });
      }
      const top = p.deck.shift();
      p.hand.push(top);
      drawnCards.push(top);
      drawn++;
    }
    // OnEnterHand (Consult-spec C5b): elke getrokken kaart met zo'n effect vuurt voor zichzelf (reactieve wachtrij).
    // ROADMAP 2.3: statistieken (shared/game-stats.js).
    if (drawnCards.length && typeof statsAdd === "function") statsAdd(A(), "draws", playerIdx, drawnCards.length);
    emitEnterHandEvents(playerIdx, drawnCards);
    // Hiaat 3: OnCardDrawn, een keer per getrokken kaart (ook de 5 kaarten bij het begin van de beurt). De getrokken
    // kaart zelf reageert niet (daarvoor is er OnEnterHand).
    if (drawnCards.length){
      reactiveBlock(() => drawnCards.forEach(ci => {
        const c = ci ? findCard(ci.cardId) : null;
        if (c) firePlayerEvent("OnCardDrawn", playerIdx, { card: c, amount: 1 }, { excludeInstanceId: ci.instanceId });
      }));
    }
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
  // Discard als kost (fase 1.2, Bellows): payCosts gaf { discard: [{ value, filter }] }. Aanname: de engine kiest de eerste
  // passende kaart(en) in de hand (geen keuzevenster); ze worden gediscard zoals elke discard (Burden-stack, OnDiscard).
  function payDiscardCosts(playerIdx, paid, excludeInstanceId, label){
    if (!paid || !Array.isArray(paid.discard) || !paid.discard.length) return;
    const p = A().players[playerIdx];
    paid.discard.forEach(d => {
      const pool = discardCostPool(p, d.filter, findCard).filter(h => h.instanceId !== excludeInstanceId).slice(0, d.value);
      const cis = pool.map(h => removeInstance(playerIdx, "hand", h.instanceId)).filter(Boolean);
      if (!cis.length) return;
      logAction(`🗑️ "${label}": ${p.name} discardt ${cis.map(x => { const c = findCard(x.cardId); return `"${c ? (c.name || "(naamloos)") : "?"}"`; }).join(", ")} als kost`, "direct");
      discardCardsWithTriggers(playerIdx, cis, { silent: true });
    });
  }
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
        if (!effectActive(eff, { casterIdx: ownerIdx, card: card, label: label, trigger: triggerName, sourceRef: ctx.sourceRef, targetRef: ctx.targetRef, triggeringIdx: ctx.triggeringIdx, event: ctx.event }).active) return;
        if (!EFFECT_SUPPORT.consultTargets.includes(eff.target)) return skip(`target "${eff.target}" wordt bij Consult niet ondersteund`);
        const res = resolveInflictTargetIdx(eff, { casterIdx: ownerIdx, triggeringIdx: ctx.triggeringIdx, targetRef: ctx.targetRef });
        if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
        startConsult({
          // consultChooser "owner" (Hiaat 8b): de eigenaar van de zone kiest zelf (Frantic Nightmare).
          casterIdx: eff.consultChooser === "owner" ? res.idx : ownerIdx, ownerIdx: res.idx,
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
  // Blokkeren (kaarten offeren) gaat sinds ROADMAP 3.2 via entry.blockers (zie setStackDamageBlockers); X kan nog
  // manueel aangepast worden. Het SCHILD gaat sinds 2026-12-05 automatisch (setting
  // shieldEffects): het vangt eerst zoveel punten op als het groot is en zakt
  // daarmee (absorbWithShield). Wat overblijft banisht 1 kaart per punt: Body =
  // top van het deck, Mind = willekeurig uit de hand, Soul = willekeurig uit de
  // discard (banishForWizardDamage, shared/game-mechanics.js).
  // Entry: { instanceId, isDamage:true, sourceCardId, sourceLabel, casterIdx,
  //          targetIdx, damageType:"body"|"mind"|"soul", amount, baseAmount,
  //          priorityWith: targetIdx }
  function pushDamageToStack(opts){
    if (!A() || !Array.isArray(A().stack)) return;
    let amt = Math.max(0, parseInt(opts.amount, 10) || 0);
    let type = opts.damageType;
    // Hiaat 4 (big bang): statics die Wizard-schade wijzigen (damageConvert, dan damageDelta), op het moment van op de stack zetten.
    if (!opts.noStatics){
      const mod = wizardDamageStatics({ casterIdx: opts.casterIdx, targetIdx: opts.targetIdx, type: type, amount: amt, sourceCardId: opts.sourceCardId, sourceRef: opts.sourceRef });
      type = mod.type; amt = mod.amount;
    }
    A().stack.push({
      instanceId: uid(),
      isDamage: true,
      sourceCardId: opts.sourceCardId || null,
      sourceLabel: opts.sourceLabel || "",
      // Hiaat 8a: plek van de bron als die een kaart in play is (Minion-Attack), voor target eventSource.
      sourceRef: opts.sourceRef || null,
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
    if (opts.targetCardRef) A().stack[A().stack.length - 1].targetCardRef = opts.targetCardRef;
    // Stampede (auteur 2026-12-06): deze schade kan niet verminderd worden door kaarten uit spel te offeren (blokkeren).
    // Geen blokkers (blockCheck) en de manuele X-teller kan niet onder baseAmount. Schild en PreventDamage werken wel.
    if (opts.noBlock) A().stack[A().stack.length - 1].noBlock = true;
    const caster = A().players[opts.casterIdx];
    const target = A().players[opts.targetIdx];
    if (opts.targetCardRef){
      const tci = findInstance(opts.targetCardRef.playerIdx, opts.targetCardRef.zone, opts.targetCardRef.instanceId);
      const tc = tci ? findCard(tci.cardId) : null;
      logAction(`💥 "${opts.sourceLabel || "?"}" — ${amt} ${DAMAGE_TYPE_LABELS[type] || type}-schade op de stack → "${tc ? (tc.name || "(naamloos)") : "?"}" van ${target ? target.name : "?"}`, "damage-stack");
      if (!opts.silent){ saveArena(); renderArenaBoard(); }
      return;
    }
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
  // mode (big bang, Hiaat 7): de modus die bij het casten gekozen werd; effecten met een andere `mode` vallen weg.
  function fireOnResolveEffects(card, casterIdx, targetRef, sourceRef, mode){
    card = modeView(card, mode, sourceRef);
    registerLingeringEffects(card, casterIdx, targetRef);
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnResolve", "resolveEffects", card, casterIdx, { targetRef: targetRef, sourceRef: sourceRef || null });
      fireDamageTriggerEffects("OnResolve", "resolveEffects", card, casterIdx, targetRef, { sourceRef: sourceRef || null });
      fireInflictTriggerEffects("OnResolve", "resolveEffects", card, casterIdx, { targetRef: targetRef, sourceRef: sourceRef || null });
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

  // ctx (optioneel, Stap 6a): { sourceRef, triggeringIdx } voor berekende waarden en voorwaarden.
  function fireDamageTriggerEffects(triggerName, settingKey, card, casterIdx, targetRef, ctx){
    if (!A() || !card || casterIdx === undefined || casterIdx === null) return;
    ensureArenaSettings();
    if (!A().settings[settingKey]) return;
    const label = card.name || "(naamloos)";
    const effects = getEffectiveEffects(card).filter(e => e.kind === "trigger" && e.trigger === triggerName && e.action === "Damage");
    ctx = ctx || {};
    effects.forEach(eff => {
      const vctx = { casterIdx: casterIdx, card: card, label: label, trigger: triggerName, targetRef: targetRef, sourceRef: ctx.sourceRef, triggeringIdx: ctx.triggeringIdx, event: ctx.event };
      if (!effectActive(eff, vctx).active) return;
      const ev = effectValue(eff, vctx);
      if (!ev.ok) return;
      const amount = Math.max(0, ev.value);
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
        if (eff.damageType && eff.damageType !== UNTYPED_DAMAGE && eff.damageType !== type) return skip(`schadetype ${eff.damageType} past niet bij de zone van "${tName}" (${type})`);
        damagePermanent(targetRef, type, amount, label, casterIdx);
        return;
      }

      // Hiaat 8a: schadetype "event" = hetzelfde type als de schade van de gebeurtenis (Wall of Flames).
      const dmgType = eff.damageType === "event" ? (ctx.event && ctx.event.damageType) : eff.damageType;
      // Hiaat 8b: eventCard = de kaart van de gebeurtenis (aanhoudend OnExhausted), zelfde regels als "chosen" op een kaart.
      if (eff.target === "eventCard"){
        const cr = ctx.event && ctx.event.cardRef;
        const tci = cr ? findInstance(cr.playerIdx, cr.zone, cr.instanceId) : null;
        const tcard = tci ? findCard(tci.cardId) : null;
        if (!tci || !tcard || !isInPlayZone(cr.zone) || !permanentTakesZoneDamage(tcard)) return skip("de kaart van de gebeurtenis ligt niet (meer) in play");
        const ztype = PERMANENT_DAMAGE_STATKEY[cr.zone];
        if (dmgType && dmgType !== "event" && dmgType !== ztype) return skip(`schadetype ${dmgType} past niet bij de zone van "${tcard.name || "(naamloos)"}" (${ztype})`);
        damagePermanent(cr, ztype, amount, label, casterIdx);
        return;
      }
      // Hiaat 8a: eventSource = de bron van de schade. Een Minion die nog op dezelfde plek in play ligt krijgt de schade
      // zelf (enkel als het type bij haar zone past); anders de Wizard die de schade veroorzaakte.
      if (eff.target === "eventSource"){
        const e = ctx.event || {};
        const sr = e.sourceRef;
        const sci = sr ? findInstance(sr.playerIdx, sr.zone, sr.instanceId) : null;
        const scard = sci ? findCard(sci.cardId) : null;
        if (sci && scard && isInPlayZone(sr.zone) && permanentTakesZoneDamage(scard)){
          const ztype = PERMANENT_DAMAGE_STATKEY[sr.zone];
          if (!DAMAGE_TYPE_LIST.includes(dmgType)) return skip("geen schadetype");
          if (dmgType !== ztype) return skip(`schadetype ${dmgType} past niet bij de zone van "${scard.name || "(naamloos)"}" (${ztype})`);
          damagePermanent(sr, ztype, amount, label, casterIdx);
          return;
        }
        if (e.sourcePlayerIdx !== 0 && e.sourcePlayerIdx !== 1) return skip("de bron van de schade is onbekend");
        if (!DAMAGE_TYPE_LIST.includes(dmgType)) return skip("geen schadetype");
        pushDamageToStack(Object.assign({}, base, { targetIdx: e.sourcePlayerIdx, damageType: dmgType, amount: amount, silent: true }));
        return;
      }
      let targetIdx = null;
      if (eff.target === "opponent" || eff.target === "opponentActiveWizard" || eff.target === "opponentZone") targetIdx = otherPlayerIdx(casterIdx);
      else if (eff.target === "controller" || eff.target === "ownActiveWizard") targetIdx = casterIdx;
      else if (eff.target === "triggeringPlayer" && (ctx.triggeringIdx === 0 || ctx.triggeringIdx === 1)) targetIdx = ctx.triggeringIdx;
      if (targetIdx === null) return skip(`target "${eff.target}" wordt nog niet ondersteund`);
      if (!DAMAGE_TYPE_LIST.includes(dmgType) && dmgType !== UNTYPED_DAMAGE) return skip("geen schadetype ingesteld op het effect");
      pushDamageToStack(Object.assign({}, base, { targetIdx: targetIdx, damageType: dmgType, amount: amount, silent: true }));
    });
  }

  // ---------- Berekende waarde (Expressietaal-specificatie Stap 5, 2026-12-04) ----------
  // Het getal van een effect: `valueExpr` als de actie die begrijpt (EXPR_SUPPORT.valueExprActions), anders het vaste
  // `value`. Een expressie wordt berekend op het moment dat het effect AFVUURT (vraag 4) en daarna bevroren in de
  // stack-entry/het resultaat. Faalt ze (besluit 5, faalt gesloten), dan is er GEEN waarde: { ok:false } met een logregel
  // "expr-skip" en doet het effect niets. Geeft { ok, value } terug; value is een geheel getal (afgekapt naar nul).
  // vctx: { casterIdx, card, label, trigger, sourceRef, targetRef, triggeringIdx }.
  function exprCtx(vctx){
    return {
      players: A().players, controllerIdx: vctx.casterIdx, findCardFn: findCard,
      sourceCard: vctx.card || null, sourceRef: vctx.sourceRef || null, targetRef: vctx.targetRef || null,
      triggeringIdx: vctx.triggeringIdx,
      // Expressietaal Stap 7b: de gebeurtenis (OnCardPlayed: { card, playerIdx }) voor match "event.card".
      event: vctx.event || null
    };
  }
  function effectValue(eff, vctx){
    vctx = vctx || {};
    const fixed = parseInt(eff.value, 10) || 0;
    if (eff.valueExpr === undefined || !EXPR_SUPPORT.valueExprActions.includes(eff.action)) return { ok: true, value: fixed, expr: false };
    const label = vctx.label || (vctx.card && vctx.card.name) || "(naamloos)";
    const where = (vctx.trigger ? vctx.trigger + "-" : "") + eff.action;
    const res = evalValueChecked(eff.valueExpr, exprCtx(vctx));
    if (!res.ok){
      logAction(`⚠️ "${label}": ${where} niet toegepast — berekende waarde mislukt: ${res.reason}`, "expr-skip");
      return { ok: false, value: 0, expr: true };
    }
    const value = Math.trunc(Number(res.value)) || 0;
    logAction(`🧮 "${label}": ${where} = ${value} (${describeExpr(eff.valueExpr, "value")})`, "expr");
    return { ok: true, value: value, expr: true };
  }

  // ---------- Voorwaarde van een effect (Expressietaal Stap 6, 2026-12-04) ----------
  // Is dit trigger-effect nu actief? Zonder whenExpr (of zolang EXPR_SUPPORT.whenExpr uit staat) altijd. Anders wordt de
  // conditie PER EFFECT geëvalueerd op het moment dat dat effect afvuurt (dus na de effecten van dezelfde kaart die
  // eerder aan de beurt waren), en VOOR effectValue. Onwaar: logregel "expr-cond"; kapot: logregel "expr-skip" met de
  // reden (faalt gesloten, besluit 5). Geeft { ok, active }; bij !active doet het effect niets.
  // vctx: zie effectValue.
  function effectActive(eff, vctx){
    vctx = vctx || {};
    if (eff.whenExpr === undefined || !EXPR_SUPPORT.whenExpr) return targetFilterActive(eff, vctx);
    const label = vctx.label || (vctx.card && vctx.card.name) || "(naamloos)";
    const where = (vctx.trigger ? vctx.trigger + "-" : "") + eff.action;
    const res = evalConditionChecked(eff.whenExpr, exprCtx(vctx));
    if (!res.ok){
      logAction(`⚠️ "${label}": ${where} niet toegepast — voorwaarde mislukt: ${res.reason}`, "expr-skip");
      return { ok: false, active: false };
    }
    if (!res.value){
      logAction(`⏭ "${label}": ${where} niet toegepast — voorwaarde niet voldaan (${describeExpr(eff.whenExpr, "cond")})`, "expr-cond");
      return { ok: true, active: false };
    }
    return targetFilterActive(eff, vctx);
  }

  // Doelwit-filter bij het AFVUREN (Expressietaal Stap 7a, besluit V1): voldoet het gekozen doelwit niet (meer),
  // dan wordt DIT effect overgeslagen met een logregel "expr-filter". Enkel voor target "chosen" met een targetFilter.
  function targetFilterActive(eff, vctx){
    if (eff.target !== "chosen" || eff.targetFilter === undefined || !EXPR_SUPPORT.targetFilter) return { ok: true, active: true };
    const r = targetFilterCheck(eff.targetFilter, vctx.targetRef || null, exprCtx(vctx));
    if (r.ok) return { ok: true, active: true };
    const label = vctx.label || (vctx.card && vctx.card.name) || "(naamloos)";
    const where = (vctx.trigger ? vctx.trigger + "-" : "") + eff.action;
    logAction(`⏭ "${label}": ${where} niet toegepast — ${r.reason}`, "expr-filter");
    return { ok: true, active: false };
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
    // een logregel (type "shield-skip"). Bij schade vangt het schild punten op (takeStackDamage, setting shieldEffects).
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
      // Hiaat 3: het schild zakt naar 0 -> de speler wordt Vulnerable/Confused/Forlorn (OnStatusGained).
      if (res.before > 0 && res.after === 0) firePlayerEvent("OnStatusGained", idx, { damageType: type, status: PLAYER_STATUS_BY_TYPE[type], amount: 1, source: null });
    },
    // BecomeStatus (Hiaat 3, auteur 2026-12-05): "become Vulnerable/Confused/Forlorn" = het schild van dat type gaat
    // naar 0. Stond het al op 0, dan verandert er niets en vuurt er niets (de speler WAS het al).
    BecomeStatus(idx, amount, label, eff){
      const p = A().players[idx];
      const type = eff && eff.damageType;
      if (!DAMAGE_TYPE_LIST.includes(type)){
        logAction(`⚠️ "${label}": BecomeStatus niet toegepast — geen status ingesteld op het effect`, "shield-skip");
        return;
      }
      const status = PLAYER_STATUS_BY_TYPE[type];
      const key = SHIELD_KEY_BY_TYPE[type];
      const before = Math.max(0, parseInt(p.counters && p.counters[key], 10) || 0);
      if (before === 0){
        logAction(`😵 ${p.name} is al ${status} — door "${label}" verandert er niets`, "shield-skip");
        return;
      }
      applyShieldChange(p, type, -before);
      logAction(`😵 ${p.name} wordt ${status} door "${label}" (${DAMAGE_TYPE_LABELS[type]}-schild ${before} -> 0)`, "shield");
      firePlayerEvent("OnStatusGained", idx, { damageType: type, status: status, amount: 1, source: null });
    },
    // ModifyStat (Statics-spec besluit 5, 2026-12-02): blijvende, GETEKENDE wijziging van de BASIS-stat
    // (counters.bodyStat/mindStat/soulStat), nooit onder 0 (applyStatChange). De stat staat in eff.damageType.
    // Statics tellen er in de weergave en bij hand-limiet/rust bovenop (effectiveStat); die blijven ongemoeid.
    ModifyStat(idx, amount, label, eff, ownerIdx, extra){
      // Hiaat 8d: op een gekozen KAART of met een duur (Shrinking Ray) via applyStatEffect.
      const tr = extra && extra.targetRef;
      if ((eff && eff.duration) || (eff && eff.target === "chosen" && tr && tr.kind !== "zone" && tr.instanceId)){
        const type = eff && eff.damageType;
        if (!DAMAGE_TYPE_LIST.includes(type)){
          logAction(`⚠️ "${label}": ModifyStat niet toegepast — geen stat ingesteld op het effect`, "stat-skip");
          return;
        }
        applyStatEffect(idx, label, eff, ownerIdx, extra, (key) => key === type ? amount : 0);
        return;
      }
      const p = A().players[idx];
      const type = eff && eff.damageType;
      if (!DAMAGE_TYPE_LIST.includes(type)){
        logAction(`⚠️ "${label}": ModifyStat niet toegepast — geen stat ingesteld op het effect`, "stat-skip");
        return;
      }
      const tName = DAMAGE_TYPE_LABELS[type];
      const res = applyStatChange(p, type, amount);
      if (!res.changed){
        logAction(`💪 ${p.name}: ${tName}-stat blijft ${res.after} — door "${label}"` + (amount < 0 ? " (al op 0)" : " (geen wijziging)"), "stat-skip");
        return;
      }
      const moved = Math.abs(res.after - res.before);
      logAction(`💪 ${p.name} ${amount > 0 ? "krijgt +" + moved : "verliest " + moved} ${tName}-stat door "${label}" (basis nu ${res.after})` +
        (moved < Math.abs(amount) ? ` — ${Math.abs(amount) - moved} minder dan gevraagd` : ""), "stat");
    },
    GainSpite(idx, amount, label){
      const p = A().players[idx];
      const now = applyGain(p, "spite", amount);
      logAction(`🔥 ${p.name} krijgt +${amount} Spite door "${label}" (nu ${now})`, "direct");
      firePlayerEvent("OnSpiteGained", idx, { amount: amount });
    },
    // PreventDamage (Hiaat 8b): de VOLGENDE schade aan deze Wizard wordt met amount verminderd (een keer, dan weg).
    // Bewaard als aanhoudend item { kind:"prevent" } in arena.lingering; takeStackDamage verbruikt het.
    // extra: { targetRef (target "chosen": een KAART = bescherming voor die kaart, auteur Q2), sourceZone (Stoneskin) }.
    PreventDamage(idx, amount, label, eff, ownerIdx, extra){
      extra = extra || {};
      const p = A().players[idx];
      const from = (eff && eff.preventFrom === "opponents") ? "opponents" : "any";
      let type = (eff && eff.preventType) || "any";
      if (type === "sourceZone"){
        type = extra.sourceZone ? (PERMANENT_DAMAGE_STATKEY[extra.sourceZone] || "") : "";
        if (!type){ logAction(`⚠️ "${label}": PreventDamage niet toegepast — de kaart ligt niet in een Body/Mind/Soul-zone`, "shield-skip"); return; }
      }
      const all = !!(eff && eff.preventAll);
      const tr = extra.targetRef;
      const onCard = !!(eff && eff.target === "chosen" && tr && tr.kind !== "zone" && tr.instanceId && isInPlayZone(tr.zone));
      const tci = onCard ? findInstance(tr.playerIdx, tr.zone, tr.instanceId) : null;
      const tcard = tci ? findCard(tci.cardId) : null;
      const item = { id: uid(), kind: "prevent", cardId: null, ownerIdx: (ownerIdx === 0 || ownerIdx === 1) ? ownerIdx : idx, targetIdx: idx,
        label: label, until: "nextTime", amount: all ? "all" : amount, from: from, damageType: type, effects: [] };
      if (onCard && tcard){ item.targetInstanceId = tr.instanceId; item.targetName = tcard.name || "(naamloos)"; }
      lingeringList().push(item);
      const whom = item.targetInstanceId ? `"${item.targetName}"` : p.name;
      logAction(`🛡️ "${label}": de volgende ${type !== "any" ? DAMAGE_TYPE_LABELS[type] + "-" : ""}schade aan ${whom}${from === "opponents" ? " door een tegenstander" : ""} wordt ${all ? "genegeerd" : "met " + amount + " verminderd"}`, "lingering");
    },
    // ReduceCost (Hiaat 8c): de volgende passende kaart van deze speler kost amount minder (een keer, dan weg).
    ReduceCost(idx, amount, label, eff){
      const p = A().players[idx];
      const kind = (eff && eff.reduceCost === "action") ? "action" : "spite";
      const filter = (eff && eff.reduceFilter) || { type: "", subtype: "" };
      // Auteur 2026-12-05: vervalt op het einde van de beurt van die speler (arena endPlayerTurn -> expireLingering).
      lingeringList().push({ id: uid(), kind: "costReduction", cardId: null, ownerIdx: idx, label: label, until: "endOfYourTurn",
        reduceCost: kind, amount: amount, filter: { type: filter.type || "", subtype: filter.subtype || "" }, effects: [] });
      logAction(`💸 "${label}": de volgende ${costFilterText(filter)} van ${p.name} kost ${amount} ${kind === "action" ? "Action(s)" : "Spite"} minder`, "lingering");
    },
    // ReduceAllDamage (Hiaat 8d, Tremor): ALLE schade (aan Wizards en kaarten) is N lager zolang de duur loopt
    // (standaard tot je volgende beurt).
    ReduceAllDamage(idx, amount, label, eff, ownerIdx){
      const owner = (ownerIdx === 0 || ownerIdx === 1) ? ownerIdx : idx;
      const until = (eff && (eff.duration === "untilYourNextAction" || eff.duration === "untilYourNextTurn")) ? eff.duration : "untilYourNextTurn";
      lingeringList().push({ id: uid(), kind: "damageMod", cardId: null, ownerIdx: owner, label: label, until: until, amount: amount, effects: [] });
      logAction(`🌫️ "${label}": alle schade is ${amount} lager, ${DURATION_LABELS[until]}`, "lingering");
    },
    // SetStats (Hiaat 8d, Polymorph): de Wizard (of de gekozen kaart) krijgt deze stats; met een duur tijdelijk.
    SetStats(idx, amount, label, eff, ownerIdx, extra){
      const want = (eff && eff.setStats) || { body: 0, mind: 0, soul: 0 };
      applyStatEffect(idx, label, eff, ownerIdx, extra, (key, current) => (parseInt(want[key], 10) || 0) - current, { suppress: !(eff && eff.loseEffects === false) });
    },
    // ---- Hiaat 7 (big bang) ----
    // Discard: value kaarten uit de hand van deze speler. discardMode "choose" (de speler kiest via een Consult op de
    // hand), "random" of "all". discardFilter { type, subtype } beperkt welke kaarten.
    Discard(idx, amount, label, eff){
      const p = A().players[idx];
      const mode = (eff && DISCARD_MODE_LIST.includes(eff.discardMode)) ? eff.discardMode : "choose";
      const f = (eff && eff.discardFilter) || {};
      const fits = (ci) => matchesConsultFilter(findCard(ci.cardId), { type: f.type || "", subtype: String(f.subtype || "").trim() });
      const pool = (p.hand || []).filter(fits);
      if (!pool.length){ logAction(`⚠️ "${label}": Discard — ${p.name} heeft geen passende kaart in de hand`, "direct-skip"); return; }
      if (mode === "choose"){
        startConsult({ casterIdx: idx, ownerIdx: idx, zone: "hand", all: true, pickMin: Math.min(amount, pool.length), pickMax: Math.min(amount, pool.length),
          action: "discard", rest: "stay", filter: { type: f.type || "", subtype: f.subtype || "" }, sourceCardId: null, sourceLabel: label }, { silent: true });
        return;
      }
      let picks = mode === "all" ? pool.slice() : [];
      if (mode === "random"){ const bag = pool.slice(); shuffleArray(bag); picks = bag.slice(0, amount); }
      const cis = picks.map(ci => removeInstance(idx, "hand", ci.instanceId)).filter(Boolean);
      logAction(`🗑️ "${label}": ${p.name} discardt ${cis.length} kaart(en)${mode === "random" ? " (willekeurig)" : ""}`, "direct");
      discardCardsWithTriggers(idx, cis, { silent: true });
    },
    // Seek: value nieuwe exemplaren van seekCardId (uit de collectie) naar seekTo (standaard willekeurig in het deck).
    Seek(idx, amount, label, eff){
      const p = A().players[idx];
      const card = eff && eff.seekCardId ? findCard(eff.seekCardId) : null;
      if (!card){ logAction(`⚠️ "${label}": Seek niet toegepast — geen (bestaande) kaart gekozen`, "direct-skip"); return; }
      const to = (eff && SEEK_TO_LIST.includes(eff.seekTo)) ? eff.seekTo : "deckRandom";
      const made = [];
      for (let i = 0; i < amount; i++){
        const ci = { instanceId: uid(), cardId: card.id, tapped: false, counters: freshCounters() };
        made.push(ci);
        if (to === "deckTop") p.deck.unshift(ci);
        else if (to === "deckBottom" || to === "deckShuffle") p.deck.push(ci);
        else if (to === "hand") p.hand.push(ci);
        else if (to === "discard") p.discard.push(ci);
        else p.deck.splice(Math.floor(Math.random() * (p.deck.length + 1)), 0, ci);
      }
      if (to === "deckShuffle") shuffleArray(p.deck);
      logAction(`🔎 "${label}": ${p.name} seekt ${amount}× "${card.name || "(naamloos)"}" (${SEEK_TO_LABELS[to]})`, "direct");
      if (to === "hand") emitEnterHandEvents(idx, made);
    },
    // CreateToken: value tokens (instanties met token:true) van tokenCardId (leeg = de bronkaart zelf) in play. Een token
    // dat het spel verlaat verdwijnt (voorstel). Slumber/Temporal en OnEnterPlay zoals bij een gewone kaart.
    CreateToken(idx, amount, label, eff, ownerIdx, extra){
      extra = extra || {};
      const card = findCard((eff && eff.tokenCardId) || extra.sourceCardId);
      if (!card){ logAction(`⚠️ "${label}": CreateToken niet toegepast — geen token-kaart gekozen`, "direct-skip"); return; }
      let zone = (eff && eff.tokenZone) || "sameZone";
      if (zone === "sameZone") zone = isInPlayZone(extra.sourceZone) ? extra.sourceZone : "inPlayBody";
      // Zoneregel (2026-12-15): past de token niet in die zone, dan in de eerste zone waarvoor ze wel een stat heeft.
      if (!cardFitsZone(card, zone)){
        const fits = zonesForCard(card);
        if (!fits.length){ logAction(`⚠️ "${label}": CreateToken niet toegepast — ${checkZoneForCard(card, zone).reason}`, "direct-skip"); return; }
        zone = fits[0];
      }
      for (let i = 0; i < amount; i++) putTokenIntoPlay(idx, zone, card, label);
    },
    ShuffleDeck(idx, amount, label){
      const p = A().players[idx];
      shuffleArray(p.deck);
      logAction(`🔀 "${label}": ${p.name} schudt het deck`, "shuffle");
    },
    // LoseSpite (Hiaat 8a): Spite verlagen, nooit onder 0.
    LoseSpite(idx, amount, label){
      const p = A().players[idx];
      const before = Math.max(0, parseInt(p.counters.spite, 10) || 0);
      const after = Math.max(0, before - amount);
      p.counters.spite = after;
      logAction(`🔥 ${p.name} verliest ${before - after} Spite door "${label}" (nu ${after})` + (before - after < amount ? ` — ${amount - (before - after)} minder dan gevraagd` : ""), before === after ? "direct-skip" : "direct");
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
    Exhaust(ref, label, eff, vctx){
      setTapped(ref.playerIdx, ref.zone, ref.instanceId, true, { source: label, silent: true, reactive: true });
      // Hiaat 8d (Public Debate): "it remains exhausted as long as ..." -> de kaart houdt een hold met de voorwaarde.
      if (eff && eff.holdWhile !== undefined){
        const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
        if (ci){
          ci.hold = { label: label, controllerIdx: vctx ? vctx.casterIdx : ref.playerIdx, cond: JSON.parse(JSON.stringify(eff.holdWhile)) };
          logAction(`🔒 "${label}": blijft exhausted zolang ${describeExpr(eff.holdWhile, "cond")}`, "lingering");
        }
      }
    },
    Ready(ref, label){
      const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
      if (ci && !holdCanReady(ci)) return;
      setTapped(ref.playerIdx, ref.zone, ref.instanceId, false, { source: label, silent: true, reactive: true });
    },
    AddCounter(ref, label, eff, vctx){
      // onlyIfHasCounter (fase 1.2, Perigee): enkel kaarten die al zo'n teller hebben.
      if (eff && eff.onlyIfHasCounter){
        const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
        const color = eff.counterColor || "white";
        if (!ci || !ci.counters || !(parseInt(ci.counters[color], 10) > 0)) return;
      }
      applyCounterEffect(ref, label, eff, +1, vctx);
    },
    RemoveCounter(ref, label, eff, vctx){ applyCounterEffect(ref, label, eff, -1, vctx); },
    ReturnToHand(ref, label){ moveCardByEffect(ref, label, "ReturnToHand"); },
    Banish(ref, label){ moveCardByEffect(ref, label, "Banish"); },
    // Hiaat 7 (big bang)
    Destroy(ref, label){ moveCardByEffect(ref, label, "Destroy"); },
    // unlessPaySpite (fase 1.2, Wild Horse: "pay 1 Spite or sacrifice"): de eigenaar betaalt de Spite als hij kan
    // (aanname: dan kiest hij altijd voor betalen), anders wordt de kaart geofferd.
    Sacrifice(ref, label, eff){
      const n = Math.max(0, parseInt(eff && eff.unlessPaySpite, 10) || 0);
      const p = A().players[ref.playerIdx];
      if (n > 0 && p && p.counters && (parseInt(p.counters.spite, 10) || 0) >= n){
        p.counters.spite = (parseInt(p.counters.spite, 10) || 0) - n;
        logAction(`🔥 "${label}": ${p.name} betaalt ${n} Spite om de kaart te houden`, "card-effect");
        return;
      }
      moveCardByEffect(ref, label, "Sacrifice");
    },
    PutOnDeck(ref, label){ moveCardByEffect(ref, label, "PutOnDeck"); },
    GainControl(ref, label, eff, vctx){ gainControlOf(ref, label, eff, vctx); },
    MoveToZone(ref, label, eff){ moveToOtherZone(ref, label, eff); }
  };
  // GainControl (Hiaat 7): de kaart komt bij de caster in dezelfde zone; tellers en toestand blijven. ci.ownerIdx onthoudt
  // de oorspronkelijke eigenaar. swapSelf (Changeling): de bronkaart gaat naar de andere speler.
  function gainControlOf(ref, label, eff, vctx){
    const skip = (why) => logAction(`⚠️ "${label}": GainControl niet toegepast — ${why}`, "card-skip");
    const to = vctx ? vctx.casterIdx : null;
    if (to !== 0 && to !== 1) return skip("onbekende caster");
    if (ref.playerIdx === to) return skip("je hebt die kaart al onder controle");
    const ci = removeInstance(ref.playerIdx, ref.zone, ref.instanceId);
    if (!ci) return skip("het doelwit ligt niet meer in spel");
    if (ci.ownerIdx === undefined) ci.ownerIdx = ref.playerIdx;
    A().players[to][ref.zone].push(ci);
    const c = findCard(ci.cardId);
    logAction(`🤝 "${label}": ${A().players[to].name} krijgt controle over "${c ? (c.name || "(naamloos)") : "?"}"`, "move");
    if (eff && eff.swapSelf && vctx && vctx.sourceRef){
      const sr = vctx.sourceRef;
      const sci = removeInstance(sr.playerIdx, sr.zone, sr.instanceId);
      if (sci){
        if (sci.ownerIdx === undefined) sci.ownerIdx = sr.playerIdx;
        A().players[ref.playerIdx][sr.zone].push(sci);
        const sc = findCard(sci.cardId);
        logAction(`🤝 "${label}": ${A().players[ref.playerIdx].name} krijgt controle over "${sc ? (sc.name || "(naamloos)") : "?"}"`, "move");
      }
    }
  }
  // MoveToZone (Hiaat 7, Tidal Force/Tornado): naar een andere in-play zone bij dezelfde speler (moveZone of willekeurig).
  function moveToOtherZone(ref, label, eff){
    const skip = (why) => logAction(`⚠️ "${label}": MoveToZone niet toegepast — ${why}`, "card-skip");
    let dest = eff && eff.moveZone;
    if (!dest || dest === "random"){
      const opts = IN_PLAY_ZONES.filter(z => z !== ref.zone);
      dest = opts[Math.floor(Math.random() * opts.length)];
    }
    if (!isInPlayZone(dest)) return skip("geen geldige zone");
    if (dest === ref.zone) return skip("de kaart ligt al in die zone");
    performCardMove(ref.playerIdx, ref.zone, ref.instanceId, ref.playerIdx, dest, { source: label, silent: true });
  }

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
    // Big bang: een kaart onder controle van een ander gaat naar de zone van haar EIGENAAR (ci.ownerIdx).
    const ownerIdx = (ci.ownerIdx === 0 || ci.ownerIdx === 1) ? ci.ownerIdx : ref.playerIdx;
    if (card.type === "Destiny" && action !== "Banish") logAction(`🌟 "${label}": Destiny "${card.name || "(naamloos)"}" wordt altijd gebanisht (i.p.v. ${action})`, "move");
    performCardMove(ref.playerIdx, ref.zone, ref.instanceId, ownerIdx, check.destZone, { source: label, silent: true });
    if (ci.token && !isInPlayZone(check.destZone)) removeToken(ownerIdx, check.destZone, ci.instanceId, card);
    fireLeavePlayEffects(card, ref.playerIdx);
    if (action === "Destroy") emitReactiveEvent("OnDies", ownerIdx, card, null);
    if (action === "Sacrifice") emitReactiveEvent("OnSacrificed", ownerIdx, card, null);
    // Fase D: OnBanish voor de gebanishte kaart zelf (eigenaar = ref.playerIdx; de kaart ligt niet meer in play, dus geen sourceRef).
    // Fase 1.3: ook een Destiny die (via een andere actie) gebanisht werd.
    if (action === "Banish" || check.destZone === "banished") emitReactiveEvent("OnBanish", ref.playerIdx, card, null);
    // OnEnterHand (Consult-spec C5b): de kaart komt via een effect in de hand van haar eigenaar.
    if (action === "ReturnToHand" && check.destZone === "hand") emitEnterHandEvents(ref.playerIdx, [ci]);
  }

  // AddCounter/RemoveCounter (Stap 9b-2): `eff.value` tellers van kleur `eff.counterColor` op de kaart.
  //  - Geen kleur of waarde 0: overslaan met logregel (type "card-skip").
  //  - wit (Time Counter): adjustCounterState (nooit onder 0; niets te verwijderen = logregel).
  //  - zwart (damage): Add loopt per teller via addCounterToInstance met auto:true, dus mét de
  //    Vulnerable/Confused/Forlorn-regel en dood (OnLeavePlay vuurt dan voor de eigenaar); sterft de kaart
  //    halverwege, dan stopt de lus. Remove (genezen) via adjustCounterState.
  // Geen saveArena/render hier (de aanroepers slaan op); addCounterToInstance doet dat zelf per teller.
  // vctx (optioneel, Stap 5): context voor een berekende waarde, zie effectValue.
  function applyCounterEffect(ref, label, eff, sign, vctx){
    const verb = sign > 0 ? "AddCounter" : "RemoveCounter";
    const skip = (why) => logAction(`⚠️ "${label}": ${verb} niet toegepast — ${why}`, "card-skip");
    const color = eff && eff.counterColor;
    if (color !== "white" && color !== "black") return skip("geen tellerkleur ingesteld op het effect");
    const ev = effectValue(eff, Object.assign({ label: label, sourceRef: ref, targetRef: ref }, vctx || {}));
    if (!ev.ok) return;
    const amount = Math.max(0, ev.value);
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
      if (sign < 0 && color === "white" && moved > 0 && tCard) emitReactiveEvent("OnTimeCounterRemoved", ref.playerIdx, tCard, { playerIdx: ref.playerIdx, zone: ref.zone, instanceId: ref.instanceId });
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
        const res = resolveCardTargetRef(eff, { trigger: triggerName, mass: !!ctx.mass, sourceRef: ctx.sourceRef, targetRef: ctx.targetRef });
        if (!res.ref) return skip(res.reason || "geen doelwit");
        if (!A().players[res.ref.playerIdx] || !findInstance(res.ref.playerIdx, res.ref.zone, res.ref.instanceId)) return skip("het doelwit ligt niet meer in spel (of niet meer op dezelfde plek)");
        const vctx = { casterIdx: ownerIdx, card: card, label: label, trigger: triggerName, sourceRef: ctx.sourceRef, targetRef: res.ref, triggeringIdx: ctx.triggeringIdx, event: ctx.event };
        if (!effectActive(eff, vctx).active) return;
        CARD_ACTION_HANDLERS[eff.action](res.ref, label, eff, vctx);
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
        const signed = eff.action === "ModifyShield" || eff.action === "ModifyStat";
        // BecomeStatus (Hiaat 3) heeft geen waarde: altijd een keer. PreventDamage met preventAll ook niet.
        const unvalued = eff.action === "BecomeStatus" || eff.action === "SetStats" || (eff.action === "PreventDamage" && eff.preventAll)
          || eff.action === "ShuffleDeck" || (eff.action === "Discard" && eff.discardMode === "all");
        const vctx = { casterIdx: ownerIdx, card: card, label: label, trigger: triggerName, sourceRef: ctx.sourceRef, targetRef: ctx.targetRef, triggeringIdx: ctx.triggeringIdx, event: ctx.event };
        if (!effectActive(eff, vctx).active) return;
        const ev = effectValue(eff, vctx);
        if (!ev.ok) return;
        const rawAmount = unvalued ? 1 : ev.value;
        const amount = signed ? rawAmount : Math.max(0, rawAmount);
        if (signed ? amount === 0 : amount <= 0) return;
        const skip = (why) => logAction(`⚠️ "${label}": ${triggerName}-${eff.action} niet toegepast — ${why}`, "direct-skip");
        if (eff.target === "chosen" && !CHOSEN_TRIGGERS.includes(triggerName) && !ctx.mass) return skip("target \"chosen\" werkt enkel bij OnResolve");
        const res = resolveInflictTargetIdx(eff, { casterIdx: ownerIdx, triggeringIdx: ctx.triggeringIdx, targetRef: ctx.targetRef });
        if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
        DIRECT_ACTION_HANDLERS[eff.action](res.idx, amount, label, eff, ownerIdx, { targetRef: ctx.targetRef, sourceZone: ctx.sourceRef ? ctx.sourceRef.zone : null, sourceCardId: card.id });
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

  // OnCardPlayed (Expressietaal Stap 7b, 2026-12-05): een ANDERE kaart reageert op het spelen van een kaart.
  // Vuurt op het moment van casten (zelfde moment als OnPlayed), voor elke kaart in play en elke Burden in een hand
  // (besluit V6), nooit voor de gespeelde kaart zelf (V7). playedBy op het effect: "self" (de eigenaar van de
  // reagerende kaart speelde), "opponent" (een tegenstander speelde) of "any" (standaard). De gespeelde kaart is
  // ctx.event.card (filter via whenExpr match "event.card"); triggeringIdx = de speler die speelde.
  // Setting: reactiveEffects. Effecten zelf casten geen kaarten, dus dit kan geen keten vormen.
  function cardPlayedByMatches(playedBy, ownerIdx, casterIdx){
    if (playedBy === "self") return ownerIdx === casterIdx;
    if (playedBy === "opponent") return ownerIdx !== casterIdx;
    return true;
  }
  function fireCardPlayedEffects(playedCard, casterIdx, playedInstanceId){
    if (!A() || !playedCard) return;
    ensureArenaSettings();
    if (!A().settings.reactiveEffects) return;
    reactiveBlock(() => {
      A().players.forEach((p, ownerIdx) => {
        const spots = [];
        IN_PLAY_ZONES.forEach(z => (p[z] || []).forEach(ci => spots.push({ ci: ci, zone: z })));
        (p.hand || []).forEach(ci => spots.push({ ci: ci, zone: "hand" }));
        spots.forEach(({ ci, zone }) => {
          if (!ci || instanceSuppressed(ci) || ci.instanceId === playedInstanceId) return;
          const card = findCard(ci.cardId);
          if (!card || (zone === "hand" && card.type !== "Burden")) return;
          const effs = (Array.isArray(card.effects) ? card.effects : [])
            .filter(e => e && e.trigger === "OnCardPlayed" && cardPlayedByMatches(e.eventBy || e.playedBy, ownerIdx, casterIdx));
          if (!effs.length) return;
          const view = Object.assign({}, card, { effects: effs });
          const ctx = {
            sourceRef: isInPlayZone(zone) ? { playerIdx: ownerIdx, zone: zone, instanceId: ci.instanceId } : null,
            triggeringIdx: casterIdx,
            event: { card: playedCard, playerIdx: casterIdx }
          };
          fireDirectTriggerEffects("OnCardPlayed", "reactiveEffects", view, ownerIdx, ctx);
          fireDamageTriggerEffects("OnCardPlayed", "reactiveEffects", view, ownerIdx, null, ctx);
          fireInflictTriggerEffects("OnCardPlayed", "reactiveEffects", view, ownerIdx, ctx);
        });
      });
    });
  }

  // ---------- Speler-gebeurtenissen (Hiaat 3, 2026-12-05) ----------
  // Zie "Hiaat3-specificatie (speler-gebeurtenissen).txt". Vier triggers waarop ANDERE kaarten reageren (kaarten in play
  // en Burdens in een hand, zoals OnCardPlayed): OnPlayerDamaged (een Wizard neemt schade van de stack), OnActionTaken
  // (een Wizard spendeert een actie; een keer per actie), OnCardDrawn (een Wizard trekt een kaart; een keer per kaart) en
  // OnStatusGained (een schild zakt van >0 naar 0: Vulnerable/Confused/Forlorn). Velden op het effect: eventBy (wie:
  // "any"/"self"/"opponent" t.o.v. de eigenaar van de reagerende kaart; oude naam playedBy) en eventType (enkel bij
  // OnPlayerDamaged/OnStatusGained: "any"/"body"/"mind"/"soul"). Ze lopen via de reactieve wachtrij en volgen de
  // diepte-regel (D1): een gebeurtenis die door een reactief effect veroorzaakt wordt, vuurt niet (dus geen trek-lus).
  // triggeringIdx = de speler van de gebeurtenis (target "triggeringPlayer"); ctx.event = { playerIdx, amount, card,
  // source, damageType, status }. Setting: reactiveEffects.
  const PLAYER_EVENT_TRIGGERS = ["OnPlayerDamaged", "OnWouldBeDamaged", "OnActionTaken", "OnCardDrawn", "OnStatusGained", "OnShuffle", "OnSpiteGained"];
  const LINGERING_ONLY_TRIGGERS = ["OnExhausted", "OnRest"];
  const PLAYER_STATUS_BY_TYPE = { body: "Vulnerable", mind: "Confused", soul: "Forlorn" };
  function playerEventEffectsOf(card, trigger, ownerIdx, actorIdx, event, zone){
    const typed = trigger === "OnPlayerDamaged" || trigger === "OnWouldBeDamaged" || trigger === "OnStatusGained";
    const evType = event && event.damageType;
    return (Array.isArray(card.effects) ? card.effects : []).filter(e => e && e.kind !== "activated" && e.trigger === trigger
      && !e.duration
      && cardPlayedByMatches(e.eventBy || e.playedBy, ownerIdx, actorIdx)
      && (!typed || !e.eventType || e.eventType === "any" || e.eventType === evType
        // "thisZone" (fase 1.2): het type van de zone waarin de reagerende kaart ligt (Cloak of Flame).
        || (e.eventType === "thisZone" && !!zone && PERMANENT_DAMAGE_STATKEY[zone] === evType)));
  }
  // Fase 1.2 (Insomnia): welke kaarten in play van deze Wizard vervangen schade van dit type? (OnWouldBeDamaged met
  // replacesDamage). Staat de instelling reactiveEffects uit, dan vervangt er niets (handmatig spelen). Komt de schade
  // zelf van een reactief effect, dan wordt ze wel vervangen, maar vuurt het vervangende effect niet (diepte-regel D1).
  function damageReplacers(targetIdx, type){
    const p = A() && A().players[targetIdx];
    const out = [];
    ensureArenaSettings();
    if (!p || !A().settings.reactiveEffects) return out;
    IN_PLAY_ZONES.forEach(z => (p[z] || []).forEach(ci => {
      if (!ci || instanceSuppressed(ci)) return;
      const card = findCard(ci.cardId);
      if (!card) return;
      const effs = playerEventEffectsOf(card, "OnWouldBeDamaged", targetIdx, targetIdx, { damageType: type }, z).filter(e => e.replacesDamage);
      if (effs.length) out.push({ card: card, zone: z, ci: ci });
    }));
    return out;
  }
  // opts: { excludeInstanceId (deze kaart reageert niet), fromReactive (de oorzaak kwam van een reactief effect) }.
  // Geeft het aantal kaarten terug dat in de wachtrij kwam.
  function firePlayerEvent(trigger, actorIdx, event, opts){
    opts = opts || {};
    // Hiaat 8b: OnExhausted/OnRest bestaan hier enkel als aanhoudend effect (lingeringOnly).
    if (!A() || !(PLAYER_EVENT_TRIGGERS.includes(trigger) || (opts.lingeringOnly && LINGERING_ONLY_TRIGGERS.includes(trigger)))) return 0;
    if (actorIdx !== 0 && actorIdx !== 1) return 0;
    ensureArenaSettings();
    if (!A().settings.reactiveEffects) return 0;
    const ev = Object.assign({ playerIdx: actorIdx }, event || {});
    const found = [];
    if (!opts.lingeringOnly) A().players.forEach((p, ownerIdx) => {
      const spots = [];
      IN_PLAY_ZONES.forEach(z => (p[z] || []).forEach(ci => spots.push({ ci: ci, zone: z })));
      (p.hand || []).forEach(ci => spots.push({ ci: ci, zone: "hand" }));
      spots.forEach(({ ci, zone }) => {
        if (!ci || instanceSuppressed(ci) || (opts.excludeInstanceId && ci.instanceId === opts.excludeInstanceId)) return;
        const card = findCard(ci.cardId);
        if (!card || (zone === "hand" && card.type !== "Burden")) return;
        const effs = playerEventEffectsOf(card, trigger, ownerIdx, actorIdx, ev, zone);
        if (effs.length) found.push({ card: card, ownerIdx: ownerIdx, zone: zone, ci: ci, effs: effs });
      });
    });
    // Hiaat 8a: aanhoudende effecten (een Incantation/Hex met een duur, na het resolven) reageren ook.
    const usedOnce = [];
    lingeringList().forEach(l => {
      if (l.kind) return; // prevent / costReduction / damageMod / statTemp zijn geen gebeurtenis-effecten
      const card = findCard(l.cardId);
      if (!card) return;
      // eventBy "target" (Hiaat 8b): enkel de speler waarop de kaart gecast werd.
      const effs = playerEventEffectsOf({ effects: (l.effects || []).filter(e => e.eventBy !== "target" || l.targetIdx === actorIdx)
        .map(e => Object.assign({}, e, { duration: "", eventBy: e.eventBy === "target" ? "any" : e.eventBy })) }, trigger, l.ownerIdx, actorIdx, ev);
      if (!effs.length) return;
      found.push({ card: card, ownerIdx: l.ownerIdx, zone: "lingering", ci: null, effs: effs });
      if (l.until === "nextTime") usedOnce.push(l);
    });
    if (!found.length) return 0;
    if (opts.fromReactive || reactiveDepth >= REACTIVE_MAX_DEPTH){
      found.forEach(f => logAction(`⚠️ "${f.card.name || "(naamloos)"}": ${trigger} niet afgevuurd — veroorzaakt door een reactief effect (maximale diepte ${REACTIVE_MAX_DEPTH})`, "reactief-skip"));
      return 0;
    }
    // Hiaat 8b: een eenmalig ("the next time") effect is na deze keer op.
    if (usedOnce.length){
      A().lingering = lingeringList().filter(l => !usedOnce.includes(l));
      usedOnce.forEach(l => logAction(`⌛ "${l.label}" is gebruikt (eenmalig)`, "lingering"));
    }
    found.forEach(f => reactiveQueue.push({
      trigger: trigger,
      ownerIdx: f.ownerIdx,
      cardId: f.card.id,
      sourceRef: (f.ci && isInPlayZone(f.zone)) ? { playerIdx: f.ownerIdx, zone: f.zone, instanceId: f.ci.instanceId } : null,
      depth: reactiveDepth,
      playerEvent: { triggeringIdx: actorIdx, event: ev, effects: f.effs }
    }));
    if (reactiveBlockDepth === 0) flushReactiveEvents();
    return found.length;
  }
  // OnActionTaken een keer per gespendeerde actie (knop Actions, actionCost bij casten, Action-kost van abilities/attacks).
  function fireActionsTaken(playerIdx, count){
    const n = Math.max(0, parseInt(count, 10) || 0);
    if (!n) return;
    if (typeof statsAdd === "function") statsAdd(A(), "actions", playerIdx, n); // ROADMAP 2.3
    // Hiaat 8a: "until your next Action" eindigt bij de eerste actie van de eigenaar, VOOR die actie zelf vuurt.
    expireLingering("untilYourNextAction", playerIdx);
    reactiveBlock(() => { for (let i = 0; i < n; i++) firePlayerEvent("OnActionTaken", playerIdx, { amount: 1 }); });
  }

  // ---------- Aanhoudende effecten (Hiaat 8a, 2026-12-05) ----------
  // Zie "Hiaat8a-specificatie (duur).txt". Een Incantation of Hex met gebeurtenis-effecten die een duur hebben
  // (effect-veld duration), blijft na het resolven werken: bij fireOnResolveEffects komt er een item in
  // arena.lingering = [{ id, cardId, ownerIdx, label, until, effects }]. firePlayerEvent neemt die items mee als bron
  // (eigenaar = wie de kaart speelde, geen plek in play). Einde: "untilYourNextTurn" bij het begin van de volgende
  // beurt van de eigenaar (arena.html startPlayerTurn -> expireLingering), "untilYourNextAction" bij zijn eerstvolgende
  // actie (fireActionsTaken). Bewaard in de arena-state (saveArena), dus ook na herladen en in multiplayer.
  function lingeringList(){
    const a = A();
    if (!a) return [];
    if (!Array.isArray(a.lingering)) a.lingering = [];
    return a.lingering;
  }
  function registerLingeringEffects(card, ownerIdx, targetRef){
    if (!A() || !card || (ownerIdx !== 0 && ownerIdx !== 1)) return;
    if (card.type !== "Incantation" && card.type !== "Hex") return;
    const effs = (Array.isArray(card.effects) ? card.effects : []).filter(e => e && e.kind !== "activated" && e.duration && DURATION_TRIGGERS.includes(e.trigger));
    if (!effs.length) return;
    const byUntil = {};
    effs.forEach(e => { (byUntil[e.duration] = byUntil[e.duration] || []).push(JSON.parse(JSON.stringify(e))); });
    const owner = A().players[ownerIdx];
    const targetIdx = (targetRef && (targetRef.playerIdx === 0 || targetRef.playerIdx === 1)) ? targetRef.playerIdx : null;
    if (targetIdx === null && effs.some(e => e.eventBy === "target")) logAction(`⚠️ "${card.name || "(naamloos)"}": geen doelwit gekozen — effecten voor "het doelwit" werken niet`, "lingering");
    Object.keys(byUntil).forEach(until => {
      lingeringList().push({ id: uid(), cardId: card.id, ownerIdx: ownerIdx, targetIdx: targetIdx, label: card.name || "(naamloos)", until: until, effects: byUntil[until] });
      logAction(`⏳ "${card.name || "(naamloos)"}" blijft werken ${DURATION_LABELS[until] || until}${owner ? ` (van ${owner.name})` : ""}`, "lingering");
    });
  }
  // Hiaat 8b: de eerste passende PreventDamage van de geraakte Wizard verbruiken. "opponents" = enkel schade die
  // veroorzaakt werd door een andere speler dan wie de bescherming speelde. Geeft { prevented, label }.
  function preventionIndexFor(entry){
    return lingeringList().findIndex(l => l.kind === "prevent" && !l.targetInstanceId && l.targetIdx === entry.targetIdx
      && (!l.damageType || l.damageType === "any" || l.damageType === entry.damageType)
      && (l.from !== "opponents" || entry.casterIdx !== l.ownerIdx));
  }
  function consumePrevention(entry){
    const list = lingeringList();
    const i = preventionIndexFor(entry);
    if (i < 0) return { prevented: 0, label: "" };
    const l = list[i];
    const dmg = Math.max(0, parseInt(entry.amount, 10) || 0);
    const prevented = l.amount === "all" ? dmg : Math.min(dmg, Math.max(0, parseInt(l.amount, 10) || 0));
    list.splice(i, 1);
    return { prevented: prevented, label: l.label };
  }
  // Hiaat 8b (auteur Q2): schade aan een KAART in play, met eerst een eventuele bescherming van die kaart (Protect op een
  // kaart). casterIdx = wie de schade veroorzaakt (voor "enkel van tegenstanders"). Geeft het aantal geplaatste tellers.
  function damagePermanent(ref, type, amount, label, casterIdx){
    const list = lingeringList();
    const i = list.findIndex(l => l.kind === "prevent" && l.targetInstanceId === ref.instanceId
      && (!l.damageType || l.damageType === "any" || l.damageType === type)
      && (l.from !== "opponents" || casterIdx !== l.ownerIdx));
    const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
    const tName = ci && findCard(ci.cardId) ? (findCard(ci.cardId).name || "(naamloos)") : "?";
    if (i >= 0){
      const l = list[i];
      const prevented = l.amount === "all" ? amount : Math.min(amount, Math.max(0, parseInt(l.amount, 10) || 0));
      list.splice(i, 1);
      amount -= prevented;
      logAction(`🛡️ "${l.label}" voorkomt ${prevented} schade aan "${tName}"`, "lingering");
    }
    const red = Math.min(amount, damageReduction());
    if (red > 0){ amount -= red; logAction(`🌫️ ${red} schade minder aan "${tName}" (algemene vermindering)`, "lingering"); }
    // Hiaat 4 (big bang): statics op schade aan kaarten (Hunting Season +1 aan Minions, Emperor Crab -1 aan zichzelf).
    if (amount > 0){
      const d = cardDamageDelta(ref, type, casterIdx);
      if (d.delta){ const before = amount; amount = Math.max(0, amount + d.delta); logAction(`🎯 ${d.labels.join(", ")}: schade aan "${tName}" ${before} -> ${amount}`, "static"); }
    }
    if (amount <= 0) return 0;
    logAction(`💥 "${label}" doet ${amount} ${DAMAGE_TYPE_LABELS[type] || type}-schade aan "${tName}"`, "damage-permanent");
    let applied = 0;
    for (let k = 0; k < amount; k++){
      if (!findInstance(ref.playerIdx, ref.zone, ref.instanceId)) break;
      addCounterToInstance(ref.playerIdx, ref.zone, ref.instanceId, "black", { auto: true, reactiveDamage: k === 0, silent: true });
      applied++;
    }
    return applied;
  }
  // Voor de weergave (Hiaat 8b, auteur: overzicht bij mouseover): de aanhoudende effecten die bij deze speler horen
  // (het doelwit als er een is, anders de eigenaar). [{ label, text }]
  function lingeringFor(playerIdx){
    return lingeringList().filter(l => (l.targetIdx === 0 || l.targetIdx === 1 ? l.targetIdx : l.ownerIdx) === playerIdx).map(l => {
      if (l.kind === "damageMod") return { label: l.label, text: `alle schade -${l.amount}, ${DURATION_LABELS[l.until] || l.until}` };
      if (l.kind === "statTemp") return { label: l.label, text: `${l.targetInstanceId ? l.targetName + ": " : ""}${Object.keys(l.applied || {}).map(k => `${DAMAGE_TYPE_LABELS[k]} ${l.applied[k] > 0 ? "+" : ""}${l.applied[k]}`).join(", ")}, ${DURATION_LABELS[l.until] || l.until}` };
      if (l.kind === "costReduction") return { label: l.label, text: `volgende ${costFilterText(l.filter)} kost ${l.amount} ${l.reduceCost === "action" ? "Action(s)" : "Spite"} minder (tot het einde van de beurt)` };
      if (l.kind === "prevent") return { label: l.label, text: `${l.targetInstanceId ? `"${l.targetName}": ` : ""}volgende ${l.damageType && l.damageType !== "any" ? DAMAGE_TYPE_LABELS[l.damageType] + "-" : ""}schade ${l.amount === "all" ? "genegeerd" : "-" + l.amount}${l.from === "opponents" ? " (van tegenstanders)" : ""}` };
      const what = (l.effects || []).map(e => `${e.trigger} → ${e.action}`).join(", ");
      return { label: l.label, text: `${DURATION_LABELS[l.until] || l.until}${what ? ": " + what : ""}` };
    });
  }
  function costFilterText(f){
    f = f || {};
    const t = f.type === "Spell" ? "spell" : (f.type || "");
    return [f.subtype, t].filter(Boolean).join(" ") || "kaart";
  }
  // Hiaat 8c: bij het casten (arena castCardToStack, enkel als de kost betaald wordt): de kost na verlaging, en de
  // gebruikte verlagingen zijn daarna op (logregel). Geeft { action, spite }.
  function consumeCostReductions(casterIdx, card){
    const cost = effectiveCastCost(card, casterIdx, lingeringList(), A().players, staticFind);
    if (cost.statics && cost.statics.length) logAction(`💸 Kost-statics: ${cost.statics.map(x => `"${x.cardName}" ${x.value > 0 ? "+" : ""}${x.value} ${x.key === "action" ? "Action" : "Spite"}`).join(", ")} op "${card.name || "(naamloos)"}"`, "static");
    if (cost.used.length){
      A().lingering = lingeringList().filter(l => !cost.used.includes(l));
      cost.used.forEach(l => logAction(`💸 "${l.label}": "${card.name || "(naamloos)"}" kost ${l.amount} ${l.reduceCost === "action" ? "Action(s)" : "Spite"} minder`, "lingering"));
    }
    return { action: cost.action, spite: cost.spite };
  }
  // Hiaat 8d: stat-wijziging op een Wizard (basis-stat) of op een gekozen kaart in play (counters.statMods). deltaFn(key,
  // huidige waarde) geeft per stat de wijziging. Met een duur komt er een item { kind:"statTemp" } in arena.lingering dat
  // bij het einde precies de echte wijziging terugdraait.
  function applyStatEffect(idx, label, eff, ownerIdx, extra, deltaFn, opts){
    opts = opts || {};
    const tr = extra && extra.targetRef;
    const onCard = eff && eff.target === "chosen" && tr && tr.kind !== "zone" && tr.instanceId;
    const owner = (ownerIdx === 0 || ownerIdx === 1) ? ownerIdx : idx;
    const until = (eff && (eff.duration === "untilYourNextAction" || eff.duration === "untilYourNextTurn")) ? eff.duration : "";
    const applied = {};
    let who, suppressedNow = false;
    if (onCard){
      const ci = findInstance(tr.playerIdx, tr.zone, tr.instanceId);
      const card = ci ? findCard(ci.cardId) : null;
      if (!ci || !card || !isInPlayZone(tr.zone)){ logAction(`⚠️ "${label}": ${eff.action} niet toegepast — het doelwit ligt niet (meer) in play`, "stat-skip"); return; }
      if (!ci.counters) ci.counters = freshCounters();
      if (!ci.counters.statMods) ci.counters.statMods = {};
      ["body", "mind", "soul"].forEach(k => {
        const baseRaw = parseInt(card[k], 10) || 0;
        const cur = Math.max(0, baseRaw + (parseInt(ci.counters.statMods[k], 10) || 0));
        const d = deltaFn(k, cur);
        if (!d) return;
        const next = Math.max(0, cur + d);
        const real = next - cur;
        if (!real) return;
        ci.counters.statMods[k] = (parseInt(ci.counters.statMods[k], 10) || 0) + real;
        applied[k] = real;
      });
      // Auteur (Newt): de kaart verliest ook haar effecten en abilities.
      if (opts.suppress && !ci.counters.suppressed){ ci.counters.suppressed = label; suppressedNow = true; }
      who = `"${card.name || "(naamloos)"}"`;
    } else {
      const p = A().players[idx];
      ["body", "mind", "soul"].forEach(k => {
        const cur = Math.max(0, parseInt(p.counters[STAT_KEY_BY_TYPE[k]], 10) || 0);
        const d = deltaFn(k, cur);
        if (!d) return;
        const res = applyStatChange(p, k, d);
        if (res.changed) applied[k] = res.after - res.before;
      });
      who = A().players[idx].name;
    }
    if (suppressedNow) logAction(`🦎 "${label}": ${who} verliest haar effecten en abilities`, "stat");
    const keys = Object.keys(applied);
    const txt = keys.map(k => `${DAMAGE_TYPE_LABELS[k]} ${applied[k] > 0 ? "+" : ""}${applied[k]}`).join(", ");
    if (!keys.length && !suppressedNow){ logAction(`💪 "${label}": stats van ${who} veranderen niet`, "stat-skip"); return; }
    if (keys.length) logAction(`💪 "${label}": ${who} ${txt}${until ? ` (${DURATION_LABELS[until]})` : ""}`, "stat");
    if (until){
      lingeringList().push({ id: uid(), kind: "statTemp", cardId: null, ownerIdx: owner, targetIdx: onCard ? tr.playerIdx : idx,
        targetInstanceId: onCard ? tr.instanceId : null, targetName: who, label: label, until: until, applied: applied, suppressed: suppressedNow, effects: [] });
    }
  }
  function revertStatTemp(l){
    const applied = l.applied || {};
    if (l.targetInstanceId){
      let ci = null;
      A().players.forEach((p, pi) => IN_PLAY_ZONES.forEach(z => { const f = (p[z] || []).find(c => c.instanceId === l.targetInstanceId); if (f) ci = f; }));
      if (!ci || !ci.counters) return;
      if (!ci.counters.statMods) ci.counters.statMods = {};
      Object.keys(applied).forEach(k => { ci.counters.statMods[k] = (parseInt(ci.counters.statMods[k], 10) || 0) - applied[k]; if (!ci.counters.statMods[k]) delete ci.counters.statMods[k]; });
      if (l.suppressed) delete ci.counters.suppressed;
    } else {
      const p = A().players[l.targetIdx];
      if (p) Object.keys(applied).forEach(k => applyStatChange(p, k, -applied[k]));
    }
  }
  // Hiaat 8d: de som van alle actieve ReduceAllDamage-items (Tremor).
  function damageReduction(){
    return lingeringList().filter(l => l.kind === "damageMod").reduce((s, l) => s + (Math.max(0, parseInt(l.amount, 10) || 0)), 0);
  }
  // Hiaat 8d (Public Debate): mag deze kaart ready worden? Een hold blijft zolang zijn voorwaarde waar is; is ze onwaar
  // (of faalt ze), dan is de hold voorgoed weg. Geeft true als de kaart ready mag.
  function holdCanReady(ci){
    if (!ci || !ci.hold) return true;
    const h = ci.hold;
    const res = evalConditionChecked(h.cond, { players: A().players, controllerIdx: h.controllerIdx, findCardFn: findCard });
    if (res.ok && res.value){
      const c = findCard(ci.cardId);
      logAction(`🔒 "${c ? (c.name || "(naamloos)") : "?"}" blijft exhausted door "${h.label}"`, "lingering");
      return false;
    }
    delete ci.hold;
    const c = findCard(ci.cardId);
    logAction(`🔓 "${c ? (c.name || "(naamloos)") : "?"}" wordt niet meer vastgehouden door "${h.label}"`, "lingering");
    return true;
  }
  function expireLingering(until, ownerIdx){
    const list = lingeringList();
    const keep = [], gone = [];
    list.forEach(l => ((l.until === until && l.ownerIdx === ownerIdx) ? gone : keep).push(l));
    if (!gone.length) return 0;
    A().lingering = keep;
    gone.forEach(l => { if (l.kind === "statTemp") revertStatTemp(l); });
    gone.forEach(l => logAction(`⌛ "${l.label}" werkt niet meer (${l.until === "endOfYourTurn" ? "einde van de beurt" : (DURATION_LABELS[l.until] || l.until) + " is voorbij"})`, "lingering"));
    return gone.length;
  }

  // OnEnterPlay / OnLeavePlay (Effecten-specificatie Stap 8, 2026-11-22, besluit 2): enkel AUTOMATISCHE
  // bronnen. OnEnterPlay: resolveStackTop, nadat de kaart in een in-play zone staat (eigenaar = de
  // bestemmingsspeler). OnLeavePlay: de dood-tak van addCounterToInstance met auto:true (schade door een
  // effect), nadat de kaart naar de discard is verplaatst. Handmatig slepen, de zoom-knoppen en de
  // pre-game Destiny-plaatsing vuren NIETS. Alle drie de dispatchers; "chosen" heeft hier geen doelwit
  // en wordt met een logregel overgeslagen. Setting: enterPlayEffects (+ directEffects / inflictEffects).
  // Hiaat 6: targetRef (optioneel) = het doelwit waarop de Manifestation bij het casten gesleept werd (target "chosen").
  function fireEnterPlayEffects(card, ownerIdx, sourceRef, targetRef){
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnEnterPlay", "enterPlayEffects", card, ownerIdx, { sourceRef: sourceRef || null, targetRef: targetRef || null });
      fireDamageTriggerEffects("OnEnterPlay", "enterPlayEffects", card, ownerIdx, targetRef || null, { sourceRef: sourceRef || null });
      fireInflictTriggerEffects("OnEnterPlay", "enterPlayEffects", card, ownerIdx, { sourceRef: sourceRef || null, targetRef: targetRef || null });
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
    // Hiaat 8d: een kaart zonder effecten (Newt) reageert zelf niet; aanhoudende effecten van anderen wel.
    const selfCi = (sourceRef && (sourceRef.playerIdx === 0 || sourceRef.playerIdx === 1)) ? findInstance(sourceRef.playerIdx, sourceRef.zone, sourceRef.instanceId) : null;
    // Hiaat 8b: aanhoudende effecten "whenever a card is exhausted" (Tinitus Wave). event.card / event.cardRef.
    if (trigger === "OnExhausted") firePlayerEvent("OnExhausted", ownerIdx, { card: card, cardRef: sourceRef || null }, { lingeringOnly: true });
    if (instanceSuppressed(selfCi)) return;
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

  // ticked (big bang, Hiaat 3): kaarten die door een Slumber-tik een tijdteller verloren -> OnTimeCounterRemoved (eerst).
  // Regeneration (Hiaat 7): per verwijderde tijdteller 1 schade minder. Temporal op 0 (expired): naar de discard.
  function emitReadiedEvents(ownerIdx, readied, ticked){
    (ticked || []).forEach(r => {
      const c = (r && r.ci) ? findCard(r.ci.cardId) : null;
      if (!c) return;
      if ((c.keywords || []).includes("Regeneration") && (r.ci.counters.black || 0) > 0 && !instanceSuppressed(r.ci)){
        r.ci.counters.black -= 1;
        logAction(`🌱 "${c.name || "(naamloos)"}" regenereert 1 schade (nog ${r.ci.counters.black})`, "counter");
      }
      emitReactiveEvent("OnTimeCounterRemoved", ownerIdx, c, { playerIdx: ownerIdx, zone: r.zone, instanceId: r.ci.instanceId });
      if (r.expired && findInstance(ownerIdx, r.zone, r.ci.instanceId)){
        logAction(`⌛ "${c.name || "(naamloos)"}": laatste tijdteller weg (Temporal) — naar de discard`, "temporal");
        const ownerOf = (r.ci.ownerIdx === 0 || r.ci.ownerIdx === 1) ? r.ci.ownerIdx : ownerIdx;
        performCardMove(ownerIdx, r.zone, r.ci.instanceId, ownerOf, "discard", { silent: true, source: "Temporal" });
        if (r.ci.token) removeToken(ownerOf, "discard", r.ci.instanceId, c);
        fireLeavePlayEffects(c, ownerIdx);
      }
    });
    (readied || []).forEach(r => {
      const c = (r && r.ci) ? findCard(r.ci.cardId) : null;
      if (c) emitReactiveEvent("OnReady", ownerIdx, c, { playerIdx: ownerIdx, zone: r.zone, instanceId: r.ci.instanceId });
    });
  }

  // Na het betalen van kosten (payCosts): OnReady voor de kaarten die door de Slumber-tikken ready werden, daarna
  // OnExhausted voor de bron-kaart zelf als ExhaustSelf betaald werd (betaalvolgorde: Action-tikken, dan Exhaust).
  function emitPaymentReactions(ownerIdx, zone, ci, card, paid){
    reactiveBlock(() => {
      emitReadiedEvents(ownerIdx, paid && paid.readied, paid && paid.ticked);
      if (paid && paid.exhausted && ci && card) emitReactiveEvent("OnExhausted", ownerIdx, card, { playerIdx: ownerIdx, zone: zone, instanceId: ci.instanceId });
      // Hiaat 3: OnActionTaken voor elke betaalde Action-kost.
      if (paid && paid.actions > 0) fireActionsTaken(ownerIdx, paid.actions);
    });
  }

  function fireReactiveTriggerEffects(ev, card){
    const owner = A().players[ev.ownerIdx];
    logAction(`🔔 ${ev.trigger}: "${card.name || "(naamloos)"}"${owner ? ` (${owner.name})` : ""}`, "reactive");
    let ctx = { sourceRef: ev.sourceRef };
    // Hiaat 3: een speler-gebeurtenis vuurt enkel de effecten die bij wie/type pasten, met de speler en de gebeurtenis.
    if (ev.playerEvent){
      card = Object.assign({}, card, { effects: ev.playerEvent.effects });
      ctx = { sourceRef: ev.sourceRef, triggeringIdx: ev.playerEvent.triggeringIdx, event: ev.playerEvent.event };
    }
    fireDirectTriggerEffects(ev.trigger, "reactiveEffects", card, ev.ownerIdx, ctx);
    fireDamageTriggerEffects(ev.trigger, "reactiveEffects", card, ev.ownerIdx, null, ctx);
    fireInflictTriggerEffects(ev.trigger, "reactiveEffects", card, ev.ownerIdx, ctx);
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
        const vctx = { casterIdx: casterIdx, card: card, label: label, trigger: triggerName, targetRef: ctx.targetRef, sourceRef: ctx.sourceRef, triggeringIdx: ctx.triggeringIdx, event: ctx.event };
        if (!effectActive(eff, vctx).active) return;
        const ev = effectValue(eff, vctx);
        if (!ev.ok) return;
        const amount = Math.max(0, ev.value);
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
    // Flying op een kaart (fase 1.2): de schade gaat naar de kaart, niet naar de Wizard.
    if (entry.targetCardRef){
      const r = entry.targetCardRef;
      if (!findInstance(r.playerIdx, r.zone, r.instanceId)){
        logAction(`💨 De schade van "${entry.sourceLabel || "?"}" vervalt: het doelwit ligt niet meer in play`, "damage");
      } else damagePermanent(r, entry.damageType, parseInt(entry.amount, 10) || 0, entry.sourceLabel || "(naamloos)", entry.casterIdx);
      saveArena();
      renderArenaBoard();
      return { ok: true };
    }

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
    let v = Math.max(0, parseInt(value, 10) || 0);
    // Stampede: niet onder de oorspronkelijke schade (offeren helpt niet); verhogen mag wel.
    if (entry.noBlock && entry.baseAmount !== undefined && v < entry.baseAmount){
      v = entry.baseAmount;
      logAction(`🐃 Stampede: de schade van "${entry.sourceLabel || "?"}" kan niet verminderd worden door kaarten te offeren`, "damage-stack");
    }
    entry.amount = v;
    saveArena();
    renderArenaBoard();
  }

  // ---------- Blokkeren (ROADMAP 3.2, 2026-12-06) ----------
  // De verdediger kiest vóór het nemen welke kaarten hij offert: entry.blockers = [{ playerIdx, zone, instanceId }].
  // De keuze staat in de arena-state (beide clients zien ze); pas bij takeStackDamage worden de kaarten echt geofferd.
  // Enkel op Wizard-schade (geen Flying-aanval op een kaart), niet bij Stampede (noBlock), enkel door het doelwit.
  function blockCheck(actingIdx, entry){
    if (!entry || !entry.isDamage) return { ok: false, reason: "geen schade-entry" };
    if (entry.targetCardRef) return { ok: false, reason: "schade op een kaart kan je niet blokkeren" };
    if (entry.noBlock) return { ok: false, reason: "Stampede: deze schade kan je niet verminderen door kaarten te offeren" };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== entry.targetIdx) return { ok: false, reason: "enkel het doelwit kan blokkeren" };
    return { ok: true };
  }
  function stackDamageBlockCandidates(entryId){
    const entry = A() && (A().stack || []).find(e => e && e.isDamage && e.instanceId === entryId);
    if (!entry || !blockCheck(null, entry).ok) return [];
    return blockCandidates(A().players[entry.targetIdx], entry.targetIdx, entry.damageType, findCard);
  }
  // Zet de hele keuze in één keer (ongeldige of dubbele refs vallen weg). Geeft { ok, total }.
  function setStackDamageBlockers(actingIdx, entryId, refs, opts){
    const entry = A() && (A().stack || []).find(e => e && e.isDamage && e.instanceId === entryId);
    const chk = blockCheck(actingIdx, entry);
    if (!chk.ok) return chk;
    const cands = blockCandidates(A().players[entry.targetIdx], entry.targetIdx, entry.damageType, findCard);
    const seen = {};
    entry.blockers = (refs || []).filter(r => r && !seen[r.instanceId] && cands.some(c => c.ref.instanceId === r.instanceId && c.ref.zone === r.zone))
      .map(r => { seen[r.instanceId] = true; return { playerIdx: entry.targetIdx, zone: r.zone, instanceId: r.instanceId }; });
    if (!entry.blockers.length) delete entry.blockers;
    const total = blockTotal(A().players[entry.targetIdx], entry.targetIdx, entry.damageType, entry.blockers, findCard);
    if (!(opts && opts.silent)){ saveArena(); renderArenaBoard(); }
    return { ok: true, total: total };
  }
  // Eén kaart aan- of afvinken als blokker (de knoppen in de damage-entry).
  function toggleStackDamageBlocker(actingIdx, entryId, ref){
    const entry = A() && (A().stack || []).find(e => e && e.isDamage && e.instanceId === entryId);
    const chk = blockCheck(actingIdx, entry);
    if (!chk.ok || !ref) return chk.ok ? { ok: false } : chk;
    const cur = (entry.blockers || []).slice();
    const i = cur.findIndex(r => r.instanceId === ref.instanceId);
    if (i >= 0) cur.splice(i, 1); else cur.push(ref);
    return setStackDamageBlockers(actingIdx, entryId, cur);
  }
  // Bij het nemen: offer de gekozen kaarten die nog geldig zijn (zone van het definitieve type) en geef de vermindering.
  function applyBlockers(entry){
    const res = { blocked: 0, names: [] };
    if (!entry.blockers || !entry.blockers.length || entry.noBlock || entry.targetCardRef) return res;
    const cands = blockCandidates(A().players[entry.targetIdx], entry.targetIdx, entry.damageType, findCard);
    const chosen = [];
    entry.blockers.forEach(r => {
      const c = cands.find(x => x.ref.instanceId === r.instanceId && x.ref.zone === r.zone);
      if (c && !chosen.includes(c)) chosen.push(c);
    });
    if (!chosen.length) return res;
    chosen.forEach(c => { res.blocked += c.value; res.names.push(`${c.name} (${c.value})`); });
    reactiveBlock(() => chosen.forEach(c => moveCardByEffect(c.ref, "Blokkeren", "Sacrifice")));
    return res;
  }

  // Wat gebeurt er als het doelwit deze schade NU neemt? Enkel berekenen, niets wijzigen (voor de UI). Zelfde volgorde als
  // takeStackDamage: vervangen, blokkeren, prevent, algemene vermindering, schild, banish.
  // Geeft { amount, replacedBy: [namen], blocked, blockers, prevented, reduced, absorbed, banishes } of null.
  function previewStackDamage(entryId){
    const entry = A() && (A().stack || []).find(e => e && e.isDamage && e.instanceId === entryId);
    const target = entry ? A().players[entry.targetIdx] : null;
    if (!target) return null;
    const amount = Math.max(0, parseInt(entry.amount, 10) || 0);
    const res = { amount, replacedBy: [], blocked: 0, blockers: [], prevented: 0, reduced: 0, absorbed: 0, banishes: 0 };
    if (entry.targetCardRef) return res;
    const ids = (entry.blockers || []).map(r => r.instanceId);
    res.blockers = stackDamageBlockCandidates(entryId).filter(c => ids.includes(c.ref.instanceId));
    if (amount > 0) res.replacedBy = damageReplacers(entry.targetIdx, entry.damageType).map(r => r.card.name || "(naamloos)");
    if (res.replacedBy.length) return res;
    res.blocked = res.blockers.reduce((sum, c) => sum + c.value, 0);
    let left = Math.max(0, amount - res.blocked);
    const pi = preventionIndexFor(entry);
    if (pi >= 0){ const l = lingeringList()[pi]; res.prevented = l.amount === "all" ? left : Math.min(left, Math.max(0, parseInt(l.amount, 10) || 0)); left -= res.prevented; }
    res.reduced = Math.min(left, damageReduction()); left -= res.reduced;
    const shieldKey = { body: "bodyShield", mind: "mindShield", soul: "soulShield" }[entry.damageType];
    if (A().settings && A().settings.shieldEffects && shieldKey) res.absorbed = Math.min(left, Math.max(0, parseInt(target.counters[shieldKey], 10) || 0));
    res.banishes = left - res.absorbed;
    return res;
  }

  // Klik op "Take X ... damage": enkel op de bovenste stack-entry, enkel door de
  // client van het doelwit (solo-modus: altijd), en enkel als Resolve aanstaat.
  // De entry wordt eerst van de stack gehaald, dus een dubbele klik of een
  // heraangeboden stand kan de schade niet twee keer toepassen.
  // chosenType (big bang): bij untyped schade kiest het doelwit het type bij het nemen; zonder keuze: { ok:false, choose:true }.
  // blockRefs (ROADMAP 3.2, optioneel): blokkers in één keer meegeven (AI, simulator, tests); anders geldt entry.blockers.
  function takeStackDamage(actingIdx, entryId, chosenType, blockRefs){
    if (!A() || !Array.isArray(A().stack) || A().stack.length === 0) return;
    const entry = A().stack[A().stack.length - 1];
    if (!entry || !entry.isDamage || entry.instanceId !== entryId) return;
    if (A().settings && A().settings.resolveEnabled === false) return;
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== entry.targetIdx) return;
    if (Array.isArray(blockRefs)) setStackDamageBlockers(actingIdx, entryId, blockRefs, { silent: true });
    if (entry.damageType === UNTYPED_DAMAGE){
      if (!DAMAGE_TYPE_LIST.includes(chosenType)) return { ok: false, choose: true };
      entry.damageType = chosenType;
      logAction(`🎲 ${A().players[entry.targetIdx] ? A().players[entry.targetIdx].name : "?"} kiest ${DAMAGE_TYPE_LABELS[chosenType]} voor de schade zonder type`, "damage-stack");
    }

    A().stack.pop();
    const target = A().players[entry.targetIdx];
    if (!target){ saveArena(); renderArenaBoard(); return; }
    // Flying op een kaart (fase 1.2): de schade gaat naar de kaart, niet naar de Wizard.
    if (entry.targetCardRef){
      const r = entry.targetCardRef;
      if (!findInstance(r.playerIdx, r.zone, r.instanceId)){
        logAction(`💨 De schade van "${entry.sourceLabel || "?"}" vervalt: het doelwit ligt niet meer in play`, "damage");
      } else damagePermanent(r, entry.damageType, parseInt(entry.amount, 10) || 0, entry.sourceLabel || "(naamloos)", entry.casterIdx);
      saveArena();
      renderArenaBoard();
      return { ok: true };
    }

    const type = entry.damageType;
    // Fase 1.2 (auteur 2026-12-06): OnWouldBeDamaged vlak voor prevent/schild/banish. Een effect met replacesDamage
    // (Insomnia) vervangt de HELE schade van deze entry: geen schild, geen banish, geen OnPlayerDamaged.
    if ((parseInt(entry.amount, 10) || 0) > 0){
      const srcCardW = entry.sourceCardId ? findCard(entry.sourceCardId) : null;
      const replacers = damageReplacers(entry.targetIdx, type);
      reactiveBlock(() => firePlayerEvent("OnWouldBeDamaged", entry.targetIdx, { amount: parseInt(entry.amount, 10) || 0, damageType: type, source: srcCardW,
        sourcePlayerIdx: entry.casterIdx, sourceRef: entry.sourceRef || null }, { fromReactive: entry.fromReactive }));
      if (replacers.length){
        logAction(`🔁 ${target.name} neemt geen ${entry.amount} ${DAMAGE_TYPE_LABELS[type] || type}-schade${entry.sourceLabel ? ` van "${entry.sourceLabel}"` : ""} — vervangen door "${replacers.map(r => r.card.name || "(naamloos)").join(`", "`)}"`, "damage");
        saveArena();
        renderArenaBoard();
        return { ok: true, replaced: true };
      }
    }
    // ROADMAP 3.2: blokkeren (offeren) vóór prevent en schild (Interpreter-spec sectie 3, stap 1). Na een vervanging
    // (hierboven) wordt er niets geofferd. De vermindering gaat van entry.amount af (de entry ligt al niet meer op de stack).
    const block = applyBlockers(entry);
    if (block.blocked > 0) entry.amount = Math.max(0, (parseInt(entry.amount, 10) || 0) - block.blocked);
    // Hiaat 8b: eerst een "prevent/reduce the next damage" (PreventDamage) van deze Wizard verbruiken.
    const prevention = consumePrevention(entry);
    // Hiaat 8d (Tremor): daarna de algemene vermindering.
    const reducedBy = Math.min(Math.max(0, (parseInt(entry.amount, 10) || 0) - prevention.prevented), damageReduction());
    const amount = Math.max(0, (parseInt(entry.amount, 10) || 0) - prevention.prevented - reducedBy);
    // Schild-specificatie (2026-12-05): eerst het schild, dan pas banishen.
    const useShield = !!(A().settings && A().settings.shieldEffects);
    const shield = useShield ? absorbWithShield(target, type, amount) : { absorbed: 0, after: 0, rest: amount };
    const result = banishForWizardDamage(target, type, shield.rest, { keepOnShuffle: keepOnShuffleCount(entry.targetIdx) });
    const names = result.banished.map(b => {
      const c = findCard(b.cardId);
      return c ? (c.name || "(naamloos)") : "(verwijderde kaart)";
    });
    const adjusted = (entry.baseAmount !== undefined && entry.baseAmount !== amount) ? ` (oorspronkelijk ${entry.baseAmount})` : "";
    const sourceTxt = entry.sourceLabel ? ` van "${entry.sourceLabel}"` : "";
    let text = `💥 ${target.name} neemt ${amount} ${DAMAGE_TYPE_LABELS[type] || type}-schade${adjusted}${sourceTxt}`;
    if (block.blocked > 0) text += ` — offert ${block.names.join(", ")}: ${block.blocked} geblokkeerd`;
    if (prevention.prevented > 0) text += ` — "${prevention.label}" voorkomt ${prevention.prevented}`;
    if (reducedBy > 0) text += ` — ${reducedBy} minder door een algemene vermindering`;
    if (shield.absorbed > 0) text += ` — schild vangt ${shield.absorbed} op (nu ${shield.after})`;
    if (shield.rest === 0) text += " — niets gebanisht";
    else {
      // Overflow (auteur 2026-12-06): uit welke bronnen er gebanisht werd, en of de discard eerst geschud werd.
      const parts = [["deck", "uit het deck"], ["hand", "uit de hand"], ["discard", "uit de discard"]]
        .filter(([z]) => result.counts && result.counts[z] > 0).map(([z, t]) => `${result.counts[z]} ${t}`);
      text += ` — ${result.banished.length} kaart(en) gebanisht` +
        (result.overflow ? ` (overflow: ${parts.join(", ")})` : ` (${DAMAGE_TYPE_ZONE_TEXT[type] || "?"})`) +
        (result.reshuffled ? ` — discard (${result.reshuffled}) eerst in het deck geschud` : "") +
        (names.length ? `: ${names.join(", ")}` : "");
    }
    if (result.shortfall > 0) text += ` — ${result.shortfall} schadepunt(en) te veel: geen kaarten meer om te banishen`;
    logAction(text, "damage");
    // ROADMAP 2.3: statistieken (shared/game-stats.js).
    if (typeof statsRecordDamage === "function"){
      statsRecordDamage(A(), { sourceIdx: entry.casterIdx, targetIdx: entry.targetIdx, type, amount, absorbed: shield.absorbed,
        banished: result.banished.length, overflow: (result.fromZones || []).filter(z => z !== result.sourceZone).length });
    }
    // Winconditie (auteur 2026-12-06): moeten er door schade kaarten gebanisht worden en zijn er niet genoeg (deck, hand
    // en discard samen leeg), dan is deze Wizard verslagen. De engine zet enkel de uitslag; de UI meldt ze.
    if (result.shortfall > 0 && !A().gameOver){
      const winnerIdx = entry.targetIdx === 0 ? 1 : 0;
      A().gameOver = { loserIdx: entry.targetIdx, winnerIdx, turnCount: A().turnCount || null, at: Date.now(),
        reason: `${target.name} moest nog ${result.shortfall} kaart(en) banishen door ${DAMAGE_TYPE_LABELS[type] || type}-schade, maar had er geen meer` };
      logAction(`🏁 ${target.name} is verslagen — ${A().players[winnerIdx].name} wint` + (A().turnCount ? ` in beurt ${A().turnCount}` : "") + ".", "game-over");
    }
    // Fase D (D6/D9): OnBanish voor elke door de Wizard-schade gebanishte kaart (uit deck/hand/discard), tenzij de
    // schade-entry zelf door een reactief effect op de stack kwam.
    if (!entry.fromReactive){
      reactiveBlock(() => {
        // Overflow: een discard die voor de Body-schade in het deck geschud werd telt als schudden (zoals bij trekken).
        if (result.reshuffled) firePlayerEvent("OnShuffle", entry.targetIdx, { amount: result.reshuffled });
        result.banished.forEach(b => {
          const bc = findCard(b.cardId);
          if (bc) emitReactiveEvent("OnBanish", entry.targetIdx, bc, null);
        });
      });
    }
    // Hiaat 3: OnPlayerDamaged enkel als er schade DOOR het schild komt (auteur Q2: volledig opgevangen schade telt niet;
    // event.amount = wat doorkomt, event.absorbed = wat het schild opving) en OnStatusGained (het schild zakte hierdoor
    // van >0 naar 0). Komt de schade-entry van een reactief effect, dan niet (D9).
    if (amount > 0){
      const srcCard = entry.sourceCardId ? findCard(entry.sourceCardId) : null;
      reactiveBlock(() => {
        if (shield.rest > 0) firePlayerEvent("OnPlayerDamaged", entry.targetIdx, { amount: shield.rest, absorbed: shield.absorbed, damageType: type, source: srcCard, sourcePlayerIdx: entry.casterIdx, sourceRef: entry.sourceRef || null }, { fromReactive: entry.fromReactive });
        if (useShield && shield.before > 0 && shield.after === 0){
          firePlayerEvent("OnStatusGained", entry.targetIdx, { amount: 1, damageType: type, status: PLAYER_STATUS_BY_TYPE[type], source: srcCard }, { fromReactive: entry.fromReactive });
        }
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
  // targetRef (big bang, Flying): een kaart van de tegenstander in een zone van hetzelfde type, rechtstreeks aangevallen.
  function attackWithMinion(actingIdx, playerIdx, zone, instanceId, targetRef){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!ci || !card) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx){
      return refuse("Attack niet toegestaan", "Je kan enkel aanvallen met je eigen kaarten.");
    }
    if (rulesOn() && A().readyCheck) return refuse("Attack niet toegestaan", NOT_STARTED);
    const timing = rulesOn() ? checkActionTiming(A(), playerIdx, card, "attack") : { ok: true };
    if (!timing.ok) return refuse("Attack niet toegestaan", timing.reason);
    if (instanceSuppressed(ci)) return refuse("Attack niet toegestaan", `Deze kaart heeft geen effecten of abilities (door "${ci.counters.suppressed}").`);
    const damageType = PERMANENT_DAMAGE_STATKEY[zone];
    const attackEffect = damageType ? getEffectiveEffects(card).find(e => e.kind === "activated" && e.isAttack) : null;
    if (!attackEffect) return { ok: false };
    // Stap 6: alle kosten (Spite/Action/SelfVulnerable/ExhaustSelf) eerst controleren, daarna pas betalen.
    const owner = A().players[playerIdx];
    const costCheck = canPayCosts(attackEffect.costs, owner, ci, card, zone, findCard);
    if (!costCheck.ok) return refuse("Attack niet toegestaan", costCheck.reason);
    let flyingTarget = false;
    if (targetRef && targetRef.kind === "card"){
      if (!(card.keywords || []).includes("Flying")) return refuse("Attack niet toegestaan", "Enkel een kaart met Flying mag een kaart rechtstreeks aanvallen.");
      const tci = findInstance(targetRef.playerIdx, targetRef.zone, targetRef.instanceId);
      if (!tci || targetRef.playerIdx === playerIdx) return refuse("Attack niet toegestaan", "Kies een kaart van de tegenstander in play.");
      if (PERMANENT_DAMAGE_STATKEY[targetRef.zone] !== damageType) return refuse("Attack niet toegestaan", "Het doelwit moet in een zone van hetzelfde type liggen als de aanvaller.");
      flyingTarget = true;
    }
    const amount = permanentRelevantStat(card, zone, ci.counters);
    if (amount <= 0){
      return refuse("Geen schade", `"${card.name || "(naamloos)"}" heeft ${DAMAGE_TYPE_LABELS[damageType]}-stat 0 in deze zone en doet dus geen schade.`);
    }
    // Betalen in vaste volgorde (game-mechanics.js payCosts): Spite, Action (tikt Slumber), SelfVulnerable, ExhaustSelf als laatste.
    const paid = payCosts(attackEffect.costs, owner, ci, card, zone, holdCanReady, findCard);
    if (!paid.ok) return refuse("Attack niet toegestaan", paid.reason);
    let costTxt = paid.parts.length ? ` (${paid.parts.join(", ")})` : "";
    if (paid.tickedCount || paid.readiedCount){
      costTxt += ` — Slumber: ${paid.tickedCount} getikt, ${paid.readiedCount} ready`;
    }
    logAction(`⚔️ ${owner ? owner.name : "?"} valt aan met "${card.name || "(naamloos)"}"${costTxt}`, "attack");
    payDiscardCosts(playerIdx, paid, ci.instanceId, card.name || "(naamloos)");
    if (typeof statsAdd === "function") statsAdd(A(), "attacks", playerIdx); // ROADMAP 2.3
    // Auteur 2026-12-06 (fase 1.2): ook een Flying-aanval op een kaart gaat via de stack. De eigenaar van het doelwit
    // krijgt priority (reageren of nemen); bij het nemen krijgt de kaart de schade (damagePermanent), als ze er nog ligt.
    if (flyingTarget){
      pushDamageToStack({
        sourceCardId: card.id,
        sourceLabel: card.name || "(naamloos)",
        sourceRef: { playerIdx: playerIdx, zone: zone, instanceId: ci.instanceId },
        casterIdx: playerIdx,
        targetIdx: targetRef.playerIdx,
        targetCardRef: { kind: "card", playerIdx: targetRef.playerIdx, zone: targetRef.zone, instanceId: targetRef.instanceId },
        damageType: damageType,
        amount: amount,
        noStatics: true,
        silent: true
      });
    } else pushDamageToStack({
      sourceCardId: card.id,
      sourceLabel: card.name || "(naamloos)",
      sourceRef: { playerIdx: playerIdx, zone: zone, instanceId: ci.instanceId },
      casterIdx: playerIdx,
      targetIdx: otherPlayerIdx(playerIdx),
      damageType: damageType,
      amount: amount,
      noBlock: (card.keywords || []).includes("Stampede"),
      silent: true
    });
    // Fase D: OnReady/OnExhausted door de betaalde kosten (Slumber-tikken, ExhaustSelf), na de Attack zelf.
    emitPaymentReactions(playerIdx, zone, ci, card, paid);
    // Big bang (Hiaat 3): OnAttack voor de aanvallende Minion zelf (Magnapinna Squid, Wild Horse).
    emitReactiveEvent("OnAttack", playerIdx, card, { playerIdx: playerIdx, zone: zone, instanceId: ci.instanceId });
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
  // Hiaat 6 (big bang): een ability met een actie of doelwit dat de oude, smalle route niet kent, loopt via dezelfde
  // dispatchers als OnResolve (alle acties, chosen = gekozen bij het activeren, massa-doelwitten, eachWizard, self).
  const OLD_ABILITY_ACTIONS = ["Draw", "GainAction", "GainSpite", "Damage", "Inflict", "PreventDamage", "ReduceCost"];
  const OLD_ABILITY_TARGETS = ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"];
  function abilityUsesGenericRoute(eff){
    return !(OLD_ABILITY_ACTIONS.includes(eff.action) && OLD_ABILITY_TARGETS.includes(eff.target));
  }
  function resolveAbilityGeneric(entry){
    const eff = entry.effect;
    const label = entry.sourceLabel || "(naamloos)";
    const casterIdx = entry.casterIdx;
    const src = findCard(entry.sourceCardId);
    const view = { id: entry.sourceCardId, name: label, type: "Ability", subtypes: [], effects: [Object.assign({}, eff, { kind: "trigger", trigger: "OnResolve", costs: [] })] };
    const sci = entry.sourceInstanceId && entry.sourceZone ? findInstance(casterIdx, entry.sourceZone, entry.sourceInstanceId) : null;
    const sourceRef = sci ? { playerIdx: casterIdx, zone: entry.sourceZone, instanceId: entry.sourceInstanceId } : null;
    logAction(`🔧 Ability van "${label}" resolvet: ${entry.effectText || describeAbilityEffect(eff)}`, "ability");
    if (src && src.id) view.id = src.id;
    reactiveBlock(() => {
      fireDirectTriggerEffects("OnResolve", "abilityEffects", view, casterIdx, { targetRef: entry.targetRef || null, sourceRef: sourceRef });
      fireDamageTriggerEffects("OnResolve", "abilityEffects", view, casterIdx, entry.targetRef || null, { sourceRef: sourceRef });
      fireInflictTriggerEffects("OnResolve", "abilityEffects", view, casterIdx, { targetRef: entry.targetRef || null, sourceRef: sourceRef });
    });
  }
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
    const timing = rulesOn() ? checkActionTiming(A(), playerIdx, card, "ability", eff.costs) : { ok: true };
    if (!timing.ok) return timing;
    // Voorwaarde (Expressietaal Stap 6d): enkel bij het ACTIVEREN getoetst, voor er iets betaald wordt. Geen logregel: de UI
    // roept deze controle ook aan om knoppen aan/uit te zetten.
    if (eff.whenExpr !== undefined && EXPR_SUPPORT.whenExpr){
      const cond = evalConditionChecked(eff.whenExpr, exprCtx({ casterIdx: playerIdx, card: card, sourceRef: { playerIdx: playerIdx, zone: zone, instanceId: ci.instanceId } }));
      if (!cond.ok) return { ok: false, reason: "De voorwaarde van deze ability kan niet berekend worden: " + cond.reason };
      if (!cond.value) return { ok: false, reason: "Voorwaarde niet voldaan: " + describeExpr(eff.whenExpr, "cond") };
    }
    return canPayCosts(eff.costs, A().players[playerIdx], ci, card, zone, findCard);
  }

  // Mag deze ability dit doelwit kiezen? (enkel het targetFilter; zonder filter mag alles)
  function abilityTargetCheck(playerIdx, card, eff, targetRef){
    if (eff.targetFilter === undefined || !EXPR_SUPPORT.targetFilter || !rulesOn()) return { ok: true, reason: "" };
    return targetFilterCheck(eff.targetFilter, targetRef, { players: A().players, controllerIdx: playerIdx, findCardFn: findCard, sourceCard: card });
  }
  // Alle geldige doelwitten van een ability, als targetRefs: zones, kaarten in play en entries op de stack. [] = geen; een ability
  // zonder gekozen doelwit geeft [null]. Gebruikt door legalActions en door het keuzevenster van de arena.
  function abilityTargets(playerIdx, zone, instanceId, abilityIdx){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    const eff = card ? listAbilityEffects(card)[abilityIdx] : null;
    if (!eff) return [];
    if (eff.target !== "chosen") return [null];
    const out = [];
    const onStack = STACK_ACTION_LIST.includes(eff.action);
    if (!onStack || eff.action === "PreventDamage") A().players.forEach((tp, tpi) => IN_PLAY_ZONES.forEach(tz => {
      out.push({ kind: "zone", playerIdx: tpi, zone: tz });
      (tp[tz] || []).forEach(t => out.push({ kind: "card", playerIdx: tpi, zone: tz, instanceId: t.instanceId }));
    }));
    if (onStack) (A().stack || []).filter(e => !e.isRest).forEach(e => out.push({ kind: "stack", instanceId: e.instanceId }));
    return out.filter(r => abilityTargetCheck(playerIdx, card, eff, r).ok);
  }
  // Alle geldige doelwitten van een aanval: null = de Wizard van de tegenstander; met Flying ook de kaarten in dezelfde soort zone.
  function attackTargets(playerIdx, zone, instanceId){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!card) return [];
    const opp = otherPlayerIdx(playerIdx);
    const cards = (card.keywords || []).includes("Flying") ? (A().players[opp][zone] || []) : [];
    return [null].concat(cards.map(t => ({ kind: "card", playerIdx: opp, zone: zone, instanceId: t.instanceId })));
  }

  // Activeert een generieke ability (vanuit de zoom-overlay van een in-play kaart). actingIdx = welke speler
  // deze client bedient (null = geen restrictie, bv. solo). Geeft { ok:true } of { ok:false, title?, reason? }
  // terug; de UI toont reason als melding (2026-11-25: geen popups meer in de engine).
  // Hiaat 6: targetRef (optioneel) = het doelwit dat de speler bij het activeren koos (target "chosen").
  function activateAbility(actingIdx, playerIdx, zone, instanceId, abilityIdx, targetRef){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!ci || !card || !isInPlayZone(zone)) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx){
      return refuse("Ability niet toegestaan", "Je kan enkel abilities activeren van je eigen kaarten.");
    }
    if (rulesOn() && A().readyCheck) return refuse("Ability niet toegestaan", NOT_STARTED);
    if (instanceSuppressed(ci)) return refuse("Ability niet toegestaan", `Deze kaart heeft geen effecten of abilities (door "${ci.counters.suppressed}").`);
    const eff = listAbilityEffects(card)[abilityIdx];
    if (!eff) return { ok: false };
    const check = abilityActivationCheck(playerIdx, zone, ci, card, eff);
    if (!check.ok) return refuse("Ability niet toegestaan", check.reason);
    if (eff.target === "chosen"){
      // Een doelwit op de stack (Counter, Redirect ...) heeft geen playerIdx (hersteld 2026-12-15: werd altijd geweigerd).
      const known = targetRef && (targetRef.kind === "stack" ? (A().stack || []).some(e => e.instanceId === targetRef.instanceId) : !!A().players[targetRef.playerIdx]);
      if (!known) return refuse("Ability niet toegestaan", "Kies eerst een doelwit voor deze ability.");
      const tchk = abilityTargetCheck(playerIdx, card, eff, targetRef);
      if (!tchk.ok) return refuse("Ongeldig doelwit", `"${card.name || "(naamloos)"}": ${tchk.reason}`);
    }
    const owner = A().players[playerIdx];
    const paid = payCosts(eff.costs, owner, ci, card, zone, holdCanReady, findCard);
    if (!paid.ok) return refuse("Ability niet toegestaan", paid.reason);
    let costTxt = paid.parts.length ? ` (${paid.parts.join(", ")})` : "";
    if (paid.tickedCount || paid.readiedCount){
      costTxt += ` — Slumber: ${paid.tickedCount} getikt, ${paid.readiedCount} ready`;
    }
    const label = card.name || "(naamloos)";
    payDiscardCosts(playerIdx, paid, ci.instanceId, label);
    const burden = eff.burdenId ? findCard(eff.burdenId) : null;
    A().stack.push({
      instanceId: uid(),
      isAbility: true,
      sourceCardId: card.id,
      sourceLabel: label,
      // Hiaat 8b: zone van de bronkaart (Stoneskin: "this zone").
      sourceZone: zone,
      sourceInstanceId: instanceId,
      targetRef: (eff.target === "chosen" && targetRef) ? JSON.parse(JSON.stringify(targetRef)) : null,
      casterIdx: playerIdx,
      effect: JSON.parse(JSON.stringify(eff)),
      effectText: describeAbilityEffect(eff, burden ? (burden.name || "") : ""),
      // Net als bij een gecaste kaart krijgt eerst de tegenstander de kans om te reageren.
      priorityWith: otherPlayerIdx(playerIdx)
    });
    logAction(`🔧 ${owner ? owner.name : "?"} activeert een ability van "${label}"${costTxt}: ${describeAbilityEffect(eff, burden ? (burden.name || "") : "")}`, "ability");
    // Fase D: OnReady/OnExhausted door de betaalde kosten (Slumber-tikken, ExhaustSelf), na de activatie zelf.
    emitPaymentReactions(playerIdx, zone, ci, card, paid);
    // Big bang (Hiaat 7): SacrificeSelf als kost -> de kaart wordt geofferd (OnSacrificed, OnLeavePlay).
    if (paid.sacrifice) reactiveBlock(() => moveCardByEffect({ playerIdx: playerIdx, zone: zone, instanceId: instanceId }, label, "Sacrifice"));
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
    if (abilityUsesGenericRoute(eff)) return resolveAbilityGeneric(entry);
    const ev = effectValue(eff, { casterIdx: casterIdx, card: findCard(entry.sourceCardId), label: label, trigger: "ability" });
    if (!ev.ok) return;
    const amount = (eff.action === "PreventDamage" && eff.preventAll) ? 1 : Math.max(0, ev.value);
    if (amount <= 0) return skip("waarde is 0");
    const res = resolveAbilityTargetIdx(eff, casterIdx);
    if (res.idx === null || !A().players[res.idx]) return skip(res.reason || "geen doelwit");
    logAction(`🔧 Ability van "${label}" resolvet: ${entry.effectText || describeAbilityEffect(eff)}`, "ability");
    if (DIRECT_ACTION_HANDLERS[eff.action]){
      DIRECT_ACTION_HANDLERS[eff.action](res.idx, amount, label, eff, casterIdx, { sourceZone: entry.sourceZone || null });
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
    const dmgEffect = getEffectiveEffects(card).find(e => e.action === "Damage" && (e.value > 0 || (e.valueExpr !== undefined && EXPR_SUPPORT.valueExprActions.includes("Damage"))));
    // Een berekende waarde (Stap 5) geldt hier als startwaarde van X; mislukt ze, dan is het 1 (X blijft aanpasbaar).
    const dmgVal = dmgEffect ? effectValue(dmgEffect, { casterIdx: casterIdx, card: card, label: card.name || "(naamloos)", trigger: "stack" }) : null;
    const amount = dmgVal && dmgVal.ok && dmgVal.value > 0 ? dmgVal.value : (dmgEffect && !dmgEffect.valueExpr && dmgEffect.value > 0 ? dmgEffect.value : 1);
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
  // phase: "all" (2026-12-15) zet elke trigger op de stack, boven de Rest (pushRest). Zonder Rest op de stack in twee delen: "stack" vuurt de
  // Inflict-effecten (vóór de discard); "direct" vuurt de directe effecten (Draw/Gain...), aangeroepen NA de discard via de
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
          const ctx = { triggeringIdx: restingIdx, sourceRef: { playerIdx: src.ownerIdx, zone: src.zone, instanceId: src.ci.instanceId } };
          if (phase === "direct") fireDirectTriggerEffects(triggerName, "restEffects", card, src.ownerIdx, ctx);
          else fireInflictTriggerEffects(triggerName, "restEffects", card, src.ownerIdx, ctx);
          if (phase === "all") pushRestTriggers(triggerName, card, src.ownerIdx, ctx);
        });
      });
      // Hiaat 8b: aanhoudende "the next time (target) Wizard rests" (Dreamless Slumber). Een keer, in de directe fase.
      if (phase === "direct") firePlayerEvent("OnRest", restingIdx, {}, { lingeringOnly: true });
    });
  }

  // ---------- Tokens en Temporal (Hiaat 7, big bang 2026-12-05) ----------
  // Een nieuwe instantie in play (token:true): exhausted met Slumber zoals bij resolven, Temporal-tellers, OnEnterPlay.
  function putTokenIntoPlay(idx, zone, card, label){
    const p = A().players[idx];
    const ci = { instanceId: uid(), cardId: card.id, tapped: false, counters: freshCounters(), token: true };
    p[zone].push(ci);
    enterPlaySetup(ci, card);
    logAction(`✨ "${label}": token "${card.name || "(naamloos)"}" komt in play bij ${p.name} (${ZONE_LABELS[zone] || zone})`, "token");
    fireEnterPlayEffects(card, idx, { playerIdx: idx, zone: zone, instanceId: ci.instanceId }, null);
    return ci;
  }
  // Bij het in spel komen (resolven of token): Slumber (exhausted + witte teller) en Temporal (tijdtellers).
  function enterPlaySetup(ci, card){
    if (!card) return;
    if ((parseInt(card.slumber, 10) || 0) > 0) setTappedState(ci, card, true, true);
    const temporal = parseInt(card.temporal, 10) || 0;
    if (temporal > 0){ if (!ci.counters) ci.counters = freshCounters(); ci.counters.time = temporal; }
  }
  // Een token dat het spel verlaat bestaat niet meer (voorstel, open vraag).
  function removeToken(playerIdx, zone, instanceId, card){
    if (removeInstance(playerIdx, zone, instanceId)) logAction(`💨 Token "${card ? (card.name || "(naamloos)") : "?"}" verdwijnt`, "token");
  }

  // ---------- Schade-statics (Hiaat 4, big bang 2026-12-05) ----------
  // Een static van type damageDelta/damageConvert op een kaart in play (zie card-data.js voor de velden). dealtBy is
  // relatief tegenover de eigenaar van de static. sourceKind "spell" = de bron is een Incantation/Hex (geen Attack);
  // "minion" = een Attack (de damage-entry heeft een sourceRef).
  function staticDamageSources(kind){
    const out = [];
    collectStaticSources(A().players, findCard).forEach(src => {
      (Array.isArray(src.card.statics) ? src.card.statics : []).forEach(st => {
        if (!st || st.type !== kind || !staticModeMatches(st, src.ci)) return;
        if (st.condition && String(st.condition).trim()) return;
        if (st.whenExpr !== undefined && st.whenExpr !== null){
          if (!staticApplies(Object.assign({}, st, { scope: "allPlayers" }), src.ownerIdx, src.ownerIdx, staticCtx(src, A().players, findCard))) return;
        }
        out.push({ st: st, src: src });
      });
    });
    return out;
  }
  function dealtByMatches(st, ownerIdx, casterIdx){
    const by = st.dealtBy || "controller";
    if (by === "any") return true;
    if (casterIdx !== 0 && casterIdx !== 1) return false;
    return by === "opponent" ? casterIdx !== ownerIdx : casterIdx === ownerIdx;
  }
  function sourceKindMatches(st, sourceCardId, sourceRef){
    const k = st.sourceKind || "any";
    if (k === "any") return true;
    if (k === "minion") return !!sourceRef;
    const c = sourceCardId ? findCard(sourceCardId) : null;
    return !sourceRef && !!c && (c.type === "Incantation" || c.type === "Hex");
  }
  function wizardDamageStatics(d){
    let type = d.type, amount = d.amount;
    const notes = [];
    staticDamageSources("damageConvert").forEach(({ st, src }) => {
      if (!DAMAGE_TYPE_LIST.includes(st.toType)) return;
      const from = st.fromType || "any";
      if (from !== "any" && from !== type) return;
      if (!dealtByMatches(st, src.ownerIdx, d.casterIdx) || !sourceKindMatches(st, d.sourceCardId, d.sourceRef)) return;
      const to = st.to || "any";
      if (!(to === "any" || to === "wizard" || (to === "thisZone" && d.targetIdx === src.ownerIdx && PERMANENT_DAMAGE_STATKEY[src.zone] === type))) return;
      if (type !== st.toType){ notes.push(`"${src.card.name || "(naamloos)"}": ${DAMAGE_TYPE_LABELS[type] || type} wordt ${DAMAGE_TYPE_LABELS[st.toType]}`); type = st.toType; }
    });
    let delta = 0;
    staticDamageSources("damageDelta").forEach(({ st, src }) => {
      const v = parseInt(st.value, 10) || 0;
      if (!v) return;
      if (st.damageType && DAMAGE_TYPE_LIST.includes(st.damageType) && st.damageType !== type) return;
      if (!dealtByMatches(st, src.ownerIdx, d.casterIdx) || !sourceKindMatches(st, d.sourceCardId, d.sourceRef)) return;
      const to = st.to || "any";
      const ok = to === "any" || to === "wizard" || (to === "thisZone" && d.targetIdx === src.ownerIdx && PERMANENT_DAMAGE_STATKEY[src.zone] === type);
      if (!ok) return;
      delta += v;
      notes.push(`"${src.card.name || "(naamloos)"}" ${v > 0 ? "+" : ""}${v}`);
    });
    if (delta) amount = Math.max(0, amount + delta);
    if (notes.length) logAction(`🎯 Schade-statics: ${notes.join(", ")}${delta ? ` (${d.amount} -> ${amount})` : ""}`, "static");
    return { type: type, amount: amount };
  }
  function cardDamageDelta(ref, type, casterIdx){
    const ci = findInstance(ref.playerIdx, ref.zone, ref.instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    let delta = 0;
    const labels = [];
    if (!card) return { delta: 0, labels: labels };
    staticDamageSources("damageDelta").forEach(({ st, src }) => {
      const v = parseInt(st.value, 10) || 0;
      if (!v) return;
      if (st.damageType && DAMAGE_TYPE_LIST.includes(st.damageType) && st.damageType !== type) return;
      if (!dealtByMatches(st, src.ownerIdx, casterIdx)) return;
      const to = st.to || "any";
      const ok = to === "any" || to === "card" || (to === "minion" && (card.subtypes || []).includes("Minion"))
        || (to === "self" && src.ci.instanceId === ref.instanceId);
      if (!ok) return;
      delta += v;
      labels.push(`"${src.card.name || "(naamloos)"}" ${v > 0 ? "+" : ""}${v}`);
    });
    return { delta: delta, labels: labels };
  }
  // Heeft deze kaart (niet onderdrukt) een static rule met deze sleutel? (Cockroach: cannotDie)
  function cardHasRule(card, ci, key){
    if (!card || instanceSuppressed(ci)) return false;
    return (Array.isArray(card.statics) ? card.statics : []).some(st => st && st.type === "rule" && st.key === key && staticModeMatches(st, ci) && !(st.condition && String(st.condition).trim()));
  }

  // ---------- Stack-acties (Hiaat 4/7, big bang 2026-12-05) ----------
  // Een effect met een stack-actie en target stackTop (of chosen met een stack-entry als doelwit) werkt op een entry die
  // op de stack ligt. Direct uitgevoerd, zonder eigen entry.
  function stackEntryForEffect(eff, ctx){
    const st = A().stack || [];
    if (eff.target === "chosen" && ctx.targetRef && ctx.targetRef.kind === "stack"){
      return st.find(e => e && e.instanceId === ctx.targetRef.instanceId) || null;
    }
    if (eff.target === "stackTop") return st.length && !st[st.length - 1].isRest ? st[st.length - 1] : null;
    return null;
  }
  function stackEntryKind(e){
    if (e.isDamage) return "Damage";
    if (e.isInflict) return "Inflict";
    if (e.isAbility) return "Ability";
    if (e.isConsult) return "Consult";
    const c = e.cardId ? findCard(e.cardId) : null;
    return c ? (c.type || "card") : "card";
  }
  function stackEntryName(e){
    if (e.isDamage) return `${e.amount} ${DAMAGE_TYPE_LABELS[e.damageType] || e.damageType}-schade${e.sourceLabel ? ` van "${e.sourceLabel}"` : ""}`;
    if (e.isRest) return "de Rest";
    if (e.isAbility) return `${e.isTrigger ? "trigger" : "ability"} van "${e.sourceLabel || "?"}"`;
    const c = e.cardId ? findCard(e.cardId) : null;
    return c ? `"${c.name || "(naamloos)"}"` : (e.sourceLabel ? `"${e.sourceLabel}"` : "een entry");
  }
  function counterFilterMatches(filter, e){
    if (e.isRest) return false; // rusten is geen spreuk: niet te counteren of om te leiden
    const k = stackEntryKind(e);
    const isCard = !!e.cardId && !e.isDamage && !e.isInflict && !e.isAbility && !e.isConsult;
    switch (filter || "any"){
      case "any": return true;
      case "card": return isCard;
      case "IncantationOrManifestation": return isCard && (k === "Incantation" || k === "Manifestation");
      case "Ability": return k === "Ability";
      case "Damage": return k === "Damage";
      default: return isCard && k === filter;
    }
  }
  function removeStackEntry(e){
    const i = A().stack.indexOf(e);
    if (i >= 0) A().stack.splice(i, 1);
  }
  function counterStackEntry(e, label){
    removeStackEntry(e);
    if (e.isAbility){
      // Also Freeze: de kaart is exhausted zonder effect.
      if (e.sourceInstanceId && e.sourceZone) setTapped(e.casterIdx, e.sourceZone, e.sourceInstanceId, true, { source: label, silent: true, reactive: true });
      logAction(`🚫 "${label}" countert de ${stackEntryName(e)}`, "stack");
      return;
    }
    if (e.cardId && !e.isDamage && !e.isInflict && !e.isConsult){
      const ownerIdx = e.casterIdx;
      const owner = A().players[ownerIdx];
      ["casterIdx", "targetLabel", "destPlayerIdx", "destZone", "priorityWith", "targetRef", "isDiscardTrigger"].forEach(k => delete e[k]);
      e.tapped = false; e.counters = freshCounters();
      if (owner) owner.discard.push(e);
      logAction(`🚫 "${label}" countert ${stackEntryName(e)} — naar de discard${owner ? " van " + owner.name : ""}`, "stack");
      return;
    }
    logAction(`🚫 "${label}" countert ${stackEntryName(e)}`, "stack");
  }
  const STACK_ACTION_HANDLERS = {
    PreventDamage(e, label, eff, amount){
      if (!e.isDamage) return `de entry is geen schade`;
      const t = eff.preventType || "any";
      if (t !== "any" && t !== "sourceZone" && t !== e.damageType) return `de schade is geen ${DAMAGE_TYPE_LABELS[t] || t}-schade`;
      const before = Math.max(0, parseInt(e.amount, 10) || 0);
      e.amount = eff.preventAll ? 0 : Math.max(0, before - amount);
      logAction(`🛡️ "${label}" voorkomt ${before - e.amount} van de ${stackEntryName(Object.assign({}, e, { amount: before }))}`, "stack");
      return "";
    },
    ConvertDamage(e, label, eff){
      if (!e.isDamage) return `de entry is geen schade`;
      if (!DAMAGE_TYPE_LIST.includes(eff.damageType)) return "geen nieuw schadetype ingesteld";
      const was = e.damageType;
      e.damageType = eff.damageType;
      logAction(`🔀 "${label}": ${DAMAGE_TYPE_LABELS[was] || was}-schade wordt ${DAMAGE_TYPE_LABELS[eff.damageType]}-schade`, "stack");
      return "";
    },
    Counter(e, label, eff, amount, casterIdx){
      if (!counterFilterMatches(eff.counterFilter, e)) return `${stackEntryName(e)} past niet bij "${COUNTER_FILTER_LABELS[eff.counterFilter] || eff.counterFilter}"`;
      const pay = Math.max(0, parseInt(eff.counterUnlessPay, 10) || 0);
      const owner = A().players[e.casterIdx];
      if (pay > 0 && owner && (parseInt(owner.counters.actions, 10) || 0) >= pay){
        // Voorstel (open vraag): de eigenaar betaalt automatisch als hij kan.
        owner.counters.actions -= pay;
        logAction(`💰 ${owner.name} betaalt ${pay} Action(s): ${stackEntryName(e)} wordt niet gecounterd door "${label}"`, "stack");
        return "";
      }
      counterStackEntry(e, label);
      return "";
    },
    Redirect(e, label){
      if (e.isDamage || e.isInflict){
        const to = otherPlayerIdx(e.targetIdx);
        e.targetIdx = to; e.priorityWith = to;
        logAction(`↪️ "${label}": ${stackEntryName(e)} gaat nu naar ${A().players[to].name}`, "stack");
        return "";
      }
      if (e.targetRef && e.targetRef.kind === "zone"){
        e.targetRef.playerIdx = otherPlayerIdx(e.targetRef.playerIdx);
        logAction(`↪️ "${label}": het doelwit van ${stackEntryName(e)} is nu ${A().players[e.targetRef.playerIdx].name}`, "stack");
        return "";
      }
      return "het doelwit van deze entry kan (nog) niet automatisch gewijzigd worden — pas het met de hand aan";
    },
    CopySpell(e, label, eff, amount, casterIdx){
      const c = e.cardId ? findCard(e.cardId) : null;
      if (!c || e.isDamage || e.isAbility || e.isInflict || e.isConsult || !(c.type === "Hex" || c.type === "Incantation")) return "de entry is geen Hex of Incantation";
      logAction(`🪞 "${label}" wordt een kopie van "${c.name || "(naamloos)"}"`, "stack");
      fireOnResolveEffects(c, casterIdx, e.targetRef || null, null);
      return "";
    }
  };
  function fireStackActionEffects(triggerName, settingKey, effs, card, ownerIdx, ctx){
    if (!A() || !A().settings[settingKey]) return;
    const label = card.name || "(naamloos)";
    effs.forEach(eff => {
      const skip = (why) => logAction(`⚠️ "${label}": ${eff.action} niet toegepast — ${why}`, "stack-skip");
      const vctx = { casterIdx: ownerIdx, card: card, label: label, trigger: triggerName, sourceRef: ctx.sourceRef, targetRef: ctx.targetRef, triggeringIdx: ctx.triggeringIdx, event: ctx.event };
      if (!effectActive(eff, vctx).active) return;
      const ev = effectValue(eff, vctx);
      if (!ev.ok) return;
      const e = stackEntryForEffect(eff, ctx);
      if (!e) return skip("er ligt geen (gekozen) entry op de stack");
      const why = STACK_ACTION_HANDLERS[eff.action](e, label, eff, Math.max(0, ev.value), ownerIdx);
      if (why) skip(why);
    });
  }
  function isStackEffect(e, ctx){
    if (!e || !STACK_ACTION_LIST.includes(e.action)) return false;
    if (e.target === "stackTop") return true;
    return e.target === "chosen" && !!(ctx && ctx.targetRef && ctx.targetRef.kind === "stack");
  }

  // ---------- Meervoudige doelwitten (Hiaat 6, big bang 2026-12-05) ----------
  // Een trigger-effect met target eachWizard/nemesis/allInPlay/allOpponentInPlay/allOwnInPlay wordt uitgesplitst in een
  // kopie per doelwit: eachWizard -> controller + opponent; nemesis -> opponent (1-tegen-1); de massa-doelwitten -> een
  // kopie met target "chosen" per kaart in play (ctx.mass), zodat targetFilter, de zone-regel van Damage en alle kaart-
  // acties hergebruikt worden. Bij Damage met een schadetype tellen enkel de kaarten in de zone van dat type. De gewone
  // effecten van de kaart vuren eerst, daarna de uitgesplitste, in de volgorde van de kaart.
  // Auteur 2026-12-06 (fase 1.2): de bronkaart zelf telt niet mee ("deal 1 to all Minions" raakt de bron niet).
  // allInChosenZone (fase 1.2): enkel de zone van het gekozen doelwit (een zone, of de zone van een gekozen kaart).
  function massTargetRefs(eff, ownerIdx, sourceRef, chosenRef){
    const other = otherPlayerIdx(ownerIdx);
    if (eff.target === "allInChosenZone"){
      if (!chosenRef || !A().players[chosenRef.playerIdx] || !IN_PLAY_ZONES.includes(chosenRef.zone)) return [];
      return (A().players[chosenRef.playerIdx][chosenRef.zone] || []).filter(ci => !(sourceRef && ci.instanceId === sourceRef.instanceId))
        .map(ci => ({ kind: "card", playerIdx: chosenRef.playerIdx, zone: chosenRef.zone, instanceId: ci.instanceId }));
    }
    const players = eff.target === "allOwnInPlay" ? [ownerIdx] : eff.target === "allOpponentInPlay" ? [other] : [ownerIdx, other];
    const zones = (eff.action === "Damage" && DAMAGE_TYPE_LIST.includes(eff.damageType))
      ? IN_PLAY_ZONES.filter(z => PERMANENT_DAMAGE_STATKEY[z] === eff.damageType) : IN_PLAY_ZONES;
    const refs = [];
    players.forEach(pi => {
      const p = A().players[pi];
      if (!p) return;
      zones.forEach(z => (p[z] || []).forEach(ci => {
        if (sourceRef && ci.instanceId === sourceRef.instanceId) return;
        refs.push({ kind: "card", playerIdx: pi, zone: z, instanceId: ci.instanceId });
      }));
    });
    return refs;
  }
  // Modi (Hiaat 7): effecten met een `mode` vuren enkel als de kaart die modus kreeg (bij het casten gekozen; voor een kaart
  // in play staat ze op de instantie, ci.chosenMode). Zonder gekozen modus vuren ze niet.
  function modeView(card, mode, sourceRef){
    const effs = Array.isArray(card && card.effects) ? card.effects : [];
    if (!card || card.modeResolved || !effs.some(e => e && e.mode)) return card;
    let m = mode;
    if (!m && sourceRef){ const sci = findInstance(sourceRef.playerIdx, sourceRef.zone, sourceRef.instanceId); if (sci) m = sci.chosenMode; }
    return Object.assign({}, card, { modeResolved: true, effects: effs.filter(e => !e || !e.mode || e.mode === m) });
  }
  function expandMultiTargets(triggerName, card, ownerIdx, ctx, targetRef){
    card = modeView(card, ctx && ctx.mode, ctx && ctx.sourceRef);
    const effects = Array.isArray(card && card.effects) ? card.effects : [];
    const multi = effects.filter(e => e && e.kind === "trigger" && e.trigger === triggerName && MULTI_TARGET_LIST.includes(e.target));
    if (!multi.length || ownerIdx === null || ownerIdx === undefined || !A()) return [{ card: card, ctx: ctx, targetRef: targetRef }];
    const out = [{ card: Object.assign({}, card, { effects: effects.filter(e => !multi.includes(e)) }), ctx: ctx, targetRef: targetRef }];
    const one = (e, patch) => Object.assign({}, card, { effects: [Object.assign({}, e, patch)] });
    multi.forEach(e => {
      if (e.target === "eachWizard"){
        out.push({ card: one(e, { target: "controller" }), ctx: ctx, targetRef: targetRef });
        out.push({ card: one(e, { target: "opponent" }), ctx: ctx, targetRef: targetRef });
      } else if (e.target === "nemesis"){
        out.push({ card: one(e, { target: "opponent" }), ctx: ctx, targetRef: targetRef });
      } else {
        const refs = massTargetRefs(e, ownerIdx, ctx && ctx.sourceRef, (ctx && ctx.targetRef) || targetRef || null);
        if (!refs.length && (e.action === "Damage" || CARD_ACTION_HANDLERS[e.action] || DIRECT_ACTION_HANDLERS[e.action])){
          logAction(`⏭ "${card.name || "(naamloos)"}": ${triggerName}-${e.action} — geen kaarten in play om te raken`, "card-skip");
        }
        refs.forEach(r => out.push({ card: one(e, { target: "chosen" }), ctx: Object.assign({}, ctx || {}, { targetRef: r, mass: true }), targetRef: r }));
      }
    });
    return out;
  }
  {
    const rawDirect = fireDirectTriggerEffects, rawDamage = fireDamageTriggerEffects, rawInflict = fireInflictTriggerEffects;
    fireDirectTriggerEffects = function(triggerName, settingKey, card, ownerIdx, ctx){
      ctx = ctx || {};
      const effs = Array.isArray(card && card.effects) ? card.effects : [];
      const stackEffs = effs.filter(e => e && e.kind === "trigger" && e.trigger === triggerName && isStackEffect(e, ctx));
      if (stackEffs.length){
        card = Object.assign({}, card, { effects: effs.filter(e => !stackEffs.includes(e)) });
        fireStackActionEffects(triggerName, settingKey, stackEffs, card, ownerIdx, ctx);
      }
      expandMultiTargets(triggerName, card, ownerIdx, ctx, ctx.targetRef).forEach(x => rawDirect(triggerName, settingKey, x.card, ownerIdx, x.ctx));
    };
    fireDamageTriggerEffects = function(triggerName, settingKey, card, casterIdx, targetRef, ctx){
      expandMultiTargets(triggerName, card, casterIdx, ctx || {}, targetRef).forEach(x => rawDamage(triggerName, settingKey, x.card, casterIdx, x.targetRef, x.ctx));
    };
    fireInflictTriggerEffects = function(triggerName, settingKey, card, casterIdx, ctx){
      expandMultiTargets(triggerName, card, casterIdx, ctx || {}, (ctx || {}).targetRef).forEach(x => rawInflict(triggerName, settingKey, x.card, casterIdx, x.ctx));
    };
  }

  // ==========================================================================================
  // BEURTVERLOOP (ROADMAP 2.4, 2026-12-06): verhuisd uit arena.html, zodat de regels zonder browser testbaar zijn en een AI
  // of simulator ze kan gebruiken. Gedrag ongewijzigd. Wie handelt komt mee als actingIdx (null = geen restrictie, solo);
  // de UI (meldingen, keuzevensters, multiplayer-doorsturen) blijft in arena.html, in dunne wrappers met de oude namen.
  // ==========================================================================================
  function staticsOn(){ ensureArenaSettings(); return !A() || !A().settings || A().settings.staticEffects !== false; }
  function staticFind(cardId){ return staticsOn() ? findCard(cardId) : null; }
  function effStat(playerIdx, key){ return effectiveStat(A().players, playerIdx, key, staticFind); }
  function handLimitOf(playerIdx){ return effectiveLimit(A().players, playerIdx, "handSize", effStat(playerIdx, "mind"), staticFind); }

  function checkCast(casterIdx, ci){
    const arena = A();
    ensureArenaSettings();
    const card = findCard(ci.cardId);
    return checkCastLegality(
      { settings: arena.settings, stack: arena.stack, turn: arena.turn, players: arena.players, lingering: arena.lingering, findCardFn: staticFind },
      casterIdx,
      card
    );
  }

  function castTargetRef(card, targetInfo, destPlayerIdxForZone, destZone){
    const isManifestation = card && card.type === "Manifestation";
    // Big bang (stack-acties): gesleept op een entry op de stack -> die entry is het doelwit.
    if (targetInfo && targetInfo.onStack && targetInfo.stackInstanceId) return { kind: "stack", instanceId: targetInfo.stackInstanceId };
    return (targetInfo && targetInfo.instanceId && !targetInfo.onStack && targetInfo.playerIdx !== null)
      ? { kind: "card", playerIdx: targetInfo.playerIdx, zone: targetInfo.zone, instanceId: targetInfo.instanceId }
      : ((!isManifestation && destZone && destPlayerIdxForZone !== null) ? { kind: "zone", playerIdx: destPlayerIdxForZone, zone: destZone } : null);
  }

  function castFromZone(actingIdx, playerIdx, zone, instanceId, destPlayerIdxForZone, destZone, targetInfo){
    const arena = A();
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx) return refuse("Cast niet toegestaan", "Je kan enkel je eigen kaarten spelen.");
    // Big bang (Hiaat 7, modi): een kaart met effecten/statics met een `mode` moet een gekozen modus meekrijgen. De UI
    // vraagt dat vooraf; zonder modus weigert de engine en geeft ze de mogelijke modi terug (bot, legalActions).
    {
      const mci = findInstance(playerIdx, zone, instanceId);
      const mcard = mci ? findCard(mci.cardId) : null;
      const modes = castModesOf(mcard);
      if (modes.length > 1 && !(targetInfo && targetInfo.mode)) return Object.assign(refuse("Kies een modus", `"${mcard.name || "(naamloos)"}" heeft meerdere modi.`), { chooseMode: modes });
    }
    // 2026-12-15: de engine controleert ALLES zelf (vroeger deed enkel de sleep-code van de arena dat): eigen kaart, uit de
    // hand, beurt/priority/kosten (checkCast), doelwit en zone. Zo telt het ook voor een commando van de gast.
    if (rulesOn()){
      const castCi = findInstance(playerIdx, zone, instanceId);
      const castCard = castCi ? findCard(castCi.cardId) : null;
      if (!castCi) return { ok: false };
      if (zone !== "hand") return refuse("Cast niet toegestaan", "Je kan enkel kaarten uit je hand casten.");
      if (castCard && (castCard.type === "Destiny" || castCard.type === "Wizard")) return refuse("Cast niet toegestaan", `Een ${castCard.type} kan je niet casten.`);
      const legal = checkCast(playerIdx, castCi);
      if (!legal.ok) return refuse("Cast niet toegestaan", legal.reason);
      if (castCard){
        const ref = castTargetRef(castCard, targetInfo, destPlayerIdxForZone, destZone);
        if (castNeedsTarget(castCard) && !ref) return refuse("Kies een doelwit", `"${castCard.name || "(naamloos)"}" heeft een doelwit nodig: sleep ze op een kaart, een zone of iets op de stack.`);
        // Expressietaal Stap 7a (besluit V1): het gekozen doelwit moet aan de doelwit-filters van de kaart voldoen.
        const chk = checkCastTargetFilters(castCard, ref, { players: arena.players, controllerIdx: playerIdx, findCardFn: findCard, sourceCard: castCard });
        if (!chk.ok) return refuse("Ongeldig doelwit", `"${castCard.name || "(naamloos)"}": ${chk.reason}`);
        if (castCard.type === "Manifestation"){
          const land = manifestationLanding(playerIdx, castCard, destPlayerIdxForZone, destZone, targetInfo);
          if (!land.ok) return land;
          if (manifestationPicksTarget(castCard, targetInfo)) targetInfo = Object.assign({}, targetInfo, { landZone: land.zone });
          else { destPlayerIdxForZone = playerIdx; destZone = land.zone; }
        }
      }
    }
    const removedCi = removeInstance(playerIdx, zone, instanceId);
    if (!removedCi) return { ok: false };
    castCardToStack(playerIdx, removedCi, destPlayerIdxForZone, destZone, targetInfo);
    return { ok: true };
  }

  // Heeft deze kaart bij het casten een doelwit nodig? (Een Manifestation niet: die mag ook zonder doelwit in play komen.)
  function castNeedsTarget(card){
    return card.type !== "Manifestation" && (card.effects || []).some(e => e && e.kind !== "activated" && e.trigger !== "OnDiscard" && ["chosen", "opponentZone", "allInChosenZone"].includes(e.target));
  }
  // Een Manifestation met een OnResolve/OnEnterPlay-effect op "chosen" (Public Debate) die op een KAART gesleept wordt: die kaart is
  // haar doelwit, niet haar bestemming.
  function manifestationPicksTarget(card, targetInfo){
    return !!(card && card.type === "Manifestation" && targetInfo && targetInfo.instanceId && !targetInfo.onStack && targetInfo.playerIdx !== null && targetInfo.playerIdx !== undefined
      && (card.effects || []).some(e => e && e.kind === "trigger" && CHOSEN_TRIGGERS.includes(e.trigger) && e.target === "chosen"));
  }
  // Moet de speler nog een zone kiezen voor deze cast? Geeft de mogelijke zones, of null. De UI vraagt dit voor ze de cast doorstuurt.
  function castZoneChoice(playerIdx, zone, instanceId, destPlayerIdx, destZone, targetInfo){
    const ci = findInstance(playerIdx, zone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!card || card.type !== "Manifestation" || !rulesOn() || !checkCast(playerIdx, ci).ok) return null;
    return manifestationLanding(playerIdx, card, destPlayerIdx, destZone, targetInfo).chooseZone || null;
  }
  // In welke eigen zone landt deze Manifestation? Zoneregel (auteur 2026-12-15): enkel een zone waarvoor ze een stat heeft (0 telt).
  // Met een doelwit-kaart: de zone van die kolom als dat mag. Past er maar één zone, dan die. Anders weigeren met
  // chooseZone (de mogelijke zones), zodat de UI kan vragen; het antwoord komt terug als targetInfo.landZone of destZone.
  function manifestationLanding(casterIdx, card, destPlayerIdx, destZone, targetInfo){
    const fits = zonesForCard(card);
    if (!fits.length) return refuse("Geen geldige zone", checkZoneForCard(card, destZone).reason);
    const picks = manifestationPicksTarget(card, targetInfo);
    const wanted = (targetInfo && targetInfo.landZone) || destZone;
    if (!picks && destZone && destPlayerIdx !== null && destPlayerIdx !== undefined && destPlayerIdx !== casterIdx){
      return refuse("Zone niet toegestaan", "Je speelt een Manifestation altijd in je eigen zones.");
    }
    if (wanted && fits.includes(wanted)) return { ok: true, zone: wanted };
    if (wanted && (!picks || (targetInfo && targetInfo.landZone))) return refuse("Zone niet toegestaan", checkZoneForCard(card, wanted).reason);
    if (fits.length === 1) return { ok: true, zone: fits[0] };
    return Object.assign(refuse("Kies een zone", `In welke zone komt "${card.name || "(naamloos)"}"?`), { chooseZone: fits });
  }

  function castCardToStack(casterIdx, ci, destPlayerIdxForZone, destZone, targetInfo){
    const arena = A();
    const card = findCard(ci.cardId);
    const isManifestation = card && card.type === "Manifestation";

    // Kost betalen bij casten: Actions/Spite (actionCost/spiteCost op de
    // kaart) worden afgetrokken op het moment van casten (vóór de kaart op
    // de stack komt), niet pas bij Resolve — zo staat de kost meteen vast
    // en telt ze mee voor eventuele volgende casts terwijl deze kaart nog
    // op de stack wacht. Enkel kaarttypes met een kost (cfr. TYPE_CONFIG:
    // Manifestation/Incantation/Hex/Burden) betalen. Is arena.settings.
    // autoPayCost uitgeschakeld (tandwiel-menu), dan gebeurt er hier niets
    // — handig om dit specifieke stukje automatisering geïsoleerd te
    // kunnen testen (of net uit te zetten om iets anders te testen).
    ensureArenaSettings();
    const castReadied = []; // Fase D (OnReady): kaarten die door de Slumber-tikken van deze cast ready werden
    const castTicked = []; // Big bang: kaarten die een tijdteller verloren (OnTimeCounterRemoved)
    let castActions = 0; // Hiaat 3 (OnActionTaken): aantal acties dat het casten kostte
    if (arena.settings.autoPayCost && castPaysCost(card)){
      const casterPlayer = arena.players[casterIdx];
      // Sinds 2026-11-25 via de gedeelde spendResources (game-mechanics.js), dezelfde plek als payCosts en
      // spendAction: elke besteedde actie (actionCost) tikt hier ook Slumber af/readiet kaarten.
      // Hiaat 8c: kostverlagingen (Wizard Staff, ...) eerst; die zijn daarna op.
      const castCost = consumeCostReductions(casterIdx, card);
      castActions = castCost.action;
      const spent = spendResources(casterPlayer, castCost.spite, castActions, holdCanReady);
      spent.readied.forEach(x => castReadied.push(x));
      (spent.ticked || []).forEach(x => castTicked.push(x));
      if (spent.parts.length){
        logAction(`💸 ${casterPlayer.name} betaalt ${spent.parts.join(" ")} om "${card.name || "(naamloos)"}" te casten` +
          (spent.tickedCount || spent.readiedCount ? ` (${spent.tickedCount} tijdteller(s) verwerkt, ${spent.readiedCount} kaart(en) ready)` : ""), "pay-cost");
      }
    }

    // Elke cardplay verhoogt de Spite van de TEGENSTANDER van de caster met
    // één, meteen op het moment dat de kaart op de stack gaat (niet pas bij
    // Resolve). Zelfde opt-out als de kost-betaling hierboven (tandwiel-menu,
    // punt 3 — autoPayCost), aangezien dit dezelfde soort automatische
    // tellerwijziging bij het casten is.
    if (arena.settings.autoPayCost){
      const opponentIdx = otherPlayerIdx(casterIdx);
      const opponentPlayer = arena.players[opponentIdx];
      opponentPlayer.counters.spite = (opponentPlayer.counters.spite || 0) + 1;
      logAction(`🔥 ${opponentPlayer.name} krijgt +1 Spite door het casten van "${card ? (card.name || "(naamloos)") : "(verwijderde kaart)"}" (door ${arena.players[casterIdx].name})`, "spite-gain");
      firePlayerEvent("OnSpiteGained", opponentIdx, { amount: 1 });
    }

    let resolveDestPlayerIdx, resolveDestZone;
    // Hiaat 8d (auteur: Public Debate kiest haar doelwit bij het casten): een Manifestation met een OnResolve-effect op
    // "chosen", gesleept op een kaart van een ANDERE speler, landt in de zone van dezelfde kolom bij de CASTER zelf;
    // de kaart waarop ze gesleept werd is haar doelwit.
    // (2026-12-15: past de kaart niet in die kolom, dan staat de gekozen zone in targetInfo.landZone; zie manifestationLanding.)
    const landZone = (targetInfo && targetInfo.landZone) || null;
    const manifTargetsCard = manifestationPicksTarget(card, targetInfo) && (landZone || targetInfo.playerIdx !== casterIdx);
    if (manifTargetsCard && destZone){
      resolveDestPlayerIdx = casterIdx;
      resolveDestZone = landZone || destZone;
    } else if (isManifestation && destZone && destPlayerIdxForZone !== null){
      resolveDestPlayerIdx = destPlayerIdxForZone;
      resolveDestZone = destZone;
    } else {
      resolveDestPlayerIdx = casterIdx;
      resolveDestZone = "discard";
    }

    let targetLabel;
    if (targetInfo && targetInfo.cardId){
      const targetCard = findCard(targetInfo.cardId);
      const targetName = targetCard ? (targetCard.name || "(naamloos)") : "(kaart)";
      if (targetInfo.onStack){
        const stackCasterName = (targetInfo.stackCasterIdx !== undefined && arena.players[targetInfo.stackCasterIdx]) ? arena.players[targetInfo.stackCasterIdx].name : "?";
        targetLabel = `${targetName} (op de stack, door ${stackCasterName})`;
      } else {
        const ownerName = (targetInfo.playerIdx !== null && arena.players[targetInfo.playerIdx]) ? arena.players[targetInfo.playerIdx].name : "?";
        targetLabel = `${targetName} (${ownerName})`;
      }
    } else if (destZone){
      const ownerName = (destPlayerIdxForZone !== null && arena.players[destPlayerIdxForZone]) ? arena.players[destPlayerIdxForZone].name : "?";
      targetLabel = `${ZONE_LABELS[destZone] || destZone} (${ownerName})`;
    } else {
      targetLabel = "(geen specifiek doel)";
    }

    ci.tapped = false;
    ci.counters = freshCounters();
    ci.casterIdx = casterIdx;
    ci.targetLabel = targetLabel;
    ci.destPlayerIdx = resolveDestPlayerIdx;
    ci.destZone = resolveDestZone;
    // Doelwit zoals gekozen bij het casten (sleepbestemming), voor OnResolve-
    // effecten met target "chosen": een specifieke kaart in play, of anders een
    // In Play-zone van een speler. Bij een Manifestation is de zone haar eigen
    // bestemming en dus geen doelwit.
    ci.targetRef = castTargetRef(card, targetInfo, destPlayerIdxForZone, destZone);
    if (targetInfo && targetInfo.mode) ci.chosenMode = targetInfo.mode; else delete ci.chosenMode;
    // Bij het casten krijgt eerst de TEGENSTANDER van de caster de kans om
    // te reageren (Resolve te klikken, of zelf iets bovenop te casten).
    ci.priorityWith = otherPlayerIdx(casterIdx);

    arena.stack.push(ci);
    if (typeof statsAdd === "function") statsAdd(arena, "casts", casterIdx); // ROADMAP 2.3
    const casterName = arena.players[casterIdx].name;
    const cardName = card ? (card.name || "(naamloos)") : "(naamloos)";
    logAction(`🌀 ${casterName} cast "${cardName}" → ${targetLabel}`, "cast");
    // OnPlayed: de gecaste kaart zelf, op het moment van casten (niet pas bij Resolve).
    fireOnPlayedEffects(card, casterIdx);
    // Expressietaal Stap 7b: andere kaarten (in play, of een Burden in de hand) reageren op het spelen (OnCardPlayed).
    fireCardPlayedEffects(card, casterIdx, ci.instanceId);
    // Fase D: OnReady voor kaarten die door de Slumber-tikken van deze cast ready werden (na OnPlayed).
    reactiveBlock(() => emitReadiedEvents(casterIdx, castReadied, castTicked));
    // Hiaat 3: OnActionTaken, een keer per actie die het casten kostte.
    fireActionsTaken(casterIdx, castActions);
    saveArena();
    renderArenaBoard();
  }

  function resolveStackTop(actingIdx, playerIdx){
    const arena = A();
    if (!arena || !arena.stack || arena.stack.length === 0) return;
    // Enkel de speler die deze client bedient mag voor zichzelf Resolve klikken (2026-11-25; voorheen enkel via de
    // disabled-vlag van de knop, terwijl takeStack*/activate* dit wel controleerden).
    const ownedResolver = actingIdx;
    if (ownedResolver !== null && ownedResolver !== playerIdx) return;
    const entry = arena.stack[arena.stack.length - 1];
    if (entry.isInflict) return; // Inflict-entries lopen via takeStackInflict(), niet via Resolve
    if (entry.isDamage) return; // damage-entries lopen via takeStackDamage(), niet via Resolve
    if (entry.isConsult) return; // consult-entries lopen via de viewer (resolveConsult), niet via Resolve
    if (entry.priorityWith !== playerIdx) return;
    if (entry.isRest || entry.isTrigger){
      // Rest en rest-triggers: past de tegenstander, dan gaat het meteen door (wie rust, vroeg het zelf al).
      logAction(`✅ ${arena.players[playerIdx].name} reageert niet op ${stackEntryName(entry)}`, "resolve-pass");
      arena.stack.pop();
      if (entry.isRest) resolveRest(entry); else resolveRestTrigger(entry);
      saveArena();
      renderArenaBoard();
      return;
    }
    if (entry.isAbility){
      // Activated ability (Stap 7): zelfde priority-flow als een gecaste kaart; bij Resolve door de
      // eigenaar wordt het effect uitgevoerd. De bron-kaart hoeft er niet meer te zijn.
      const abilityLabel = entry.sourceLabel || "(naamloos)";
      if (playerIdx !== entry.casterIdx){
        entry.priorityWith = entry.casterIdx;
        logAction(`✅ ${arena.players[playerIdx].name} resolvet niets tegen de ability van "${abilityLabel}" — priority naar ${arena.players[entry.casterIdx].name}`, "resolve-pass");
        saveArena();
        renderArenaBoard();
        return;
      }
      arena.stack.pop();
      resolveAbilityEntry(entry);
      saveArena();
      renderArenaBoard();
      return;
    }
    const card = findCard(entry.cardId);
    const cardName = card ? (card.name || "(naamloos)") : "(naamloos)";
    if (playerIdx !== entry.casterIdx){
      entry.priorityWith = entry.casterIdx;
      logAction(`✅ ${arena.players[playerIdx].name} resolvet niets tegen "${cardName}" — priority naar ${arena.players[entry.casterIdx].name}`, "resolve-pass");
      saveArena();
      renderArenaBoard();
      return;
    }
    arena.stack.pop();
    entry.tapped = false;
    entry.counters = freshCounters();
    const destPlayer = arena.players[entry.destPlayerIdx];
    const destZoneKey = entry.destZone;
    const casterIdxForFx = entry.casterIdx, targetRefForFx = entry.targetRef || null, wasDiscardTrigger = !!entry.isDiscardTrigger;
    const destIdxForFx = entry.destPlayerIdx;
    delete entry.casterIdx; delete entry.targetLabel; delete entry.destPlayerIdx; delete entry.destZone; delete entry.priorityWith; delete entry.targetRef; delete entry.isDiscardTrigger;
    destPlayer[destZoneKey].push(entry);
    logAction(`✨ "${cardName}" resolvet → ${ZONE_LABELS[destZoneKey] || destZoneKey} (${destPlayer.name})`, "resolve");
    // Summoning sickness (Stap 9a-bis): een kaart met Slumber > 0 komt EXHAUSTED in spel, met de witte
    // teller meteen op haar Slumber-waarde (via setTappedState, zoals de Exhaust-knop). Slumber 0 = ready.
    // Enkel deze automatische bron (besluit 2): handmatig slepen en de pre-game Destiny-plaatsing niet.
    // Zolang de kaart exhausted is kan ze een ExhaustSelf-cost niet betalen (canPayCosts).
    if (card && isInPlayZone(destZoneKey) && (parseInt(card.slumber, 10) || 0) > 0){
      setTappedState(entry, card, true, true);
      logAction(`😴 "${cardName}" komt exhausted in spel (Slumber ${parseInt(card.slumber, 10)})`, "summoning-sickness");
    }
    // Waar de bronkaart nu ligt (enkel in play), voor kaart-effecten met target "self" (Stap 9b).
    const sourceRefForFx = isInPlayZone(destZoneKey) ? { playerIdx: destIdxForFx, zone: destZoneKey, instanceId: entry.instanceId } : null;
    // Big bang (Hiaat 7, Temporal): tijdtellers bij het in spel komen.
    if (card && isInPlayZone(destZoneKey) && (parseInt(card.temporal, 10) || 0) > 0){
      entry.counters.time = parseInt(card.temporal, 10);
      logAction(`⏳ "${cardName}" komt in spel met ${entry.counters.time} tijdteller(s) (Temporal)`, "temporal");
    }
    fireOnResolveEffects(card, casterIdxForFx, targetRefForFx, sourceRefForFx, entry.chosenMode || null);
    // OnEnterPlay (Stap 8): enkel als de kaart naar een in-play zone resolvet (automatische bron).
    if (sourceRefForFx) fireEnterPlayEffects(card, destIdxForFx, sourceRefForFx, targetRefForFx);
    // Een Burden die via END TURN op de stack kwam is nu effectief gediscard.
    if (wasDiscardTrigger) fireOnDiscardEffects(card, casterIdxForFx);
    saveArena();
    renderArenaBoard();
  }

  function toggleReady(actingIdx, seatIdx){
    const arena = A();
    if (!arena || !arena.readyCheck) return;
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== seatIdx) return; // niet je eigen vak
    // Destinies liggen in play bij het begin van een duel (Spelregels §7); na de start kan het niet meer. Een Destiny zonder stats kan
    // nergens liggen en houdt niemand tegen.
    if (!arena.readyCheck.ready[seatIdx] && rulesOn()){
      const left = arena.players[seatIdx].hand.map(ci => findCard(ci.cardId)).filter(c => c && c.type === "Destiny" && zonesForCard(c).length);
      if (left.length) return refuse("Leg eerst je Destinies", `Sleep eerst in een van je zones: ${left.map(c => c.name || "(naamloos)").join(", ")}.`);
    }
    arena.readyCheck.ready[seatIdx] = !arena.readyCheck.ready[seatIdx];
    const p = arena.players[seatIdx];
    logAction(`${p ? p.name : "Speler"} is nu ${arena.readyCheck.ready[seatIdx] ? "Ready" : "aan het voorbereiden"}.`, "misc");
    if (arena.readyCheck.ready[0] && arena.readyCheck.ready[1]){
      const starterIdx = arena.readyCheck.starterIdx;
      delete arena.readyCheck;
      startPlayerTurn(starterIdx); // roept zelf al saveArena()+renderArenaBoard() aan
      return;
    }
    saveArena();
    renderArenaBoard();
  }

  function startPlayerTurn(playerIdx){
    const arena = A();
    arena.turn = playerIdx;
    // Beurtteller (ROADMAP 2.2/2.3, 2026-12-06): elke beurt van eender welke speler telt.
    arena.turnCount = (arena.turnCount || 0) + 1;
    if (typeof statsBeginTurn === "function") statsBeginTurn(arena, playerIdx); // ROADMAP 2.3, vóór het trekken
    // Hiaat 8a: "until your next turn" van deze speler is voorbij.
    expireLingering("untilYourNextTurn", playerIdx);
    const p = arena.players[playerIdx];
    const drawn = drawCards(playerIdx, 5);
    logAction(`▶️ Beurt ${arena.turnCount}: ${p.name} begint — ${drawn} kaart(en) getrokken`, "turn-start");
    // Niet (volledig) kunnen trekken is GEEN verlies (auteur 2026-12-06): je verliest enkel als schade kaarten moet banishen
    // en er geen meer zijn (overflow in banishForWizardDamage; de engine zet dan arena.gameOver).
    // StartOfTurn NA het trekken van de 5 kaarten (Effecten-spec besluit 3).
    fireTurnTriggers("StartOfTurn", playerIdx);
    saveArena();
    renderArenaBoard();
  }

  // Discarden tot de hand-limiet (de eerste kaarten blijven). Burdens gaan op de stack, daarna de OnDiscard-effecten van de rechtstreeks
  // gediscarde kaarten (Burdens op de stack vuren pas bij hun Resolve).
  function discardToLimit(playerIdx){
    const p = A().players[playerIdx], keep = handLimitOf(playerIdx);
    if (p.hand.length <= keep) return 0;
    const toDiscard = p.hand.slice(keep);
    p.hand = p.hand.slice(0, keep);
    discardCardsWithTriggers(playerIdx, toDiscard);
    return toDiscard.length;
  }
  // Het echte einde van de beurt: wat "dit beurt" duurde vervalt, EndOfTurn vuurt, en de ander begint.
  function closeTurn(playerIdx){
    const arena = A();
    // Hiaat 8c (auteur): ongebruikte kostverlagingen van deze speler vervallen op het einde van zijn beurt.
    expireLingering("endOfYourTurn", playerIdx);
    logAction(`⏭️ ${arena.players[playerIdx].name} beëindigt de beurt`, "turn-end");
    // EndOfTurn vlak voor de beurtwissel (Effecten-spec vraag 3): een hier getrokken kaart blijft in de hand. Vuurt ook zonder turnRedux.
    fireTurnTriggers("EndOfTurn", playerIdx);
    if (typeof statsEndTurn === "function") statsEndTurn(arena); // ROADMAP 2.3: stand aan het einde van de beurt
    saveArena();
    startPlayerTurn(otherPlayerIdx(playerIdx));
  }
  // Zonder stack (Resolve-knoppen uit, of zonder turnRedux): alles in een keer.
  function endPlayerTurn(playerIdx, afterDiscard){
    const arena = A();
    if (!arena || arena.turn !== playerIdx) return;
    const n = discardToLimit(playerIdx);
    if (n) logAction(`🗑️ ${arena.players[playerIdx].name} discardt ${n} kaart(en) tot de hand-limiet`, "turn-end");
    if (typeof afterDiscard === "function") afterDiscard();
    closeTurn(playerIdx);
  }

  // ---------- Rest op de stack (auteur 2026-12-15) ----------
  // Rusten is een entry onderaan de stack. Erboven komen, in deze volgorde: de triggers "whenever a Wizard rests", en de Burdens die door de
  // hand-limiet gediscard worden (die handel je dus eerst af). Pas als de Rest zelf resolvet, krijgt de speler zijn schild en Actions, zakt
  // zijn Spite, en eindigt de beurt. Zo is alles van deze beurt voorbij voor de ander begint, en kan die nog reageren met een Hex.
  // Entry: { isAbility, isRest, casterIdx, shieldKey, priorityWith }; als isAbility loopt ze overal mee als "geen kaart, geen schade".
  function pushRest(playerIdx, shieldKey){
    const p = A().players[playerIdx], name = { bodyShield: "Body", mindShield: "Mind", soulShield: "Soul" }[shieldKey] || shieldKey;
    A().stack.push({ instanceId: uid(), isAbility: true, isRest: true, sourceLabel: "Rest", effectText: `+1 ${name}-schild, nieuwe Actions, einde van de beurt`,
      casterIdx: playerIdx, shieldKey, priorityWith: otherPlayerIdx(playerIdx) });
    logAction(`😴 ${p.name} gaat rusten (${name}-schild)`, "rest");
    fireRestTriggers(playerIdx, "all");
    const n = discardToLimit(playerIdx);
    if (n) logAction(`🗑️ ${p.name} discardt ${n} kaart(en) tot de hand-limiet`, "turn-end");
    // Aanhoudend "the next time target Wizard rests" (Dreamless Slumber, Frantic Nightmare): meteen, na de discard.
    if (A().settings.restEffects) reactiveBlock(() => firePlayerEvent("OnRest", playerIdx, {}, { lingeringOnly: true }));
    saveArena();
    renderArenaBoard();
  }
  function resolveRest(entry){
    restPlayer(entry.casterIdx, entry.shieldKey);
    if (A().turn === entry.casterIdx) closeTurn(entry.casterIdx);
  }
  // Een rest-trigger als eigen entry: { isAbility, isTrigger, effect, run: { trigger, sourceRef, restingIdx } }. (Inflict had al een eigen entry.)
  function pushRestTriggers(triggerName, card, ownerIdx, ctx){
    const said = (String(card.gameText || "").split(/[\n.]/).find(x => /\brests?\b/i.test(x)) || "").trim(); // de zin op de kaart, zoals de speler hem kent
    getEffectiveEffects(card).filter(e => e.kind === "trigger" && e.trigger === triggerName && e.action !== "Inflict").forEach(eff => {
      if (!effectActive(eff, { casterIdx: ownerIdx, card, label: card.name || "(naamloos)", trigger: triggerName, sourceRef: ctx.sourceRef, triggeringIdx: ctx.triggeringIdx }).active) return;
      A().stack.push({ instanceId: uid(), isAbility: true, isTrigger: true, sourceCardId: card.id, sourceLabel: card.name || "(naamloos)", effect: JSON.parse(JSON.stringify(eff)), effectText: said || describeAbilityEffect(eff, ""),
        casterIdx: ownerIdx, priorityWith: otherPlayerIdx(ownerIdx), targetRef: null, run: { trigger: triggerName, sourceRef: ctx.sourceRef, restingIdx: ctx.triggeringIdx } });
      logAction(`😴 "${card.name || "(naamloos)"}" reageert op de Rest`, "ability");
    });
  }
  function resolveRestTrigger(entry){
    const card = findCard(entry.sourceCardId);
    if (!card) return;
    const only = Object.assign({}, card, { effects: [entry.effect] });
    reactiveBlock(() => fireDirectTriggerEffects(entry.run.trigger, "restEffects", only, entry.casterIdx, { triggeringIdx: entry.run.restingIdx, sourceRef: entry.run.sourceRef }));
  }

  // Mag deze speler nu zijn beurt beëindigen? De UI vraagt dit vóór de schildkeuze. (Spelregels §7; lege stack afgedwongen sinds 2026-12-15.)
  function checkEndTurn(actingIdx, playerIdx){
    const arena = A();
    if (!arena || arena.turn !== playerIdx) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx) return { ok: false };
    if (restPending(arena.stack)) return refuse("Je rust al", "De beurt eindigt zodra de stack leeg is.");
    if (rulesOn() && (arena.stack || []).length) return refuse("Beurt nog niet gedaan", "Er ligt nog iets op de stack. Handel dat eerst af.");
    return { ok: true };
  }

  function finishEndTurn(actingIdx, playerIdx, shieldKey){
    const chk = checkEndTurn(actingIdx, playerIdx);
    if (!chk.ok) return chk;
    if (rulesOn() && A().settings.turnRedux && !["bodyShield", "mindShield", "soulShield"].includes(shieldKey)) return refuse("Kies een schild", "Bij het rusten vul je één schild aan.");
    runEndTurn(playerIdx, shieldKey);
    return { ok: true };
  }

  function runEndTurn(playerIdx, shieldKey){
    if (shieldKey === null || shieldKey === undefined){ endPlayerTurn(playerIdx); return; }
    if (A().settings.turnRedux && A().settings.resolveEnabled !== false){ pushRest(playerIdx, shieldKey); return; }
    restPlayer(playerIdx, shieldKey);
    // Rest-triggers (stack-entries) vóór endPlayerTurn: de Burdens uit de hand komen daar
    // bovenop te liggen en worden dus eerst afgehandeld (Inflict-spec vraag 4).
    // Fase "stack" (Inflict) nu, vóór de discard; fase "direct" (Draw/Gain) pas NA de
    // automatische discard, zodat een getrokken kaart in de hand blijft (Effecten-spec vraag 3).
    fireRestTriggers(playerIdx, "stack");
    endPlayerTurn(playerIdx, () => fireRestTriggers(playerIdx, "direct"));
  }

  function restPlayer(playerIdx, shieldKey){
    const arena = A();
    const p = arena.players[playerIdx];
    const shieldLabels = { bodyShield: "Body-schild", mindShield: "Mind-schild", soulShield: "Soul-schild" };
    if (shieldKey && Object.prototype.hasOwnProperty.call(p.counters, shieldKey)){
      p.counters[shieldKey] = (p.counters[shieldKey] || 0) + 1;
    }
    ensureArenaSettings();
    const turnRedux = !!arena.settings.turnRedux;
    let readiedCount = 0, tickedCount = 0;
    // Oud gedrag (turnRedux uit): rest telt ook de Time Counters van je
    // permanents af en ontt​apt ze. Met turnRedux gebeurt dat enkel nog door
    // acties te spenderen (spendAction/castCardToStack -> tickSlumberOnce).
    if (!turnRedux){
      ["inPlayBody", "inPlayMind", "inPlaySoul"].forEach(zone => {
        p[zone].forEach(ci => {
          if (!ci.tapped) return;
          if ((ci.counters.white || 0) > 0){
            ci.counters.white -= 1;
            tickedCount++;
          } else {
            if (!holdCanReady(ci)) return; // Hiaat 8d (Public Debate)
            ci.tapped = false;
            readiedCount++;
          }
        });
      });
    }
    if (turnRedux){
      // Spite zakt naar de huidige Soul-stat, of blijft behouden als ze al
      // <= Soul-stat is.
      const soulStat = effStat(playerIdx, "soul");
      const spiteBefore = p.counters.spite || 0;
      if (spiteBefore > soulStat){
        p.counters.spite = soulStat;
        logAction(`🔥 ${p.name}: Spite zakt van ${spiteBefore} naar ${soulStat} (Soul-stat)`, "spite-drop");
      }
    } else {
      // Rest verliest ook alle opgespaarde Spite (cfr. regels: "Resting is the
      // primary way ... but they lose all stored Spite in doing so").
      p.counters.spite = 0;
    }
    // Rest herstelt ook de actie-teller: die wordt gelijkgesteld aan de
    // Body-waarde van de wizard (p.counters.bodyStat).
    // Statics Fase B (B1): effectieve Body-stat + statics van type restActions (nooit onder 0).
    p.counters.actions = effectiveRestActions(arena.players, playerIdx, staticFind);
    logAction(`😴 ${p.name} rust — ${shieldLabels[shieldKey] || shieldKey} aangevuld, acties hersteld naar ${p.counters.actions}` +
      (readiedCount || tickedCount ? ` (${readiedCount} kaart(en) ready, ${tickedCount} tijdteller(s) verwerkt)` : ""), "rest");
    saveArena();
    renderArenaBoard();
  }

  function spendAction(playerIdx){
    const arena = A();
    const p = arena.players[playerIdx];
    if ((p.counters.actions || 0) <= 0) return;
    // Via de gedeelde spendResources (game-mechanics.js): teller -1 en Slumber-tik, zoals casten en payCosts.
    const { tickedCount, readiedCount, readied, ticked } = spendResources(p, 0, 1, holdCanReady);
    logAction(`⚡ ${p.name} gebruikt een actie` + (tickedCount || readiedCount ? ` (${tickedCount} tijdteller(s) verwerkt, ${readiedCount} kaart(en) ready)` : ""), "action");
    // Fase D: OnReady voor kaarten die door deze Slumber-tik ready werden.
    reactiveBlock(() => emitReadiedEvents(playerIdx, readied, ticked));
    // Hiaat 3: OnActionTaken (een actie via de knop Actions).
    fireActionsTaken(playerIdx, 1);
    saveArena();
    renderArenaBoard();
  }

  function drawCard(playerIdx){
    const arena = A();
    const p = arena.players[playerIdx];
    if (p.deck.length === 0) return;
    const ci = p.deck.shift();
    p.hand.push(ci);
    const card = findCard(ci.cardId);
    logAction(`🎴 ${p.name} trekt een kaart` + (card ? ` (${card.name || "(naamloos)"})` : ""), "draw");
    saveArena();
    renderArenaBoard();
  }
  // Een kaart trekken met een Action (Spelregels §5): enkel in je eigen beurt. Zoals bij casten mag het met iets op de stack als
  // freeActionSpending aanstaat. De Action tikt Slumber/Temporal af zoals elke Action; een leeg deck schudt eerst de discard.
  function checkDrawWithAction(actingIdx, playerIdx){
    const arena = A();
    if (!arena || !arena.players[playerIdx]) return { ok: false };
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx) return refuse("Trekken niet toegestaan", "Je kan enkel uit je eigen deck trekken.");
    if (arena.readyCheck || arena.turn === null || arena.turn === undefined) return refuse("Trekken niet toegestaan", NOT_STARTED);
    if (arena.turn !== playerIdx) return refuse("Trekken niet toegestaan", "Een kaart trekken met een Action kan enkel in je eigen beurt.");
    if (restPending(arena.stack)) return refuse("Trekken niet toegestaan", REST_PENDING);
    if ((arena.stack || []).length && !(arena.settings && arena.settings.freeActionSpending)) return refuse("Trekken niet toegestaan", "Er ligt nog iets op de stack.");
    const p = arena.players[playerIdx];
    if ((p.counters.actions || 0) <= 0) return refuse("Trekken niet toegestaan", "Je hebt geen Actions meer.");
    if (!p.deck.length && p.discard.length <= keepOnShuffleCount(playerIdx)) return refuse("Trekken niet toegestaan", "Je deck en je discard zijn leeg.");
    return { ok: true };
  }
  function drawWithAction(actingIdx, playerIdx){
    const chk = checkDrawWithAction(actingIdx, playerIdx);
    if (!chk.ok) return chk;
    const p = A().players[playerIdx];
    const spent = spendResources(p, 0, 1, holdCanReady);
    const n = drawCards(playerIdx, 1);
    logAction(`🎴 ${p.name} gebruikt een Action om ${n} kaart te trekken` + (spent.tickedCount || spent.readiedCount ? ` (${spent.tickedCount} tijdteller(s) verwerkt, ${spent.readiedCount} kaart(en) ready)` : ""), "draw");
    reactiveBlock(() => emitReadiedEvents(playerIdx, spent.readied, spent.ticked));
    fireActionsTaken(playerIdx, 1);
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }

  // Een Destiny voor beurt 1 in een zone leggen, of naar een andere zone verplaatsen. Gaat niet via de stack en vuurt niets.
  function checkPlaceDestiny(actingIdx, playerIdx, srcZone, instanceId, destPlayerIdx, destZone){
    const no = (reason) => refuse("Destiny plaatsen niet toegestaan", reason);
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx) return no("Je kan enkel je eigen Destinies plaatsen.");
    if (!A() || !(A().readyCheck || A().turn === null || A().turn === undefined)) return no("Destinies leg je voor de eerste beurt.");
    if (srcZone !== "hand" && !isInPlayZone(srcZone)) return { ok: false };
    const ci = findInstance(playerIdx, srcZone, instanceId);
    const card = ci ? findCard(ci.cardId) : null;
    if (!card || card.type !== "Destiny") return no("Voor de eerste beurt kan je enkel Destinies plaatsen.");
    if (destPlayerIdx !== playerIdx || !isInPlayZone(destZone)) return no("Leg je Destiny in een van je eigen zones.");
    if (rulesOn()){ const z = checkZoneForCard(card, destZone); if (!z.ok) return no(z.reason); }
    return { ok: true };
  }
  function placeDestiny(actingIdx, playerIdx, srcZone, instanceId, destPlayerIdx, destZone){
    const chk = checkPlaceDestiny(actingIdx, playerIdx, srcZone, instanceId, destPlayerIdx, destZone);
    if (!chk.ok) return chk;
    performCardMove(playerIdx, srcZone, instanceId, destPlayerIdx, destZone);
    return { ok: true };
  }

  // De volgorde in je hand bepaalt wat je bij END TURN houdt (de eerste kaarten, tot je hand-limiet).
  // De hele hand in een nieuwe volgorde (bots, vlak voor END TURN: de eerste kaarten blijven). Enkel als het precies dezelfde kaarten zijn.
  function orderHand(playerIdx, ids){
    const h = A().players[playerIdx].hand, next = (ids || []).map(id => h.find(ci => ci.instanceId === id));
    if (next.length !== h.length || next.some(x => !x) || new Set(ids).size !== h.length) return;
    h.splice(0, h.length, ...next);
  }

  function moveHandCard(actingIdx, playerIdx, instanceId, insertAt){
    if (actingIdx !== null && actingIdx !== undefined && actingIdx !== playerIdx) return { ok: false };
    const hand = A().players[playerIdx].hand;
    const from = hand.findIndex(ci => ci.instanceId === instanceId);
    if (from === -1) return { ok: false };
    const [ci] = hand.splice(from, 1);
    hand.splice(Math.max(0, Math.min(parseInt(insertAt, 10) || 0, hand.length)), 0, ci);
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }
  // Welke handkaarten (instanceIds) blijven bij END TURN in de hand?
  function handKeepIds(playerIdx){ return A().players[playerIdx].hand.slice(0, handLimitOf(playerIdx)).map(ci => ci.instanceId); }

  // Waar wijst een entry op de stack naartoe? (de pijlen in de arena) Geeft [{ kind: "card"|"zone", playerIdx, zone, instanceId?, type }].
  //  - schade: de zone van het schadetype bij het doelwit; - een gekozen kaart of zone; - OnResolve-schade op een Wizard.
  function stackEntryTargets(entry){
    const arena = A();
    const ZONE_BY_TYPE = { body: "inPlayBody", mind: "inPlayMind", soul: "inPlaySoul" };
    const out = [], seen = new Set();
    const add = (t) => { const key = [t.kind, t.playerIdx, t.zone, t.instanceId || ""].join("|"); if (!seen.has(key)){ seen.add(key); out.push(t); } };
    if (!entry || entry.isInflict || entry.isAbility || entry.isConsult) return out;
    if (entry.isDamage){
      const zone = ZONE_BY_TYPE[entry.damageType];
      if (zone && arena.players[entry.targetIdx]) add({ kind: "zone", playerIdx: entry.targetIdx, zone: zone, type: entry.damageType });
      return out;
    }
    const card = findCard(entry.cardId);
    const dmg = card ? getEffectiveEffects(card).filter(e => e.kind === "trigger" && (e.trigger === "OnResolve" || (entry.isDiscardTrigger && e.trigger === "OnDiscard"))
      && e.action === "Damage" && DAMAGE_TYPE_LIST.includes(e.damageType)) : [];
    const ref = entry.targetRef;
    if (ref && arena.players[ref.playerIdx]){
      if (ref.kind === "card") add({ kind: "card", playerIdx: ref.playerIdx, zone: ref.zone, instanceId: ref.instanceId, type: isInPlayZone(ref.zone) ? PERMANENT_DAMAGE_STATKEY[ref.zone] : null });
      else if (ref.kind === "zone" && dmg.some(e => e.target === "chosen")) add({ kind: "zone", playerIdx: ref.playerIdx, zone: ref.zone, type: PERMANENT_DAMAGE_STATKEY[ref.zone] });
    }
    ensureArenaSettings();
    if (arena.settings.resolveEffects && entry.casterIdx !== undefined && entry.casterIdx !== null) dmg.forEach(eff => {
      let idx = null;
      if (["opponent", "opponentActiveWizard", "opponentZone"].includes(eff.target)) idx = otherPlayerIdx(entry.casterIdx);
      else if (["controller", "ownActiveWizard"].includes(eff.target)) idx = entry.casterIdx;
      const zone = ZONE_BY_TYPE[eff.damageType];
      if (idx !== null && zone && arena.players[idx]) add({ kind: "zone", playerIdx: idx, zone: zone, type: eff.damageType });
    });
    return out;
  }

  // ---------- Vrije ingrepen (2026-12-15) ----------
  // Geen zetten volgens de regels, maar hulpmiddelen om iets recht te zetten of met de hand te spelen. Altijd toegestaan als de regels
  // niet afgedwongen worden ("Handmatig"); onder "Volledige regels" enkel met de correcties aan (arena.corrections, voor beide
  // spelers zichtbaar en in het log). De Wizard-stats en tellers mogen ook nog voor beurt 1 (startwaarden instellen).
  function manualAllowed(){ return !!A() && (!rulesOn() || !!A().corrections); }
  function beforeFirstTurn(){ return !!A() && (!!A().readyCheck || A().turn === null || A().turn === undefined); }
  function setCorrections(actingIdx, on){
    const arena = A();
    if (!arena) return { ok: false };
    if (!!arena.corrections === !!on) return { ok: true };
    if (on) arena.corrections = true; else delete arena.corrections;
    const who = (actingIdx === 0 || actingIdx === 1) ? arena.players[actingIdx].name + " zet" : "Vrije";
    logAction(who.endsWith("zet") ? `🔧 ${who} de vrije correcties ${on ? "AAN" : "uit"}` : `🔧 Vrije correcties ${on ? "AAN" : "uit"}`, "settings");
    saveArena();
    renderArenaBoard();
    return { ok: true };
  }
  const manualGate = (fn, alsoBeforeStart) => (...args) => {
    if (!manualAllowed() && !(alsoBeforeStart && beforeFirstTurn())) return refuse("Niet volgens de regels", "Dit is geen zet. Zet \"🔧 Corrigeren\" aan om iets met de hand recht te zetten.");
    const r = fn(...args);
    return (r && r.ok === false) ? r : { ok: true };
  };
  function adjustCounter(playerIdx, key, delta){ setCounter(playerIdx, key, (A().players[playerIdx].counters[key] || 0) + delta); }
  function setCounter(playerIdx, key, value){
    const c = A().players[playerIdx].counters;
    if (!Object.prototype.hasOwnProperty.call(c, key)) return { ok: false };
    c[key] = Math.max(0, parseInt(value, 10) || 0);
    saveArena();
    renderArenaBoard();
  }
  function inflictBurden(playerIdx, cardId){
    const p = A().players[playerIdx];
    applyInflict(p, cardId, 1);
    const card = findCard(cardId);
    logAction(`☠️ ${p.name} krijgt Burden "${card ? (card.name || "(naamloos)") : "(verwijderde kaart)"}" in de discard`, "inflict");
    saveArena();
    renderArenaBoard();
  }
  function shuffleDeck(playerIdx){
    const p = A().players[playerIdx];
    shuffleArray(p.deck);
    logAction(`🔀 ${p.name} schudt het deck`, "shuffle");
    saveArena();
    renderArenaBoard();
  }
  function shuffleZoneIntoDeck(playerIdx, zone){
    const p = A().players[playerIdx];
    if (zone === "deck" || !Array.isArray(p[zone]) || !p[zone].length) return { ok: false };
    const count = p[zone].length;
    p.deck = p.deck.concat(p[zone]);
    p[zone] = [];
    shuffleArray(p.deck);
    logAction(`🔀 ${p.name} schudt ${ZONE_LABELS[zone] || zone} (${count} kaart(en)) terug in het deck`, "shuffle");
    saveArena();
    renderArenaBoard();
  }
  const manual = {
    moveCard: manualGate((...a) => performCardMove(...a.slice(0, 5))),
    addCounter: manualGate((...a) => addCounterToInstance(...a.slice(0, 4))),
    removeCounter: manualGate((...a) => removeCounterFromInstance(...a.slice(0, 4))),
    setTapped: manualGate((...a) => { setTapped(...a.slice(0, 4)); }),
    adjustCounter: manualGate(adjustCounter, true),
    setCounter: manualGate(setCounter, true),
    inflict: manualGate(inflictBurden),
    shuffleDeck: manualGate(shuffleDeck),
    shuffleZoneIntoDeck: manualGate(shuffleZoneIntoDeck),
    rest: manualGate(restPlayer),
    spendAction: manualGate(spendAction),
    drawCard: manualGate(drawCard),
    consult: manualGate((opts) => startConsult(Object.assign({}, opts, { manual: true }))),
    setDamageAmount: manualGate(setStackDamageAmount),
    setInflictAmount: manualGate(setStackInflictAmount),
    // Schade met de hand op de stack: het resultaat (o.a. choose: welk type?) gaat naar de UI.
    planDamage: (...a) => { const g = manualGate(() => {})(); return g.ok ? planStackDamage(...a) : g; },
    pushDamage: manualGate(pushChosenDamage)
  };

  // ---------- Legale zetten (ROADMAP 2.4, 2026-12-06) ----------
  // legalActions(playerIdx) somt alles op wat deze speler NU volgens de regels mag doen; performAction voert er één uit.
  // Samen vormen ze de motor voor de AI en de simulator zonder scherm (ROADMAP 2.5/2.6). Handmatige testknoppen
  // (tellers aanpassen, kaarten vrij slepen, schudden) zijn geen zetten en staan hier dus niet in.
  // Actievormen (zelfde namen als de bot, shared/bot-player.js):
  //   { kind: "ready" }                                    voor beurt 1
  //   { kind: "resolve" }                                  bovenste kaart/ability: doorgeven (tegenstander) of resolven (eigenaar)
  //   { kind: "takeDamage", entryId, damageType, blockers? }  damageType enkel bij schade zonder type (anders null);
  //                                                        blockers (3.2) = te offeren kaarten [{ zone, instanceId }]
  //   { kind: "takeInflict", entryId }
  //   { kind: "consult", entryId, pickable, pickMin, pickMax, action }   de keuze zelf (decision) vult de speler in
  //   { kind: "cast", zone, instanceId, destPlayerIdx, destZone, targetInfo }
  //   { kind: "attack", zone, instanceId, targetRef }      targetRef enkel bij Flying op een kaart
  //   { kind: "ability", zone, instanceId, abilityIdx, targetRef }
  //   { kind: "drawWithAction" }                           een Action spenderen om een kaart te trekken (bot en AI doen dit nog niet)
  //   { kind: "endTurn", shieldKey }                       shieldKey null zonder turnRedux
  function castModesOf(card){
    return card ? Array.from(new Set([].concat(card.effects || [], card.statics || []).map(e => e && e.mode).filter(Boolean))) : [];
  }

  // Kosten en moment van een aanval, met de reden als het niet kan (voor de knop in de arena).
  function attackCheck(playerIdx, zone, ci, card, costs){
    const timing = rulesOn() ? checkActionTiming(A(), playerIdx, card, "attack") : { ok: true };
    return timing.ok ? canPayCosts(costs, A().players[playerIdx], ci, card, zone, findCard) : timing;
  }
  // Kan deze kaart in play nu aanvallen? Zelfde voorwaarden als attackWithMinion.
  function canAttack(playerIdx, zone, ci){
    if (!ci || !isInPlayZone(zone) || instanceSuppressed(ci)) return false;
    const card = findCard(ci.cardId);
    if (!card || !PERMANENT_DAMAGE_STATKEY[zone]) return false;
    const eff = getEffectiveEffects(card).find(e => e.kind === "activated" && e.isAttack);
    if (!eff) return false;
    if (rulesOn() && !checkActionTiming(A(), playerIdx, card, "attack").ok) return false;
    if (!canPayCosts(eff.costs, A().players[playerIdx], ci, card, zone, findCard).ok) return false;
    return permanentRelevantStat(card, zone, ci.counters) > 0;
  }

  // Mogelijke doelwitten (targetInfo zoals de sleep-code ze maakt) voor een niet-Manifestation met een gekozen doelwit.
  function castTargetOptions(casterIdx, card){
    const arena = A();
    const opts = [];
    arena.players.forEach((p, pi) => IN_PLAY_ZONES.forEach(z => {
      opts.push({ destPlayerIdx: pi, destZone: z, targetInfo: null });
      (p[z] || []).forEach(t => opts.push({ destPlayerIdx: pi, destZone: z, targetInfo: { instanceId: t.instanceId, cardId: t.cardId, playerIdx: pi, zone: z } }));
    }));
    (arena.stack || []).filter(e => !e.isRest).forEach(e => opts.push({ destPlayerIdx: null, destZone: null, targetInfo: { onStack: true, stackInstanceId: e.instanceId, cardId: e.cardId || null, stackCasterIdx: e.casterIdx } }));
    return opts.filter(o => checkCastTargetFilters(card, castTargetRef(card, o.targetInfo, o.destPlayerIdx, o.destZone),
      { players: arena.players, controllerIdx: casterIdx, findCardFn: findCard, sourceCard: card }).ok);
  }

  function legalActions(playerIdx){
    const arena = A();
    if (!arena || arena.phase === "setup" || !Array.isArray(arena.players) || !arena.players[playerIdx] || arena.gameOver) return [];
    ensureArenaSettings();
    const p = arena.players[playerIdx];
    const out = [];
    if (arena.readyCheck){
      if (!arena.readyCheck.ready[playerIdx]) out.push({ kind: "ready" });
      return out;
    }
    const stack = arena.stack || [];
    const top = stack.length ? stack[stack.length - 1] : null;
    const resolveOn = !arena.settings || arena.settings.resolveEnabled !== false;
    if (top && resolveOn){
      if (top.isDamage){
        if (top.targetIdx === playerIdx){
          if (top.damageType === UNTYPED_DAMAGE) DAMAGE_TYPE_LIST.forEach(t => out.push({ kind: "takeDamage", entryId: top.instanceId, damageType: t }));
          else out.push({ kind: "takeDamage", entryId: top.instanceId, damageType: null });
        }
      } else if (top.isInflict){
        if (top.targetIdx === playerIdx) out.push({ kind: "takeInflict", entryId: top.instanceId });
      } else if (top.isConsult){
        if (top.casterIdx === playerIdx) out.push({ kind: "consult", entryId: top.instanceId, pickable: (top.pickable || []).slice(), pickMin: top.pickMin, pickMax: top.pickMax, action: top.action });
      } else if (top.priorityWith === playerIdx){
        out.push({ kind: "resolve" });
      }
    }
    // Casten (checkCast = de regels: beurt/priority, kosten, castlegaliteit).
    (p.hand || []).forEach(ci => {
      const card = findCard(ci.cardId);
      if (!card || card.type === "Destiny" || card.type === "Wizard") return;
      const chk = checkCast(playerIdx, ci);
      if (!chk || !chk.ok) return;
      const modes = castModesOf(card);
      const modeList = modes.length > 1 ? modes : [null];
      let targets;
      if (card.type === "Manifestation"){
        // Een Manifestation met een OnResolve/OnEnterPlay-effect op "chosen" sleep je op haar doelwit-kaart: ze landt in dezelfde
        // kolom bij de caster, of (als ze daar geen stat voor heeft) in een zone die wel mag. Ligt er geen doelwit, of heeft ze geen
        // zo'n effect, dan kies je enkel de eigen zone.
        const zones = rulesOn() ? zonesForCard(card) : IN_PLAY_ZONES;
        targets = [];
        const chooses = (card.effects || []).some(e => e && e.kind === "trigger" && CHOSEN_TRIGGERS.includes(e.trigger) && e.target === "chosen");
        if (chooses){
          arena.players.forEach((tp, tpi) => IN_PLAY_ZONES.forEach(z => (tp[z] || []).forEach(t => {
            const info = { instanceId: t.instanceId, cardId: t.cardId, playerIdx: tpi, zone: z };
            if (!checkCastTargetFilters(card, castTargetRef(card, info, tpi, z), { players: arena.players, controllerIdx: playerIdx, findCardFn: findCard, sourceCard: card }).ok) return;
            if (zones.includes(z)) targets.push({ destPlayerIdx: tpi, destZone: z, targetInfo: info });
            else zones.forEach(lz => targets.push({ destPlayerIdx: tpi, destZone: z, targetInfo: Object.assign({}, info, { landZone: lz }) }));
          })));
        }
        if (!targets.length) targets = zones.filter(z => checkCastTargetFilters(card, null, { players: arena.players, controllerIdx: playerIdx, findCardFn: findCard, sourceCard: card }).ok)
          .map(z => ({ destPlayerIdx: playerIdx, destZone: z, targetInfo: null }));
      }
      else if ((card.effects || []).some(e => e && e.target === "allInChosenZone")) targets = castTargetOptions(playerIdx, card).filter(o => !o.targetInfo);
      else if ((card.effects || []).some(e => e && (e.target === "chosen" || e.target === "opponentZone"))) targets = castTargetOptions(playerIdx, card);
      else targets = [{ destPlayerIdx: null, destZone: null, targetInfo: null }];
      modeList.forEach(m => targets.forEach(t => out.push({ kind: "cast", zone: "hand", instanceId: ci.instanceId, destPlayerIdx: t.destPlayerIdx, destZone: t.destZone,
        targetInfo: m ? Object.assign({}, t.targetInfo || {}, { mode: m }) : t.targetInfo })));
    });
    // Aanvallen en abilities van eigen kaarten in play.
    IN_PLAY_ZONES.forEach(zone => (p[zone] || []).forEach(ci => {
      const card = findCard(ci.cardId);
      if (!card) return;
      if (canAttack(playerIdx, zone, ci)){
        attackTargets(playerIdx, zone, ci.instanceId).forEach(targetRef => out.push({ kind: "attack", zone, instanceId: ci.instanceId, targetRef }));
      }
      if (instanceSuppressed(ci)) return;
      listAbilityEffects(card).forEach((eff, abilityIdx) => {
        if (!abilityActivationCheck(playerIdx, zone, ci, card, eff).ok) return;
        abilityTargets(playerIdx, zone, ci.instanceId, abilityIdx).forEach(targetRef => out.push({ kind: "ability", zone, instanceId: ci.instanceId, abilityIdx, targetRef }));
      });
    }));
    if (checkDrawWithAction(null, playerIdx).ok) out.push({ kind: "drawWithAction" });
    // Einde beurt: enkel op de eigen beurt met een lege stack.
    if (arena.turn === playerIdx && !stack.length){
      if (arena.settings && arena.settings.turnRedux === false) out.push({ kind: "endTurn", shieldKey: null });
      else ["bodyShield", "mindShield", "soulShield"].forEach(k => out.push({ kind: "endTurn", shieldKey: k }));
    }
    return out;
  }

  // Voert één zet uit (een actie uit legalActions, of een stap van de bot). actingIdx zoals overal (null = geen restrictie).
  // Geeft { ok, title?, reason? } terug; een zet die geen resultaat teruggeeft telt als gelukt.
  function performAction(actingIdx, playerIdx, action){
    if (!action || !A()) return { ok: false };
    const done = (r) => (r && r.ok === false) ? r : { ok: true };
    switch (action.kind){
      case "ready": return done(toggleReady(actingIdx, playerIdx));
      case "placeDestinies": {
        // Zoals een mens zijn Destinies voor beurt 1 sleept: in de zone van hun hoogste stat; vuurt niets.
        const p = A().players[playerIdx], keep = [];
        p.hand.forEach(ci => {
          const card = findCard(ci.cardId);
          if (card && card.type === "Destiny"){
            const b = parseInt(card.body, 10) || 0, m = parseInt(card.mind, 10) || 0, s = parseInt(card.soul, 10) || 0;
            let zone = (b >= m && b >= s) ? "inPlayBody" : (m >= s ? "inPlayMind" : "inPlaySoul");
            // Zoneregel: enkel waar ze een stat voor heeft; een Destiny zonder stats kan nergens liggen en blijft in de hand.
            if (rulesOn() && !cardFitsZone(card, zone)){ const fits = zonesForCard(card); if (!fits.length){ keep.push(ci); return; } zone = fits[0]; }
            p[zone].push(ci);
            logAction(`${p.name} legt Destiny "${card.name}" in ${ZONE_LABELS[zone]}`, "misc");
          } else keep.push(ci);
        });
        p.hand = keep;
        saveArena(); renderArenaBoard();
        return { ok: true };
      }
      case "resolve": resolveStackTop(actingIdx, playerIdx); return { ok: true };
      case "takeDamage": return done(takeStackDamage(actingIdx, action.entryId, action.damageType || null, Array.isArray(action.blockers) ? action.blockers : undefined));
      case "takeInflict": return done(takeStackInflict(actingIdx, action.entryId));
      case "consult": return done(resolveConsult(actingIdx, action.entryId, action.decision || { picks: (action.pickable || []).slice(0, action.pickMin || 0) }));
      case "cast": return done(castFromZone(actingIdx, playerIdx, action.zone || "hand", action.instanceId, action.destPlayerIdx, action.destZone, action.targetInfo || null));
      case "attack": return done(attackWithMinion(actingIdx, playerIdx, action.zone, action.instanceId, action.targetRef || null));
      case "ability": return done(activateAbility(actingIdx, playerIdx, action.zone, action.instanceId, action.abilityIdx, action.targetRef || null));
      case "drawWithAction": return done(drawWithAction(actingIdx, playerIdx));
      case "endTurn": if (action.handOrder) orderHand(playerIdx, action.handOrder);
        return done(finishEndTurn(actingIdx, playerIdx, action.shieldKey === undefined ? null : action.shieldKey));
    }
    return { ok: false, reason: "onbekende zet: " + action.kind };
  }


  return {
    // Beurtverloop en legale zetten (ROADMAP 2.4)
    checkCast,
    castZoneChoice,
    checkEndTurn,
    checkPlaceDestiny,
    placeDestiny,
    drawWithAction,
    moveHandCard, orderHand,
    handKeepIds,
    attackTargets, attackCheck,
    abilityTargets,
    stackEntryTargets,
    previewStackDamage,
    // Vrije ingrepen (geen zetten)
    manual,
    manualAllowed,
    beforeFirstTurn,
    setCorrections,
    castTargetRef,
    castFromZone,
    castCardToStack,
    resolveStackTop,
    toggleReady,
    startPlayerTurn,
    endPlayerTurn,
    finishEndTurn,
    restPlayer,
    spendAction,
    drawCard,
    staticsOn,
    staticFind,
    effStat,
    handLimitOf,
    castModesOf,
    canAttack,
    legalActions,
    performAction,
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
    stackDamageBlockCandidates,
    setStackDamageBlockers,
    toggleStackDamageBlocker,
    fireCardPlayedEffects,
    firePlayerEvent,
    fireActionsTaken,
    expireLingering,
    lingeringList,
    lingeringFor,
    consumeCostReductions,
    holdCanReady,
    attackWithMinion,
    listAbilityEffects,
    abilityUnsupportedReason,
    abilityActivationCheck,
    activateAbility,
    resolveAbilityEntry,
    planStackDamage,
    pushChosenDamage,
    effectValue,
    effectActive,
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
