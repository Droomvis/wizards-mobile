/* =========================================================================
   card-data.js — gedeeld datamodel voor een "kaart".
   Gebruikt door: cardbuilder.html, collectie.html, decks.html, arena.html.
   Laad dit bestand VOOR card-render.js (die enkel het tekenen doet, geen
   datamodel) en voor het eigen script van de module.

   Herkomst: TYPE_LIST/THEME_LIST/LOCATION_LIST/PHASE_LIST/STATUS_LIST en
   normalizeCard() waren tot nog toe letterlijk gedupliceerd in cardbuilder
   en arena. De arena-kopie miste het "createdBy"-veld in normalizeCard —
   hier bewust de volledige (cardbuilder-)versie aangehouden zodat createdBy
   overal beschikbaar blijft. */

const TYPE_LIST = ["Wizard","Manifestation","Incantation","Hex","Destiny","Burden"];
const THEME_LIST = ["Fire","Earth","Water","Sky","Shadow","Light"];
const LOCATION_LIST = ["The Citadel","The Harbour","The Barrow","The Maw","The Wildwood","The Observatory"];
const PHASE_LIST = ["Starter","Apprentice","Journeyman","Master"];
const STATUS_LIST = ["In Design","Playtesting","Balancing","Afgewerkt","Archived"];

/* -------------------------------------------------------------------------
   Uitbreiding t.b.v. arena-automatisatie en toekomstige draft-functionaliteit
   (besproken 2026-08-15). Additief: bestaande kaarten zonder deze velden
   blijven geldig, normalizeCard() vult overal veilige defaults in. ---------- */

// Subtypes zijn afhankelijk van het hoofd-type (cfr. TO DO: "Manifestation -
// Minion", "Burden - Manifestation" zijn te centraal om louter een vrije tag
// te zijn). Lege lijst = dat type heeft (nog) geen subtypes.
const SUBTYPE_LIST_BY_TYPE = {
  Wizard: [],
  Manifestation: ["Minion", "Structure"],
  Incantation: [],
  Hex: [],
  Destiny: [],
  Burden: ["Manifestation"]
};

// Vrij toegevoegde subtypes (cfr. Gamerules-specificatie.txt sectie 6):
// SUBTYPE_LIST_BY_TYPE hierboven blijft de vaste, ingebouwde basisset. Nieuwe
// subtypes die een ontwerper via de "+ Nieuw subtype"-knop aanmaakt, worden
// NIET in deze const bijgeschreven (dat zou de broncode moeten wijzigen),
// maar Drive-gesynchroniseerd bewaard als apart top-level veld
// "customSubtypes" in wizards-cards.json — een platte array van
// {name, type, createdBy, createdAt}. Elke module houdt zijn eigen
// `customSubtypes`-variabele bij (net als `collection`) en geeft die hier
// als parameter mee; dit bestand bewaart zelf geen state.

// Alle ingebouwde subtype-namen, over ALLE hoofdtypes heen — nodig voor de
// uniciteits-check (spec sectie 5: SUBTYPE_EFFECTS is een platte
// naamruimte, dus een nieuwe naam mag nergens, ook niet bij een ander type,
// al gebruikt zijn).
function getAllBuiltinSubtypeNames(){
  return Object.values(SUBTYPE_LIST_BY_TYPE).flat();
}

// Alle subtypes toegestaan voor een gegeven hoofd-type: de ingebouwde lijst
// aangevuld met de custom subtypes die voor dat type zijn aangemaakt.
function getAllowedSubtypes(type, customSubtypes){
  const builtin = SUBTYPE_LIST_BY_TYPE[type] || [];
  const custom = (customSubtypes || []).filter(s => s && s.type === type).map(s => s.name);
  return [...builtin, ...custom];
}

// Bestaat deze naam al, ongeacht bij welk type (ingebouwd of custom)? Case-
// insensitief, want "Beast" en "beast" zouden anders per ongeluk twee
// verschillende, botsende subtypes lijken.
function isSubtypeNameTaken(name, customSubtypes){
  const lower = String(name || "").trim().toLowerCase();
  if (!lower) return true; // lege naam is nooit geldig
  const builtinTaken = getAllBuiltinSubtypeNames().some(n => n.toLowerCase() === lower);
  if (builtinTaken) return true;
  return (customSubtypes || []).some(s => s && String(s.name || "").toLowerCase() === lower);
}

// Triggers: het moment waarop een effect afgaat. Sluit aan bij wat al in de
// arena-code als voorbeeld genoemd wordt (OnPlayed, OnExhausted).
// OnResolve (2026-10-10): afgaan op het moment dat de kaart zelf van de stack
// resolvet (bv. een Incantation met direct damage). Nog geen interpreter die
// dit automatisch uitvoert — zie Interpreter-specificatie sectie 6.
const TRIGGER_LIST = [
  "OnPlayed", "OnResolve", "OnEnterPlay", "OnLeavePlay",
  "OnExhausted", "OnReady", "OnRest", "OnOpponentRest",
  "StartOfTurn", "EndOfTurn",
  "OnDiscard", "OnBanish", "OnDamaged",
  // OnCardPlayed (Expressietaal Stap 7b, 2026-12-05): een ANDERE kaart wordt gespeeld (gecast). Vuurt voor kaarten in
  // play en Burdens in de hand, niet voor de gespeelde kaart zelf. Wie speelde: effect-veld playedBy (PLAYED_BY_LIST).
  // De gespeelde kaart is de "kaart van de gebeurtenis" (whenExpr match event.card).
  "OnCardPlayed",
  // Speler-gebeurtenissen (Hiaat 3, 2026-12-05): ANDERE kaarten (in play, Burdens in de hand) reageren op wat een Wizard
  // overkomt. OnPlayerDamaged: een Wizard neemt schade (van de stack). OnActionTaken: een Wizard spendeert een actie (een
  // keer per actie). OnCardDrawn: een Wizard trekt een kaart (een keer per kaart, event.card = de getrokken kaart).
  // OnStatusGained: een schild zakt van >0 naar 0 (Vulnerable/Confused/Forlorn). Wie: effect-veld eventBy; welk
  // type (schade/status): effect-veld eventType. Zie Hiaat3-specificatie (speler-gebeurtenissen).txt.
  "OnPlayerDamaged", "OnActionTaken", "OnCardDrawn", "OnStatusGained",
  // OnWouldBeDamaged (fase 1.2, auteur 2026-12-06): een Wizard ZOU schade nemen (van de stack), vlak voor schild en banish.
  // Met replacesDamage: true vervangt het effect de hele schade (Insomnia: "whenever you would be dealt Mind damage, seek
  // an Anxiety"); zonder vuurt het enkel (Cloak of Flame: "whenever this zone would be damaged, inflict a Burn").
  "OnWouldBeDamaged",
  // OnEnterHand (Consult-specificatie C5b, 2026-11-27): de kaart zelf komt in een hand (getrokken, via Consult naar de
  // hand, of via een ReturnToHand-effect). Reactieve trigger voor DE KAART DIE HET OVERKOMT (bv. een Burden die
  // meteen schade doet als je hem trekt). Handmatig slepen vuurt niets (besluit 2).
  "OnEnterHand",
  // Big bang (Hiaat 3-rest, 2026-12-05). Kaart-zelf (reactief): OnAttack (deze Minion valt aan), OnDies (deze kaart sterft:
  // door schade of door Destroy; NIET bij Sacrifice), OnSacrificed (deze kaart wordt geofferd), OnTimeCounterRemoved (een
  // witte tijdteller gaat van deze kaart af: een Slumber-tik of RemoveCounter). Speler-gebeurtenissen (eventBy): OnShuffle
  // (een Wizard schudt de discard terug in het deck) en OnSpiteGained (een Wizard krijgt Spite).
  "OnAttack", "OnDies", "OnSacrificed", "OnTimeCounterRemoved", "OnShuffle", "OnSpiteGained"
];

// Acties: wat het effect concreet doet. Kan later 1-op-1 gekoppeld worden aan
// bestaande arena-functies (adjustCounter, addCounterToInstance, drawCard,
// performCardMove, ...) zodra de engine gebouwd wordt.
const ACTION_LIST = [
  "Damage", "Heal",
  "AddCounter", "RemoveCounter",
  "ModifyShield", "ModifyStat",
  // BecomeStatus (Hiaat 3, auteur 2026-12-05): de speler wordt rechtstreeks Vulnerable (body) / Confused (mind) /
  // Forlorn (soul); het schild van dat type gaat naar 0. Type in `damageType`, geen waarde nodig.
  "BecomeStatus",
  "Draw", "Discard", "Banish", "ReturnToHand",
  "GainAction", "GainSpite",
  // LoseSpite (Hiaat 8a, 2026-12-05): "lose N Spite" (Flabbergast); nooit onder 0.
  "LoseSpite",
  // PreventDamage (Hiaat 8b, 2026-12-05): "prevent/reduce the next damage" (Protect, Blinding Presence). De volgende
  // schade aan de doel-Wizard wordt met N verminderd; veld preventFrom = "any" of "opponents".
  "PreventDamage",
  // Stack-acties (Hiaat 4/7, big bang 2026-12-05): werken op een entry OP DE STACK (target "stackTop" = de bovenste entry
  // onder de resolvende kaart, of "chosen" als je de kaart bij het casten op een stack-entry sleepte). ConvertDamage
  // (schadetype van een damage-entry wijzigen, Force of Will), Counter (Flinch, Also Freeze), Redirect (de ANDERE speler
  // wordt het doelwit, Second Guess/Beam of Sarcasm) en CopySpell (de effecten van die Hex/Incantation ook voor jou,
  // Loef Afsteken). PreventDamage op een damage-entry vermindert die schade (Ward, Dazzle, Scaleskin).
  "ConvertDamage", "Counter", "Redirect", "CopySpell",
  // Hiaat 7 (big bang, 2026-12-05). Kaart-acties: Destroy (naar de discard; OnDies), Sacrifice (naar de discard;
  // OnSacrificed), GainControl (de kaart komt bij jou in dezelfde zone; swapSelf: de bronkaart gaat naar de andere
  // speler, Changeling), MoveToZone (andere zone bij dezelfde speler; moveZone = zone of "random"), PutOnDeck (bovenop het
  // deck van de eigenaar). Speler-acties: Discard (value kaarten; discardMode "choose"/"random"/"all", discardFilter),
  // Seek (value exemplaren van seekCardId naar seekTo), CreateToken (value tokens van tokenCardId, leeg = de kaart zelf,
  // in tokenZone), ShuffleDeck.
  "Destroy", "Sacrifice", "GainControl", "MoveToZone", "PutOnDeck",
  "Seek", "CreateToken", "ShuffleDeck",
  // ReduceCost (Hiaat 8c, 2026-12-05): "the next spell/minion you play costs N less" (Wizard Staff, Wizard Staff of
  // Herding). Velden reduceCost ("spite"/"action") en reduceFilter ({ type, subtype }; type "Spell" = Incantation of Hex).
  "ReduceCost",
  // Hiaat 8d (2026-12-05): ReduceAllDamage ("all damage is reduced by N until ...", Tremor) en SetStats (target "becomes
  // a 0/0/1 Newt" until ..., Polymorph). Duur in het effect-veld duration (DURATION_ACTIONS).
  "ReduceAllDamage", "SetStats",
  "Exhaust", "Ready",
  "Search",
  "Inflict",
  // Consult (Consult-specificatie.txt, 2026-11-27): kijk naar kaarten in een zone, kies er enkele en verplaats ze.
  "Consult"
];

// Schadetype voor effecten met action:"Damage" (2026-10-10). Zelfde sleutels als
// arena.html (DAMAGE_TYPE_LABELS/pushDamageToStack) en PERMANENT_DAMAGE_STATKEY.
// Niet van toepassing op een Attack (isAttack:true): daar volgt het type uit de
// zone van de aanvallende kaart.
const DAMAGE_TYPE_LIST = ["body", "mind", "soul"];

// Kleur van de teller bij action:"AddCounter"/"RemoveCounter" (Stap 9b-2, 2026-11-22). "white" =
// Time Counter (Slumber), "black" = damage (zelfde teller als counters.black in arena.html: zwart
// plaatsen gedraagt zich als schade, incl. Vulnerable/dood). Bewust GEEN default: een ontbrekende
// kleur wordt door de arena overgeslagen en in de builder met ⚠ gemarkeerd.
const COUNTER_COLOR_LIST = ["white", "black"];

// Velden van action:"Consult" (Consult-specificatie.txt, 2026-11-27). Wiens zone: het gewone `target`
// (controller/opponent/...). `value` = X, het aantal te bekijken kaarten (enkel deck, tenzij consultAll).
//  consultZone:   welke zone bekeken wordt
//  consultFrom:   bij deck: de top of de onderkant
//  consultAll:    alle kaarten van de zone (value genegeerd)
//  consultPickMin/Max: hoeveel kaarten gekozen worden (max 0 = enkel kijken)
//  consultAction: wat er met de GEKOZEN kaarten gebeurt (bestemming = altijd de zone van de EIGENAAR)
//  consultRest:   wat er met de NIET-gekozen bekeken kaarten gebeurt (default stay = blijven liggen)
//  consultFilter: welke kaarten KIESBAAR zijn ({ type, subtype }; leeg = alles). Bekijken blijft alles tonen.
const CONSULT_ZONE_LIST = ["deck", "discard", "hand", "banished"];
const CONSULT_FROM_LIST = ["top", "bottom"];
const CONSULT_ACTION_LIST = ["discard", "hand", "banish", "topDeck", "bottomDeck"];
const CONSULT_REST_LIST = ["stay", "topDeck", "bottomDeck", "discard", "banish"];
// consultChooser (Hiaat 8b, Frantic Nightmare "they discard a Burden", 2026-12-05): wie kiest. "caster" = wie het
// effect speelt (standaard, zoals voorheen), "owner" = de eigenaar van de bekeken zone (het doelwit kiest zelf).
const CONSULT_CHOOSER_LIST = ["caster", "owner"];
const CONSULT_CHOOSER_LABELS = { caster: "wie het effect speelt", owner: "de eigenaar van de zone (het doelwit)" };

function normalizeConsultFields(raw){
  const f = (raw && raw.consultFilter && typeof raw.consultFilter === "object") ? raw.consultFilter : {};
  return {
    consultZone: CONSULT_ZONE_LIST.includes(raw.consultZone) ? raw.consultZone : "",
    consultFrom: raw.consultFrom === "bottom" ? "bottom" : "top",
    consultAll: !!raw.consultAll,
    consultPickMin: Math.max(0, Math.floor(toNum(raw.consultPickMin, 1))),
    consultPickMax: Math.max(0, Math.floor(toNum(raw.consultPickMax, 1))),
    consultAction: CONSULT_ACTION_LIST.includes(raw.consultAction) ? raw.consultAction : "",
    consultRest: CONSULT_REST_LIST.includes(raw.consultRest) ? raw.consultRest : "stay",
    consultChooser: CONSULT_CHOOSER_LIST.includes(raw.consultChooser) ? raw.consultChooser : "caster",
    consultFilter: {
      type: TYPE_LIST.includes(f.type) ? f.type : "",
      subtype: typeof f.subtype === "string" ? f.subtype.trim() : ""
    }
  };
}

// Target: wie/wat het effect raakt. "chosen" laat de speler kiezen (koppelt
// aan de bestaande openArenaChoice()-overlay in arena.html). "opponentZone"
// is specifiek voor Attack-abilities (isAttack:true): het doel is een ZONE
// bij de tegenstander, niet een specifieke kaart of de Wizard rechtstreeks —
// de verdediger kiest zelf hoe de schade opgevangen wordt (zie
// Gamerules-specificatie.txt sectie 2e). Welke zone (Body/Mind/Soul) volgt
// automatisch uit de zone van de aanvallende kaart, niet uit dit veld.
const TARGET_LIST = [
  "self", "controller", "opponent",
  "opponentActiveWizard", "ownActiveWizard",
  "opponentZone",
  "allInPlay", "allOpponentInPlay", "allOwnInPlay",
  // allInChosenZone (fase 1.2, Perigee/Quake/Enchanted Drum): elke kaart in de zone waarop je de kaart sleepte (bij OnResolve).
  "allInChosenZone",
  "triggeringPlayer",
  // eventSource (Hiaat 8a): de bron van de gebeurtenis (Wall of Flames: "that source"). Enkel Damage bij OnPlayerDamaged.
  "eventSource",
  // eventCard (Hiaat 8b): de kaart van de gebeurtenis (Tinitus Wave: "a Minion is Exhausted, IT takes 2 Mind damage").
  "eventCard",
  "chosen",
  // Hiaat 6 (big bang, 2026-12-05): meervoudige doelwitten. eachWizard = beide spelers (eerst jij, dan de tegenstander);
  // nemesis = in 1-tegen-1 de tegenstander (auteur 2026-12-01). De bestaande allInPlay/allOpponentInPlay/allOwnInPlay
  // werken nu ook: het effect gaat naar ELKE kaart in play (van iedereen / de tegenstander / jezelf), gefilterd door
  // targetFilter (zoals bij chosen) en bij Damage enkel de kaarten in de zone van dat schadetype.
  "eachWizard", "nemesis",
  // stackTop (big bang): de bovenste entry op de stack op het moment dat het effect afgaat (bij een resolvende Hex dus de
  // entry eronder). Enkel voor de stack-acties.
  "stackTop"
];
const STACK_ACTION_LIST = ["PreventDamage", "ConvertDamage", "Counter", "Redirect", "CopySpell"];
// Hiaat 7 (big bang): keuzelijsten voor de nieuwe velden.
const DISCARD_MODE_LIST = ["choose", "random", "all"];
const DISCARD_MODE_LABELS = { choose: "speler kiest", random: "willekeurig", all: "de hele hand" };
const SEEK_TO_LIST = ["deckRandom", "deckTop", "deckBottom", "deckShuffle", "hand", "discard"];
const SEEK_TO_LABELS = { deckRandom: "willekeurig in het deck", deckTop: "bovenop het deck", deckBottom: "onderaan het deck", deckShuffle: "in het deck, daarna schudden", hand: "in de hand", discard: "in de discard" };
const TOKEN_ZONE_LIST = ["sameZone", "inPlayBody", "inPlayMind", "inPlaySoul"];
const MOVE_ZONE_LIST = ["random", "inPlayBody", "inPlayMind", "inPlaySoul"];
// Keywords als kaartveld (card.keywords): Flying (een Attack mag een kaart rechtstreeks raken), Regeneration (bij elke
// verwijderde tijdteller 1 schade minder), Stampede (auteur 2026-12-06: de Attack-schade kan niet verminderd worden door
// kaarten uit spel te offeren; schild en prevent werken wel). Temporal is een getal (card.temporal): zoveel tijdtellers bij het in spel
// komen; elke actie van de eigenaar haalt er een af (zoals Slumber); op 0 gaat de kaart naar de discard.
const KEYWORD_LIST = ["Flying", "Regeneration", "Stampede"];
// Counter: welke entries (counterFilter). "card" = elke gecaste kaart; "IncantationOrManifestation" (Flinch); "Ability" (Also Freeze).
const COUNTER_FILTER_LIST = ["any", "card", "IncantationOrManifestation", "Incantation", "Manifestation", "Hex", "Ability", "Damage"];
const COUNTER_FILTER_LABELS = { any: "alles", card: "een gecaste kaart", IncantationOrManifestation: "Incantation of Manifestation", Incantation: "Incantation", Manifestation: "Manifestation", Hex: "Hex", Ability: "een ability", Damage: "een damage-entry" };
// Schadetype "untyped" (Zap, Brawl): de zone van het gekozen doelwit bepaalt het type; op een Wizard kiest het doelwit bij
// het nemen (tenzij een static het omzet, Photonic rays).
const UNTYPED_DAMAGE = "untyped";
// Doelwitten die de engine uitsplitst in een effect per doelwit (zie expandMultiTargets in game-engine.js).
// Acties zonder waarde die later (big bang) bijkomen; aangevuld waar die acties gedefinieerd worden.
const NO_VALUE_ACTIONS_EXTRA = [];
const MULTI_TARGET_LIST = ["eachWizard", "nemesis", "allInPlay", "allOpponentInPlay", "allOwnInPlay", "allInChosenZone"];
const MASS_CARD_TARGET_LIST = ["allInPlay", "allOpponentInPlay", "allOwnInPlay", "allInChosenZone"];
// Triggers waarbij "chosen" een doelwit heeft: OnResolve (slepen bij het casten) en OnEnterPlay (een Manifestation die je
// bij het casten op een doelwit sleept, Hiaat 6). Een ability kiest haar doelwit bij het activeren.
const CHOSEN_TRIGGERS = ["OnResolve", "OnEnterPlay"];

const RARITY_LIST = ["Common", "Uncommon", "Rare", "Signature"];

// Kost-componenten voor ACTIVATED abilities (cfr. Gamerules-specificatie.txt
// sectie 2f, vraag 13): een activated ability betaalt geen "trigger", maar
// een combinatie van één of meer van deze componenten. `value` is enkel
// relevant voor Spite/Action/Discard (hoeveel); voor ExhaustSelf/
// SelfVulnerable wordt het genegeerd. Uitbreidbaar: nieuwe kost-types
// toevoegen volstaat, geen wijziging elders nodig zolang de interpreter
// (nog te bouwen) ze een-voor-een kan afhandelen.
const COST_TYPE_LIST = ["ExhaustSelf", "Spite", "Action", "Discard", "SelfVulnerable", "SacrificeSelf"];

/* -------------------------------------------------------------------------
   EFFECT_SUPPORT (2026-10-10): wat de arena op dit moment daadwerkelijk UITVOERT.
   De cardbuilder gebruikt dit om opties en velden die (nog) niets doen te
   markeren met ⚠, zodat testers er niet per ongeluk op rekenen.
   >>> UPDATE DIT BLOK telkens arena.html iets nieuws afvuurt/ondersteunt. <<<
   Bron van waarheid in de arena (arena.html): fireDirectActionEffects (DIRECT_ACTION_HANDLERS),
   fireCardTriggerEffects (CARD_ACTION_HANDLERS), fireDamageTriggerEffects, fireInflictTriggerEffects
   (per trigger-moment in die volgorde), de reactieve wachtrij (emitReactiveEvent/flushReactiveEvents),
   activateMinionAttack en activateAbility (costs via payCosts in game-mechanics.js).
   Stand 2026-11-24 (Effecten-traject Stap 0 t/m 10 afgerond): alle triggers in TRIGGER_LIST worden
   afgevuurd; niet ondersteund blijven Heal, Search, ModifyStat, Discard (actie en cost), meervoudige
   targets en een condition-parser. Zie Architectuur.txt (entry 2026-11-24) en Effecten-specificatie.txt. -------- */
const EFFECT_SUPPORT = {
  // trigger -> acties die bij die trigger al werken
  triggers: {
    // Draw/GainAction/GainSpite (2026-11-21, Effecten-specificatie Stap 3): direct uitgevoerd
    // via fireDirectTriggerEffects. Stap 4 (2026-11-21): ook bij OnPlayed (bij het casten),
    // StartOfTurn (na het trekken) en EndOfTurn (na de discard); daar enkel directe acties.
    // OnEnterPlay/OnLeavePlay (Stap 8, 2026-11-22): enkel automatische bronnen (een kaart die
    // resolvet naar een in-play zone; een permanent die sterft door effect-schade). Handmatig
    // slepen en de zoom-knoppen vuren niets (besluit 2).
    OnEnterPlay: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnLeavePlay: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield"],
    OnPlayed: ["Draw", "GainAction", "GainSpite", "ModifyShield"],
    StartOfTurn: ["Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    EndOfTurn: ["Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    // Exhaust/Ready (Stap 9b-1, 2026-11-22): kaart-effecten, enkel target self (bron ligt in play)
    // of chosen (enkel OnResolve). Bij OnPlayed/OnDiscard/OnLeavePlay ligt de bron niet in play.
    OnResolve: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnDiscard: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield"],
    OnRest: ["Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnOpponentRest: ["Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    // Reactieve triggers (Fase D, Stap 10, 2026-11-24): vuren voor DE KAART DIE HET OVERKOMT, enkel bij automatische
    // bronnen (setting reactiveEffects). Zelfde acties als OnResolve; "chosen" kan hier niet (geen doelkeuze).
    // Kaart-acties met target self werken bij OnExhausted/OnReady/OnDamaged (kaart ligt in play); bij OnBanish
    // is self gemarkeerd (zie effectTargetNote). OnBanish vuurt vanuit elke zone (ook deck/hand/discard).
    OnExhausted: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnReady: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnDamaged: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnBanish: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    // OnEnterHand (Consult-spec C5b): reactief, vuurt voor de kaart zelf. De kaart ligt in de hand, dus geen kaart-acties
    // (self ligt niet in play). Draw kan hier wel, maar de diepte-regel (D1) stopt een kettingreactie.
    OnEnterHand: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield"],
    // OnCardPlayed (Stap 7b): reactief, op het moment van casten. Kaart-acties met target self enkel als de reagerende
    // kaart in play ligt (een Burden in de hand heeft geen self in play).
    OnCardPlayed: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    // Speler-gebeurtenissen (Hiaat 3): zelfde acties als OnCardPlayed.
    OnPlayerDamaged: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnWouldBeDamaged: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnActionTaken: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnCardDrawn: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
    OnStatusGained: ["Damage", "Inflict", "Draw", "GainAction", "GainSpite", "ModifyShield", "Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"]
  },
  // trigger -> targets die een Damage-effect bij die trigger kan oplossen
  damageTargets: {
    OnResolve: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone", "chosen"],
    OnDiscard: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnEnterPlay: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnLeavePlay: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnExhausted: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnReady: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnDamaged: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnBanish: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnEnterHand: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnCardPlayed: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnPlayerDamaged: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnWouldBeDamaged: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnActionTaken: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnCardDrawn: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
    OnStatusGained: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"]
  },
  // trigger -> targets die een Inflict-effect bij die trigger kan oplossen (2026-11-07).
  // OnRest/OnOpponentRest vuren enkel bij de Rest van END TURN; "triggeringPlayer" is
  // dan de speler die rust.
  inflictTargets: {
    OnResolve: ["chosen", "opponent", "opponentActiveWizard", "controller", "ownActiveWizard"],
    OnDiscard: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnEnterPlay: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnLeavePlay: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnExhausted: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnReady: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnDamaged: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnBanish: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnEnterHand: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard"],
    OnRest: ["triggeringPlayer", "controller", "opponent"],
    OnOpponentRest: ["triggeringPlayer", "controller", "opponent"],
    OnCardPlayed: ["triggeringPlayer", "controller", "opponent"],
    OnPlayerDamaged: ["triggeringPlayer", "controller", "opponent"],
    OnWouldBeDamaged: ["triggeringPlayer", "controller", "opponent"],
    OnActionTaken: ["triggeringPlayer", "controller", "opponent"],
    OnCardDrawn: ["triggeringPlayer", "controller", "opponent"],
    OnStatusGained: ["triggeringPlayer", "controller", "opponent"]
  },
  // kost-componenten die de arena al betaalt bij een Attack (Stap 6, 2026-11-21: payCosts in
  // game-mechanics.js). Discard ontbreekt bewust: de speler moet daarvoor kaarten kunnen kiezen.
  costs: ["ExhaustSelf", "Spite", "Action", "SelfVulnerable"],
  // Directe acties (2026-11-20, Effecten-specificatie.txt 5.1): worden niet via een
  // stack-entry maar rechtstreeks uitgevoerd. Een trigger pas in `triggers` hierboven
  // opnemen (en dus het ⚠ laten verdwijnen) zodra arena.html ze effectief afvuurt.
  // ModifyShield (Stap 9b-4, 2026-11-23): schild +/- op een speler (schildtype in `damageType`, waarde mag
  // negatief zijn, schild nooit onder 0). Het schild wordt nog niet afgetrokken bij schade (bekend gat).
  directActions: ["Draw", "GainAction", "GainSpite", "ModifyShield"],
  // targets voor directe acties (enkel spelertargets); "chosen" enkel bij OnResolve
  directTargets: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "triggeringPlayer", "chosen"],
  // Kaart-effecten (Stap 9b, 2026-11-22): acties op een KAART in play (niet op een speler), direct
  // uitgevoerd (besluit C7). Doelwit: self (de bronkaart, mits in play) of chosen (enkel OnResolve).
  // Waarde is niet van toepassing bij Exhaust/Ready. AddCounter/RemoveCounter (Stap 9b-2): `value` = aantal
  // tellers en `counterColor` (white/black) is verplicht; zwart plaatsen = schade (addCounterToInstance, auto).
  // ReturnToHand/Banish (Stap 9b-3, 2026-11-23): de kaart gaat naar de hand resp. de banished-zone van haar
  // EIGENAAR (ook bij een vijandelijke kaart); OnLeavePlay vuurt daarbij eenmalig. Destiny en Wizard worden
  // overgeslagen (canMoveCardByEffect, game-mechanics.js); `value` is niet van toepassing.
  cardActions: ["Exhaust", "Ready", "AddCounter", "RemoveCounter", "ReturnToHand", "Banish"],
  cardTargets: ["self", "chosen"],
  // Generieke activated abilities (Stap 7, 2026-11-22): een niet-Attack activated effect gaat
  // als isAbility-entry op de stack (kosten bij activatie, effect bij Resolve). Eerste versie:
  // enkel deze acties en enkel doelwitten die geen keuze vragen. "opponentZone" werkt enkel
  // voor Damage (de Wizard van de tegenstander, schadetype uit het effect).
  abilityActions: ["Draw", "GainAction", "GainSpite", "Damage", "Inflict", "PreventDamage", "ReduceCost"],
  abilityTargets: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "opponentZone"],
  // Consult (Consult-specificatie.txt, 2026-11-27): een spelerskeuze, dus een isConsult-entry op de stack (geen direct
  // effect). Wiens zone: enkel speler-targets zonder keuze. Setting consultEffects (+ die van de trigger). Werkt bij
  // ELKE trigger hierboven (zie de lus hieronder), niet als activated ability.
  consultTargets: ["controller", "ownActiveWizard", "opponent", "opponentActiveWizard", "triggeringPlayer"]
};
Object.keys(EFFECT_SUPPORT.triggers).forEach(t => { EFFECT_SUPPORT.triggers[t].push("Consult"); });
// ModifyStat (Statics-spec besluit 5, 2026-12-02): blijvende, getekende wijziging van de BASIS-stat van een speler
// (counters.bodyStat/mindStat/soulStat; stat in `damageType`, net als ModifyShield). Werkt overal waar ModifyShield werkt:
// zelfde directe-actie-pad, zelfde speler-targets.
Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
  if (EFFECT_SUPPORT.triggers[t].includes("ModifyShield") && !EFFECT_SUPPORT.triggers[t].includes("ModifyStat")) EFFECT_SUPPORT.triggers[t].push("ModifyStat");
});
EFFECT_SUPPORT.directActions.push("ModifyStat");
// BecomeStatus (Hiaat 3): werkt overal waar ModifyShield werkt (zelfde directe-actie-pad, zelfde speler-targets).
Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
  if (EFFECT_SUPPORT.triggers[t].includes("ModifyShield") && !EFFECT_SUPPORT.triggers[t].includes("BecomeStatus")) EFFECT_SUPPORT.triggers[t].push("BecomeStatus");
});
EFFECT_SUPPORT.directActions.push("BecomeStatus");
// LoseSpite (Hiaat 8a): werkt overal waar GainSpite werkt.
Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
  if (EFFECT_SUPPORT.triggers[t].includes("GainSpite") && !EFFECT_SUPPORT.triggers[t].includes("LoseSpite")) EFFECT_SUPPORT.triggers[t].push("LoseSpite");
});
EFFECT_SUPPORT.directActions.push("LoseSpite");
// PreventDamage (Hiaat 8b): overal waar ModifyShield werkt.
Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
  if (EFFECT_SUPPORT.triggers[t].includes("ModifyShield") && !EFFECT_SUPPORT.triggers[t].includes("PreventDamage")) EFFECT_SUPPORT.triggers[t].push("PreventDamage");
});
EFFECT_SUPPORT.directActions.push("PreventDamage");
// ReduceCost (Hiaat 8c): overal waar ModifyShield werkt.
Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
  if (EFFECT_SUPPORT.triggers[t].includes("ModifyShield") && !EFFECT_SUPPORT.triggers[t].includes("ReduceCost")) EFFECT_SUPPORT.triggers[t].push("ReduceCost");
});
EFFECT_SUPPORT.directActions.push("ReduceCost");
// Hiaat 8d: ReduceAllDamage en SetStats overal waar ModifyShield werkt.
["ReduceAllDamage", "SetStats"].forEach(a => {
  Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
    if (EFFECT_SUPPORT.triggers[t].includes("ModifyShield") && !EFFECT_SUPPORT.triggers[t].includes(a)) EFFECT_SUPPORT.triggers[t].push(a);
  });
  EFFECT_SUPPORT.directActions.push(a);
});
// Hiaat 6 (big bang): chosen ook bij OnEnterPlay; Consult ook op chosen/eachWizard/nemesis; abilities met alle acties
// van OnResolve en alle doelwitten (chosen = kiezen bij het activeren).
["damageTargets", "inflictTargets"].forEach(k => { if (EFFECT_SUPPORT[k].OnEnterPlay && !EFFECT_SUPPORT[k].OnEnterPlay.includes("chosen")) EFFECT_SUPPORT[k].OnEnterPlay.push("chosen"); });
EFFECT_SUPPORT.consultTargets.push("chosen", "eachWizard", "nemesis");
EFFECT_SUPPORT.directTargets.push("eachWizard", "nemesis");
EFFECT_SUPPORT.cardTargets.push("allInPlay", "allOpponentInPlay", "allOwnInPlay", "allInChosenZone");
Object.keys(EFFECT_SUPPORT.damageTargets).forEach(t => EFFECT_SUPPORT.damageTargets[t].push("eachWizard", "nemesis", "allInPlay", "allOpponentInPlay", "allOwnInPlay"));
EFFECT_SUPPORT.damageTargets.OnResolve.push("allInChosenZone"); EFFECT_SUPPORT.damageTargets.OnEnterPlay.push("allInChosenZone");
Object.keys(EFFECT_SUPPORT.inflictTargets).forEach(t => EFFECT_SUPPORT.inflictTargets[t].push("eachWizard", "nemesis"));
// Acties die een ability via het algemene pad kan uitvoeren (resolveAbilityEntry -> dezelfde dispatchers als OnResolve).
EFFECT_SUPPORT.abilityGenericActions = null; // ingevuld onderaan dit bestand (na alle uitbreidingen van OnResolve)
EFFECT_SUPPORT.abilityTargets.push("chosen", "self", "eachWizard", "nemesis", "allInPlay", "allOpponentInPlay", "allOwnInPlay");
// eventCard (Hiaat 8b): Damage op de exhausted kaart, bij een aanhoudend OnExhausted-effect.
EFFECT_SUPPORT.damageTargets.OnExhausted.push("eventCard");
// Hiaat 8a: Damage bij de speler-gebeurtenissen ook op de speler van de gebeurtenis (Tinitus Wave: "it takes 2 Mind
// damage"); bij OnPlayerDamaged ook op de bron van de schade (Wall of Flames).
["OnPlayerDamaged", "OnWouldBeDamaged", "OnActionTaken", "OnCardDrawn", "OnStatusGained"].forEach(t => {
  EFFECT_SUPPORT.damageTargets[t].push("triggeringPlayer");
  if (t === "OnPlayerDamaged" || t === "OnWouldBeDamaged") EFFECT_SUPPORT.damageTargets[t].push("eventSource");
});

function isTriggerImplemented(trigger){ return !!EFFECT_SUPPORT.triggers[trigger]; }
function isActionImplemented(action){
  return Object.values(EFFECT_SUPPORT.triggers).some(list => list.includes(action));
}
function isCostImplemented(type){ return EFFECT_SUPPORT.costs.includes(type); }

// Geeft een uitleg-tekst terug als dit target (in de context van dit effect) niet
// werkt, anders "". Gebruikt voor het ⚠ in de target-dropdown.
function effectTargetNote(target, eff){
  // Hiaat 6: eachWizard/nemesis werken overal waar "opponent" werkt; massa-doelwitten overal waar een kaart-doelwit kan.
  if (target === "eachWizard" || target === "nemesis"){
    if (eff && eff.isAttack) return "Bij een Attack wordt target genegeerd (altijd een zone bij de tegenstander).";
    return effectTargetNote("opponent", eff);
  }
  if (MASS_CARD_TARGET_LIST.includes(target)){
    if (eff && eff.isAttack) return "Bij een Attack wordt target genegeerd (altijd een zone bij de tegenstander).";
    if (target === "allInChosenZone" && eff && (eff.kind === "activated" || !CHOSEN_TRIGGERS.includes(eff.trigger))) return `Target "allInChosenZone" werkt enkel bij ${CHOSEN_TRIGGERS.join("/")} (je kiest de zone bij het casten).`;
    const onCard = eff && (EFFECT_SUPPORT.cardActions.includes(eff.action) || ["Damage", "ModifyStat", "SetStats", "PreventDamage"].includes(eff.action));
    return onCard ? "" : `Target "${target}" (kaarten in play) werkt niet voor ${eff ? eff.action : "?"}: kies een speler-doelwit.`;
  }
  if (target === "chosen" && eff && eff.kind !== "activated" && eff.trigger === "OnEnterPlay") return effectTargetNote(target, Object.assign({}, eff, { trigger: "OnResolve" }));
  // Stack-acties: stackTop overal, chosen (een stack-entry waarop je de kaart sleepte) bij OnResolve/abilities.
  if (target === "stackTop") return (eff && STACK_ACTION_LIST.includes(eff.action)) ? "" : `Target "stackTop" werkt enkel voor ${STACK_ACTION_LIST.join(", ")}.`;
  if (eff && STACK_ACTION_LIST.includes(eff.action) && eff.action !== "PreventDamage") return (target === "chosen" && (eff.kind === "activated" || eff.trigger === "OnResolve")) ? "" : `${eff.action} werkt enkel met target stackTop (of chosen: een stack-entry bij OnResolve).`;
  if (eff && eff.action === "Consult" && eff.kind !== "activated"){
    return EFFECT_SUPPORT.consultTargets.includes(target) ? "" : `Target "${target}" werkt niet voor Consult (enkel controller, ownActiveWizard, opponent, opponentActiveWizard).`;
  }
  if (eff && eff.kind === "activated" && !eff.isAttack){
    if (!EFFECT_SUPPORT.abilityTargets.includes(target)) return `Target "${target}" werkt nog niet bij een activated ability (enkel controller, opponent, ownActiveWizard, opponentActiveWizard${eff.action === "Damage" ? ", opponentZone" : ""}).`;
    if (target === "opponentZone" && eff.action !== "Damage") return `Target "opponentZone" werkt bij een ability enkel voor Damage.`;
    return "";
  }
  if (eff && EFFECT_SUPPORT.cardActions.includes(eff.action)){
    if (!EFFECT_SUPPORT.cardTargets.includes(target)) return `Target "${target}" werkt niet voor ${eff.action} (enkel self of chosen).`;
    if (target === "chosen" && eff.trigger !== "OnResolve") return `Target "chosen" werkt voor ${eff.action} enkel bij OnResolve.`;
    if (target === "self" && ["OnPlayed", "OnDiscard", "OnLeavePlay", "OnBanish"].includes(eff.trigger)) return `Target "self" werkt bij ${eff.trigger} niet: de kaart ligt dan niet in play.`;
    return "";
  }
  if (eff && EFFECT_SUPPORT.directActions.includes(eff.action)){
    if (!EFFECT_SUPPORT.directTargets.includes(target)) return `Target "${target}" werkt niet voor ${eff.action}.`;
    if (target === "chosen" && eff.trigger !== "OnResolve") return `Target "chosen" werkt voor ${eff.action} enkel bij OnResolve.`;
    if (target === "triggeringPlayer" && !["OnRest", "OnOpponentRest"].concat(EVENT_TRIGGERS).includes(eff.trigger)) return `Target "triggeringPlayer" werkt voor ${eff.action} enkel bij OnRest/OnOpponentRest en de gebeurtenis-triggers (${EVENT_TRIGGERS.join("/")}).`;
    return "";
  }
  if (eff && eff.action === "Inflict"){
    const list = EFFECT_SUPPORT.inflictTargets[eff.trigger];
    if (!list) return "";
    return list.includes(target) ? "" : `Target "${target}" werkt niet voor Inflict bij ${eff.trigger}.`;
  }
  const anywhere = Object.values(EFFECT_SUPPORT.damageTargets).some(list => list.includes(target));
  if (!anywhere) return `Target "${target}" wordt nog nergens ondersteund.`;
  if (eff && eff.kind === "activated"){
    if (eff.isAttack && target !== "opponentZone") return `Bij een Attack wordt target genegeerd (altijd een zone bij de tegenstander).`;
    return "";
  }
  const list = eff ? EFFECT_SUPPORT.damageTargets[eff.trigger] : null;
  if (list && !list.includes(target)) return `Target "${target}" werkt niet bij ${eff.trigger}.`;
  return "";
}

// Alle waarschuwingen voor één effect (lege lijst = volledig werkend).
function effectIssues(eff){
  const issues = [];
  if (!eff) return issues;
  if (eff.kind === "activated"){
    if (!eff.isAttack){
      // Stap 7: generieke ability (isAbility-stack-entry), zie EFFECT_SUPPORT.abilityActions.
      if (!eff.action) issues.push("Geen actie gekozen.");
      else if (!EFFECT_SUPPORT.abilityActions.includes(eff.action)) issues.push(`Actie "${eff.action}" werkt nog niet bij een activated ability (enkel ${EFFECT_SUPPORT.abilityActions.join(", ")}).`);
      else {
        const tn = effectTargetNote(eff.target, eff);
        if (tn) issues.push(tn);
        if (eff.action === "Damage" && !eff.damageType) issues.push("Geen schadetype gekozen — de ability wordt bij Resolve overgeslagen.");
        if (eff.action === "Inflict" && !eff.burdenId) issues.push("Geen Burden gekozen — de ability wordt bij Resolve overgeslagen.");
        // Hiaat 6: acties zonder waarde (kaart-acties, statussen, stats zetten, Consult) krijgen geen waarde-waarschuwing.
        const noValue = ["Exhaust", "Ready", "ReturnToHand", "Banish", "BecomeStatus", "SetStats", "Consult"].concat(NO_VALUE_ACTIONS_EXTRA).includes(eff.action);
        if (!noValue && !(eff.value > 0) && !(eff.action === "PreventDamage" && eff.preventAll)) issues.push("Waarde is 0 — er gebeurt niets.");
      }
      (eff.costs || []).forEach(c => {
        if (!isCostImplemented(c.type)) issues.push(`Cost "${c.type}" wordt nog niet betaald — de ability kan niet geactiveerd worden zolang die erbij staat.`);
      });
    } else {
      (eff.costs || []).forEach(c => {
        if (!isCostImplemented(c.type)) issues.push(`Cost "${c.type}" wordt nog niet betaald — de Attack wordt geweigerd zolang die erbij staat.`);
      });
    }
  } else {
    if (!eff.trigger) issues.push("Geen trigger gekozen — dit effect wordt nooit afgevuurd.");
    else if (!isTriggerImplemented(eff.trigger)) issues.push(`Trigger "${eff.trigger}" wordt nog niet afgevuurd.`);
    else if (eff.action && !EFFECT_SUPPORT.triggers[eff.trigger].includes(eff.action)) issues.push(`Actie "${eff.action}" werkt nog niet bij ${eff.trigger}.`);
    if (!eff.action) issues.push("Geen actie gekozen.");
    else if (!isActionImplemented(eff.action)) issues.push(`Actie "${eff.action}" is nog niet geïmplementeerd.`);
    if (eff.action === "Damage"){
      const tn = effectTargetNote(eff.target, eff);
      if (tn) issues.push(tn);
      if (!eff.damageType) issues.push("Geen schadetype gekozen — het effect wordt overgeslagen (kies \"untyped\" voor schade zonder type).");
      else if (eff.damageType === EVENT_DAMAGE_TYPE && eff.trigger !== "OnPlayerDamaged") issues.push("Schadetype \"zelfde als de gebeurtenis\" werkt enkel bij OnPlayerDamaged.");
      if (!(eff.value > 0)) issues.push("Waarde is 0 — er wordt geen schade gedaan.");
    }
  }
  if (eff.action === "Inflict" && eff.kind !== "activated"){
    const tn = effectTargetNote(eff.target, eff);
    if (tn) issues.push(tn);
    if (!eff.burdenId) issues.push("Geen Burden gekozen — het effect wordt overgeslagen.");
    if (!(eff.value > 0)) issues.push("Aantal is 0 — er wordt niets geïnflict.");
  }
  if (eff.kind !== "activated" && EFFECT_SUPPORT.directActions.includes(eff.action)){
    const tn = effectTargetNote(eff.target, eff);
    if (tn) issues.push(tn);
    if (DURATION_ACTIONS.includes(eff.action) && eff.duration === "nextTime") issues.push("Duur \"eenmalig\" werkt niet bij deze actie — kies tot je volgende beurt of actie.");
    if (eff.action === "SetStats"){
      // Geen waarde nodig: de nieuwe stats staan in setStats.
    } else if (eff.action === "BecomeStatus"){
      // Geen waarde nodig: het schild van het gekozen type gaat naar 0.
      if (!DAMAGE_TYPE_LIST.includes(eff.damageType)) issues.push("Geen status gekozen (body = Vulnerable, mind = Confused, soul = Forlorn) — het effect wordt overgeslagen.");
    } else if (eff.action === "ModifyStat"){
      // Negatieve waarde = stat verlagen (geldig, nooit onder 0); enkel 0 doet niets.
      if (!DAMAGE_TYPE_LIST.includes(eff.damageType)) issues.push("Geen stat gekozen (body/mind/soul) — het effect wordt overgeslagen.");
      if (!eff.value) issues.push("Waarde is 0 — er gebeurt niets.");
    } else if (eff.action === "ModifyShield"){
      // Negatieve waarde = schild verlagen (geldig); enkel 0 doet niets.
      if (!DAMAGE_TYPE_LIST.includes(eff.damageType)) issues.push("Geen schildtype gekozen — het effect wordt overgeslagen.");
      if (!eff.value) issues.push("Waarde is 0 — er gebeurt niets.");
    } else if (!(eff.value > 0) && !(eff.action === "PreventDamage" && eff.preventAll) && !NO_VALUE_ACTIONS_EXTRA.includes(eff.action) && !(eff.action === "Discard" && eff.discardMode === "all")) issues.push("Waarde is 0 — er gebeurt niets.");
  }
  if (eff.holdWhile !== undefined){
    exprIssues(eff.holdWhile, "cond", { triggering: false, event: false, prev: false }).forEach(m => issues.push("holdWhile: " + m));
  }
  if (eff.kind !== "activated" && eff.action === "Consult"){
    const tn = effectTargetNote(eff.target, eff);
    if (tn) issues.push(tn);
    if (!CONSULT_ZONE_LIST.includes(eff.consultZone)) issues.push("Geen zone gekozen om te bekijken — het effect wordt overgeslagen.");
    if (eff.consultZone === "deck" && !eff.consultAll && !(eff.value > 0)) issues.push("Aantal te bekijken is 0 — er gebeurt niets (kies 'alle kaarten' of een aantal).");
    if (!CONSULT_ACTION_LIST.includes(eff.consultAction)) issues.push("Geen bestemming gekozen voor de gekozen kaarten — het effect wordt overgeslagen.");
    if (eff.consultPickMax < eff.consultPickMin) issues.push("Kies-maximum is kleiner dan het minimum — het maximum wordt gelijkgetrokken met het minimum.");
  }
  if (eff.kind !== "activated" && EFFECT_SUPPORT.cardActions.includes(eff.action)){
    const tn = effectTargetNote(eff.target, eff);
    if (tn) issues.push(tn);
    if (eff.action === "AddCounter" || eff.action === "RemoveCounter"){
      if (!eff.counterColor) issues.push("Geen tellerkleur gekozen — het effect wordt overgeslagen.");
      if (!(eff.value > 0)) issues.push("Waarde is 0 — er gebeurt niets.");
    }
  }
  if (eff.condition && String(eff.condition).trim()) issues.push("Conditie wordt nog niet geëvalueerd — het effect vuurt altijd, ongeacht de conditie.");
  // Expressies (Expressietaal-spec, Stap 2): geldigheid + wat de arena er al mee doet (nog niets: Stap 5-7).
  const exprCtx = { triggering: ["OnRest", "OnOpponentRest"].concat(EVENT_TRIGGERS).includes(eff.trigger) || !!eff.duration, event: EVENT_TRIGGERS.includes(eff.trigger) || !!eff.duration, prev: false };
  if (eff.valueExpr !== undefined){
    exprIssues(eff.valueExpr, "value", exprCtx).forEach(m => issues.push("valueExpr: " + m));
    if (!EXPR_SUPPORT.valueExprActions.includes(eff.action)) issues.push(`valueExpr wordt nog niet toegepast door de arena (actie "${eff.action || "?"}") — het vaste \`value\` blijft gelden.`);
    // Het vaste getal is dan niet de bron van waarheid: de 'waarde is 0'-meldingen zijn misleidend.
    for (let i = issues.length - 1; i >= 0; i--) if (/^(Waarde|Aantal) is 0/.test(issues[i])) issues.splice(i, 1);
  }
  if (eff.whenExpr !== undefined){
    exprIssues(eff.whenExpr, "cond", exprCtx).forEach(m => issues.push("whenExpr: " + m));
    if (!EXPR_SUPPORT.whenExpr) issues.push("whenExpr wordt nog niet toegepast door de arena — het effect vuurt altijd, ongeacht de conditie.");
    else if (eff.isAttack) issues.push("whenExpr wordt bij een Attack nog niet toegepast (enkel bij triggers en gewone abilities).");
  }
  if (eff.targetFilter !== undefined){
    exprIssues(eff.targetFilter, "filter", exprCtx).forEach(m => issues.push("targetFilter: " + m));
    if (!EXPR_SUPPORT.targetFilter) issues.push("targetFilter wordt nog niet toegepast door de arena.");
    // Massa-doelwitten (allInPlay ..., allInChosenZone) worden per kaart uitgesplitst naar "chosen" en gefilterd (Hiaat 6).
    else if (eff.target !== "chosen" && !MASS_CARD_TARGET_LIST.includes(eff.target)) issues.push("targetFilter werkt enkel bij target \"chosen\" of een massa-doelwit (kaarten in play).");
  }
  return issues;
}

/* -------------------------------------------------------------------------
   STATICS (Statics-specificatie.txt, Stap 1, 2026-12-02): passieve effecten in het kaartveld `statics[]`
   (NIET in effects[]: een oudere sessie behoudt een onbekend kaartveld via `...raw`, maar zou een onbekende
   kind in effects[] stil beschadigen). Een static wijzigt geen toestand: de arena leidt hem bij elke lees af uit
   de kaarten die in play liggen (game-mechanics.js: sumStatics/effectiveStat/effectiveLimit).
   Vorm: { id, type, key, value, scope, condition, filter? }. Een onbekend type/key wordt BEWAARD (geen
   dataverlies bij een nieuwere sessie) maar door staticIssues gemarkeerd en door de arena genegeerd. ------ */
const STATIC_KEYS_BY_TYPE = {
  stat: ["body", "mind", "soul"],
  limit: ["handSize", "spiteCap"],
  restActions: [],
  rule: ["cannotRest", "cannotAct", "handRevealed", "cannotDie", "keepOnShuffle"],
  restCost: [],
  costDelta: ["spite", "action"],
  slumberBonus: [],
  damageDelta: [],
  // Big bang (Hiaat 4): schade omzetten van type (Photonic rays: jouw untyped schade wordt Soul).
  damageConvert: []
};
// Velden van damageDelta/damageConvert (Hiaat 4, big bang 2026-12-05):
//  dealtBy: wiens schade ("controller" = de eigenaar van de static, "opponent", "any");
//  to: wat geraakt wordt ("any", "wizard", "card", "minion", "self" = deze kaart, "thisZone" = Wizard-schade van het type
//      van de zone waarin deze kaart ligt, aan haar eigenaar);
//  damageType: enkel schade van dit type ("" = elk); sourceKind: "any", "spell" (een Incantation/Hex) of "minion" (een
//  Attack). damageDelta: value = +N of -N. damageConvert: fromType ("any", "untyped", body/mind/soul) -> toType.
const STATIC_DEALT_BY_LIST = ["controller", "opponent", "any"];
const STATIC_DAMAGE_TO_LIST = ["any", "wizard", "card", "minion", "self", "thisZone"];
const STATIC_SOURCE_KIND_LIST = ["any", "spell", "minion"];
const STATIC_FROM_TYPE_LIST = ["any", "untyped", "body", "mind", "soul"];
const STATIC_TYPE_LIST = Object.keys(STATIC_KEYS_BY_TYPE);
const STATIC_SCOPE_LIST = ["controller", "opponent", "allPlayers"];
// Wat de arena effectief toepast (met de hand bijhouden, zoals EFFECT_SUPPORT). Fase A: stat + limit/handSize.
// Fase B (2026-12-02): restActions (delta op de Actions na rust) en rule/handRevealed. cannotRest, cannotAct en restCost
// zijn bewust NIET gebouwd (de kaarten worden geherformuleerd, besluiten B2-B4): ze houden hun ⚠.
// keepOnShuffle (fase 1.2, Careful): bij het terugschudden van de discard blijft een kaart (per bron) in de discard.
// costDelta (fase 1.2, Fase C): blijvende kostwijziging bij het casten, met optioneel filter { type, subtype, theme }.
const STATIC_SUPPORT = { stat: ["body", "mind", "soul"], limit: ["handSize"], restActions: [], rule: ["handRevealed", "cannotDie", "keepOnShuffle"], damageDelta: [], damageConvert: [], costDelta: ["spite", "action"] };

function normalizeStatic(raw){
  raw = (raw && typeof raw === "object") ? raw : {};
  const f = (raw.filter && typeof raw.filter === "object") ? raw.filter : null;
  const out = {
    ...raw,
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    type: typeof raw.type === "string" ? raw.type : "",
    key: typeof raw.key === "string" ? raw.key : "",
    value: toNum(raw.value, 0),
    scope: STATIC_SCOPE_LIST.includes(raw.scope) ? raw.scope : "controller",
    condition: typeof raw.condition === "string" ? raw.condition : ""
  };
  if (f) out.filter = { ...f }; else delete out.filter;
  // whenExpr (Expressietaal-spec, Stap 2): conditie als data bewaard. Zolang de arena hem niet evalueert (Stap 6) wordt
  // een static met whenExpr NIET toegepast (staticApplies, game-mechanics.js).
  const we = normalizeExpr(raw.whenExpr);
  if (we !== undefined) out.whenExpr = we; else delete out.whenExpr;
  return out;
}

// Waarschuwingen voor de kaart zelf (niet voor één effect). Zoneregel (auteur 2026-12-15): een Manifestation of Destiny mag enkel in een
// zone liggen waarvoor ze een stat heeft; 0 telt, leeg niet. Zonder stats is ze dus onspeelbaar.
function cardIssues(card){
  const issues = [];
  if (!card) return issues;
  const empty = (v) => v === "" || v === null || v === undefined;
  if ((card.type === "Manifestation" || card.type === "Destiny") && empty(card.body) && empty(card.mind) && empty(card.soul)){
    issues.push(`Geen stats: een ${card.type} mag enkel in een zone liggen waarvoor ze een stat heeft, dus deze kaart kan nergens liggen. Vul Body, Mind of Soul in (0 mag ook).`);
  }
  return issues;
}

// Waarschuwingen voor één static (lege lijst = volledig werkend).
function staticIssues(s){
  const issues = [];
  if (!s) return issues;
  if (!STATIC_TYPE_LIST.includes(s.type)) { issues.push(`Type "${s.type}" is onbekend — de static wordt genegeerd.`); return issues; }
  const keys = STATIC_KEYS_BY_TYPE[s.type];
  if (keys.length && !keys.includes(s.key)) issues.push(`Sleutel "${s.key}" is ongeldig voor type "${s.type}" — de static wordt genegeerd.`);
  else if (!(STATIC_SUPPORT[s.type] && (keys.length === 0 ? true : STATIC_SUPPORT[s.type].includes(s.key)))) issues.push(`Type "${s.type}"${s.key ? " / " + s.key : ""} wordt nog niet toegepast door de arena.`);
  if (!s.value && s.type !== "rule" && s.type !== "damageConvert") issues.push("Waarde is 0 — er verandert niets.");
  if (s.mode !== undefined && typeof s.mode !== "string") issues.push("Modus moet een tekst zijn.");
  if (s.type === "damageConvert" && !DAMAGE_TYPE_LIST.includes(s.toType)) issues.push("Geen doeltype (toType) gekozen — de static doet niets.");
  if (s.condition && String(s.condition).trim()) issues.push("Conditie wordt nog niet geëvalueerd — de static wordt NIET toegepast zolang er een conditie staat.");
  if (s.whenExpr !== undefined){
    exprIssues(s.whenExpr, "cond", { triggering: false, event: false, prev: false }).forEach(m => issues.push("whenExpr: " + m));
    if (!EXPR_SUPPORT.whenExpr) issues.push("whenExpr wordt nog niet geëvalueerd — de static wordt NIET toegepast zolang er een conditie staat.");
    else if (s.condition && String(s.condition).trim()) issues.push("Er staat ook een vrije conditietekst: die blokkeert de static nog altijd. Wis de tekst zodra de whenExpr klopt.");
  }
  return issues;
}

/* -------------------------------------------------------------------------
   EXPRESSIETAAL (Expressietaal-specificatie.txt, Stap 2, 2026-12-03): gestructureerde JSON-expressies, geen tekst-parser
   (besluit 1). Drie soorten: WAARDE (getal of object met precies één sleutel), CONDITIE (waar/onwaar) en FILTER (past
   een kaart?). Velden op een effect: `valueExpr` (vervangt `value` zodra de arena het toepast), `whenExpr` (conditie, naast
   de vrije `condition`-tekst) en `targetFilter`; bij een static enkel `whenExpr`. De evaluator staat in
   game-mechanics.js (evalValue/evalCondition/matchesFilter), de vorm in de spec, sectie 5.1.
   Een onbekende of ongeldige expressie wordt BEWAARD (geen dataverlies) maar is inactief: de evaluator faalt gesloten
   (besluit 5: waarde 0, conditie onwaar, filter geen match) en exprIssues markeert ze met ⚠. ------------------------- */
const EXPR_WHO_LIST = ["self", "opponent", "triggering"];
const EXPR_STAT_KEYS = ["body", "mind", "soul"];
const EXPR_COUNTER_KEYS = ["spite", "actions"];
const EXPR_COUNT_ZONES = ["hand", "deck", "discard", "banished", "inPlay", "inPlayBody", "inPlayMind", "inPlaySoul"];
const EXPR_OF_LIST = ["target", "source"];
const EXPR_CMP_OPS = ["=", "!=", "<", "<=", ">", ">="];
const EXPR_STATUS_LIST = ["vulnerable", "confused", "forlorn", "resting"];
const EXPR_MATCH_SUBJECTS = ["target", "source", "event.card", "event.source"];
const EXPR_FILTER_CMP_FIELDS = ["actionCost", "spiteCost", "body", "mind", "soul"];
const EXPR_FILTER_KEYS = ["type", "subtype", "theme", "name", "cmp"];
const EXPR_ARITH_KEYS = ["add", "sub", "mul", "min", "max", "diff"];
// Wat de arena van deze velden daadwerkelijk toepast (met de hand bijhouden, zoals EFFECT_SUPPORT). Stap 5 (waarden) en
// Stap 6/7 (condities, filters) zijn nog niet gebouwd: tot dan geeft effectIssues een ⚠ en blijft `value` gelden.
// Stap 5 (2026-12-04): valueExpr wordt door de arena toegepast bij Damage, Draw, GainAction, GainSpite, ModifyShield, ModifyStat,
// AddCounter, RemoveCounter en Inflict (game-engine.js: effectValue). Consult en Exhaust/Ready/ReturnToHand/Banish lezen het
// vaste getal. Stap 6 (2026-12-04): whenExpr wordt toegepast bij triggers, statics en gewone abilities (niet bij Attacks);
// Stap 7a (2026-12-05): targetFilter wordt toegepast bij effecten met target "chosen": bij het casten (castFromZone,
// weigeren als enforceCastLegality aanstaat) en bij het afvuren (effectActive, overslaan + logregel "expr-filter").
const EXPR_SUPPORT = { valueExprActions: ["Damage", "Draw", "GainAction", "GainSpite", "ModifyShield", "ModifyStat", "AddCounter", "RemoveCounter", "Inflict"], whenExpr: true, targetFilter: true };

// Bewaart een expressie als gewone JSON-data (diepe kopie; functies/undefined verdwijnen). Geen validatie: een ongeldige
// expressie blijft staan (inactief) zodat een nieuwere sessie niets verliest. undefined/null = geen expressie.
function normalizeExpr(raw){
  if (raw === undefined || raw === null) return undefined;
  try { return JSON.parse(JSON.stringify(raw)); } catch (e) { return undefined; }
}

function exprIssuesValue(e, c, out){
  if (typeof e === "number"){ if (!Number.isFinite(e)) out.push("Een getal in de expressie is ongeldig."); return; }
  if (!e || typeof e !== "object" || Array.isArray(e)){ out.push("Een waarde-expressie moet een getal zijn of een object met precies één sleutel."); return; }
  const keys = Object.keys(e);
  if (keys.length !== 1){ out.push(`Een waarde-expressie moet precies één sleutel hebben (nu ${keys.length}).`); return; }
  const k = keys[0], a = e[k];
  const who = (w) => {
    if (!EXPR_WHO_LIST.includes(w)) out.push(`Onbekende speler "${w}" (self, opponent of triggering).`);
    else if (w === "triggering" && !c.triggering) out.push("\"triggering\" bestaat enkel bij OnRest/OnOpponentRest en bij gebeurtenissen.");
  };
  const keyIn = (key, list, what) => { if (!list.includes(key)) out.push(`Sleutel "${key}" is ongeldig voor ${what} (${list.join(", ")}).`); };
  if (EXPR_ARITH_KEYS.includes(k)){
    if (!Array.isArray(a) || a.length !== 2) out.push(`"${k}" vraagt precies twee waarden.`);
    else a.forEach(x => exprIssuesValue(x, c, out));
    return;
  }
  switch (k){
    case "stat": case "shield":
      who(a && a.who); keyIn(a && a.key, EXPR_STAT_KEYS, k); break;
    case "counter":
      who(a && a.who); keyIn(a && a.key, EXPR_COUNTER_KEYS, k); break;
    case "count":
      who(a && a.who); keyIn(a && a.zone, EXPR_COUNT_ZONES, "zone");
      if (a && a.filter !== undefined) exprIssuesFilter(a.filter, c, out);
      break;
    case "cardStat":
      keyIn(a && a.of, EXPR_OF_LIST, "of"); keyIn(a && a.key, EXPR_STAT_KEYS, k); break;
    case "timeCounters":
      keyIn(a && a.of, EXPR_OF_LIST, "of"); break;
    case "prev":
      if (!c.prev) out.push("\"prev\" bestaat niet bij de eerste actie van een kaart."); break;
    case "choice":
      out.push("\"choice\" wordt nog niet door de arena ingevuld (hiaat 7)."); break;
    case "event":
      if (!c.event) out.push("\"event\" bestaat enkel binnen een gebeurtenis (hiaat 3).");
      if (a !== "amount") out.push("\"event\" levert als getal enkel \"amount\".");
      break;
    default:
      out.push(`Onbekende waarde-sleutel "${k}".`);
  }
}

function exprIssuesFilter(f, c, out){
  if (f === undefined || f === null) return;
  if (typeof f !== "object" || Array.isArray(f)){ out.push("Een filter moet een object zijn."); return; }
  Object.keys(f).forEach(k => {
    if (!EXPR_FILTER_KEYS.includes(k)){ out.push(`Onbekende filter-sleutel "${k}".`); return; }
    if (k === "cmp"){
      if (!Array.isArray(f.cmp)){ out.push("Filter-cmp moet een lijst zijn."); return; }
      f.cmp.forEach(x => {
        if (!x || typeof x !== "object"){ out.push("Een filter-cmp moet een object zijn."); return; }
        if (!EXPR_FILTER_CMP_FIELDS.includes(x.field)) out.push(`Veld "${x.field}" is ongeldig in een filter-cmp (${EXPR_FILTER_CMP_FIELDS.join(", ")}).`);
        if (!EXPR_CMP_OPS.includes(x.op)) out.push(`Operator "${x.op}" is ongeldig.`);
        exprIssuesValue(x.value, c, out);
      });
    } else if (!Array.isArray(f[k])) out.push(`Filter-sleutel "${k}" moet een lijst zijn.`);
  });
}

function exprIssuesCond(e, c, out){
  if (!e || typeof e !== "object" || Array.isArray(e)){ out.push("Een conditie moet een object met precies één sleutel zijn."); return; }
  const keys = Object.keys(e);
  if (keys.length !== 1){ out.push(`Een conditie moet precies één sleutel hebben (nu ${keys.length}).`); return; }
  const k = keys[0], a = e[k];
  switch (k){
    case "cmp":
      if (!a || typeof a !== "object"){ out.push("cmp vraagt { op, a, b }."); break; }
      if (!EXPR_CMP_OPS.includes(a.op)) out.push(`Operator "${a.op}" is ongeldig (${EXPR_CMP_OPS.join(" ")}).`);
      exprIssuesValue(a.a, c, out); exprIssuesValue(a.b, c, out);
      break;
    case "status":
      if (!a || !EXPR_WHO_LIST.includes(a.who)) out.push(`Onbekende speler "${a && a.who}" bij status.`);
      else if (a.who === "triggering" && !c.triggering) out.push("\"triggering\" bestaat enkel bij OnRest/OnOpponentRest en bij gebeurtenissen.");
      if (!a || !EXPR_STATUS_LIST.includes(a.is)) out.push(`Onbekende status "${a && a.is}" (${EXPR_STATUS_LIST.join(", ")}).`);
      else if (a.is === "resting") out.push("\"resting\" kan alleen waar zijn binnen een rust-trigger: de arena houdt geen aparte rust-toestand bij.");
      break;
    case "match":
      if (!a || !EXPR_MATCH_SUBJECTS.includes(a.subject)) out.push(`Onbekend onderwerp "${a && a.subject}" bij match (${EXPR_MATCH_SUBJECTS.join(", ")}).`);
      else if (a.subject.startsWith("event.") && !c.event) out.push("\"event.…\" bestaat enkel binnen een gebeurtenis (hiaat 3).");
      exprIssuesFilter(a && a.filter, c, out);
      break;
    case "all": case "any":
      if (!Array.isArray(a)) out.push(`"${k}" vraagt een lijst van condities.`);
      else a.forEach(x => exprIssuesCond(x, c, out));
      break;
    case "not":
      exprIssuesCond(a, c, out); break;
    default:
      out.push(`Onbekende conditie-sleutel "${k}".`);
  }
}

// Waarschuwingen voor één expressie (lege lijst = geldig). kind: "value" | "cond" | "filter".
// context (alles optioneel, standaard onwaar): { triggering: er is een speler van de gebeurtenis (OnRest/OnOpponentRest),
// event: er is een gebeurtenis (hiaat 3), prev: er is een vorige actie op dezelfde kaart }.
function exprIssues(expr, kind, context){
  const out = [];
  const c = context || {};
  if (kind === "value") exprIssuesValue(expr, c, out);
  else if (kind === "cond") exprIssuesCond(expr, c, out);
  else if (kind === "filter") exprIssuesFilter(expr, c, out);
  else out.push(`Onbekend soort expressie "${kind}".`);
  return out;
}

/* -------------------------------------------------------------------------
   describeExpr (Expressietaal-specificatie.txt, Stap 4, 2026-12-04): leesbare tekst van een expressie, voor de builder
   (onder het veld) en voor logregels. Gooit nooit: een ongeldig onderdeel wordt "⚠ ongeldig". kind: "value" | "cond" |
   "filter". Puur, geen toegang tot de collectie of de arena. ------------------------------------------------------- */
const EXPR_WHO_NOM = { self: "jij", opponent: "de tegenstander", triggering: "de speler van de gebeurtenis" };
const EXPR_WHO_OF = { self: "jezelf", opponent: "de tegenstander", triggering: "de speler van de gebeurtenis" };
const EXPR_OF_LABEL = { target: "het doelwit", source: "de bron" };
const EXPR_SUBJECT_LABEL = { "target": "het doelwit", "source": "de bron", "event.card": "de kaart van de gebeurtenis", "event.source": "de bron van de gebeurtenis" };
const EXPR_ZONE_LABEL = { hand: "hand", deck: "deck", discard: "discard", banished: "banished-zone", inPlay: "in-play-zones", inPlayBody: "Body-zone in play", inPlayMind: "Mind-zone in play", inPlaySoul: "Soul-zone in play" };
const EXPR_STATUS_LABEL = { vulnerable: "Vulnerable", confused: "Confused", forlorn: "Forlorn", resting: "aan het rusten" };
const EXPR_OP_LABEL = { "=": "=", "!=": "≠", "<": "<", "<=": "≤", ">": ">", ">=": "≥" };
const EXPR_FIELD_LABEL = { actionCost: "Action-kost", spiteCost: "Spite-kost", body: "Body", mind: "Mind", soul: "Soul" };
const EXPR_BAD = "⚠ ongeldig";

function describeExprValue(e){
  if (typeof e === "number") return Number.isFinite(e) ? String(Math.trunc(e)) : EXPR_BAD;
  if (!e || typeof e !== "object" || Array.isArray(e)) return EXPR_BAD;
  const keys = Object.keys(e);
  if (keys.length !== 1) return EXPR_BAD;
  const k = keys[0], a = e[k];
  const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);
  const who = (w) => EXPR_WHO_OF[w] || EXPR_BAD;
  const stat = (s) => EXPR_STAT_KEYS.includes(s) ? cap(s) : EXPR_BAD;
  if (EXPR_ARITH_KEYS.includes(k)){
    if (!Array.isArray(a) || a.length !== 2) return EXPR_BAD;
    const x = describeExprValue(a[0]), y = describeExprValue(a[1]);
    switch (k){
      case "add": return `(${x} + ${y})`;
      case "sub": return `(${x} − ${y})`;
      case "mul": return `(${x} × ${y})`;
      case "min": return `min(${x}, ${y})`;
      case "max": return `max(${x}, ${y})`;
      case "diff": return `verschil (${x} − ${y}, anders 0)`;
    }
  }
  switch (k){
    case "stat": return a && typeof a === "object" ? `${stat(a.key)} stat van ${who(a.who)}` : EXPR_BAD;
    case "shield": return a && typeof a === "object" ? `${stat(a.key)}-schild van ${who(a.who)}` : EXPR_BAD;
    case "counter": return a && EXPR_COUNTER_KEYS.includes(a.key) ? `${cap(a.key)} van ${who(a.who)}` : EXPR_BAD;
    case "count": {
      if (!a || typeof a !== "object" || !EXPR_COUNT_ZONES.includes(a.zone)) return EXPR_BAD;
      const f = describeExprFilter(a.filter);
      const what = (a.filter === undefined || a.filter === null || f === "elke kaart") ? "kaarten" : `kaarten (${f})`;
      const zone = a.who === "self" ? `je ${EXPR_ZONE_LABEL[a.zone]}` : `de ${EXPR_ZONE_LABEL[a.zone]} van ${who(a.who)}`;
      return EXPR_WHO_OF[a.who] ? `aantal ${what} in ${zone}` : EXPR_BAD;
    }
    case "cardStat": return a && EXPR_OF_LABEL[a.of] && EXPR_STAT_KEYS.includes(a.key) ? `${cap(a.key)} stat van ${EXPR_OF_LABEL[a.of]}` : EXPR_BAD;
    case "timeCounters": return a && EXPR_OF_LABEL[a.of] ? `Time Counters op ${EXPR_OF_LABEL[a.of]}` : EXPR_BAD;
    case "prev": return "uitkomst van de vorige actie";
    case "choice": return typeof a === "string" && a ? `keuze "${a}"` : EXPR_BAD;
    case "event": return a === "amount" ? "aantal van de gebeurtenis" : EXPR_BAD;
  }
  return EXPR_BAD;
}

function describeExprFilter(f){
  if (f === undefined || f === null) return "elke kaart";
  if (typeof f !== "object" || Array.isArray(f)) return EXPR_BAD;
  const parts = [];
  const list = (label, arr) => { if (Array.isArray(arr) && arr.length) parts.push(`${label} ${arr.join(" of ")}`); };
  Object.keys(f).forEach(k => { if (!EXPR_FILTER_KEYS.includes(k) || !Array.isArray(f[k])) parts.push(EXPR_BAD); });
  list("type", f.type); list("subtype", f.subtype); list("thema", f.theme); list("naam", f.name);
  if (Array.isArray(f.cmp)) f.cmp.forEach(c => {
    if (!c || typeof c !== "object" || !EXPR_FILTER_CMP_FIELDS.includes(c.field) || !EXPR_CMP_OPS.includes(c.op)) { parts.push(EXPR_BAD); return; }
    parts.push(`${EXPR_FIELD_LABEL[c.field]} ${EXPR_OP_LABEL[c.op]} ${describeExprValue(c.value)}`);
  });
  return parts.length ? parts.join(" en ") : "elke kaart";
}

function describeExprCond(e){
  if (!e || typeof e !== "object" || Array.isArray(e)) return EXPR_BAD;
  const keys = Object.keys(e);
  if (keys.length !== 1) return EXPR_BAD;
  const k = keys[0], a = e[k];
  switch (k){
    case "cmp":
      return a && typeof a === "object" && EXPR_OP_LABEL[a.op] ? `${describeExprValue(a.a)} ${EXPR_OP_LABEL[a.op]} ${describeExprValue(a.b)}` : EXPR_BAD;
    case "status":
      return a && EXPR_WHO_NOM[a.who] && EXPR_STATUS_LABEL[a.is] ? `${EXPR_WHO_NOM[a.who]} ${a.who === "self" ? "bent" : "is"} ${EXPR_STATUS_LABEL[a.is]}` : EXPR_BAD;
    case "match":
      return a && EXPR_SUBJECT_LABEL[a.subject] ? `${EXPR_SUBJECT_LABEL[a.subject]} is: ${describeExprFilter(a.filter)}` : EXPR_BAD;
    case "all":
      if (!Array.isArray(a)) return EXPR_BAD;
      return a.length ? `(${a.map(describeExprCond).join(" én ")})` : "altijd";
    case "any":
      if (!Array.isArray(a)) return EXPR_BAD;
      return a.length ? `(${a.map(describeExprCond).join(" of ")})` : "nooit";
    case "not":
      return `niet (${describeExprCond(a)})`;
  }
  return EXPR_BAD;
}

function describeExpr(expr, kind){
  try {
    if (expr === undefined || expr === null) return "";
    if (kind === "value") return describeExprValue(expr);
    if (kind === "cond") return describeExprCond(expr);
    if (kind === "filter") return describeExprFilter(expr);
  } catch (e) { /* valt terug op de melding hieronder */ }
  return EXPR_BAD;
}

function normalizeCostEntry(raw){
  raw = raw || {};
  const out = {
    type: COST_TYPE_LIST.includes(raw.type) ? raw.type : "ExhaustSelf",
    value: toNum(raw.value, 1)
  };
  // Discard als kost (fase 1.2, Bellows "Discard a Burden"): optioneel een filter op type/subtype van de kaart in de hand.
  if (out.type === "Discard" && raw.filter && typeof raw.filter === "object"){
    const f = { type: typeof raw.filter.type === "string" ? raw.filter.type : "", subtype: typeof raw.filter.subtype === "string" ? raw.filter.subtype.trim() : "" };
    if (f.type || f.subtype) out.filter = f;
  }
  return out;
}

/* Onbekende velden op een effect blijven behouden (Expressietaal-spec, Stap 1, 2026-12-02), net zoals
   normalizeCard() dat op kaart-niveau al doet met `...raw`. Zonder dit wist een verouderde tab of de mobiele
   cache stilletjes elk nieuw effect-veld (bv. valueExpr, whenExpr, targetFilter) bij de eerstvolgende
   normalisatie. Bekende sleutels worden door normalizeEffect zelf gevalideerd (en soms bewust gewist, bv.
   counterColor bij een andere actie); enkel sleutels die dit bestand NIET kent lopen ongewijzigd door.
   `cost` (het oude, vaste object) staat hier bij de bekende sleutels omdat het naar `costs` gemigreerd wordt. */
// playedBy (Stap 7b): bij OnCardPlayed, wie de kaart speelde t.o.v. de eigenaar van de reagerende kaart.
const PLAYED_BY_LIST = ["any", "self", "opponent"];
const PLAYED_BY_LABELS = { any: "iemand (elke speler)", self: "jij (de eigenaar)", opponent: "een tegenstander" };
// Gebeurtenis-triggers (Stap 7b + Hiaat 3): andere kaarten reageren op wat een speler doet of overkomt. Velden:
// eventBy (wie, t.o.v. de eigenaar van de reagerende kaart; vroegere naam playedBy, wordt bij normaliseren omgezet) en
// eventType (enkel OnPlayerDamaged/OnStatusGained: welk schadetype, of welke status: body = Vulnerable, mind = Confused,
// soul = Forlorn).
const EVENT_TRIGGERS = ["OnCardPlayed", "OnPlayerDamaged", "OnWouldBeDamaged", "OnActionTaken", "OnCardDrawn", "OnStatusGained", "OnShuffle", "OnSpiteGained"];
const EVENT_TYPED_TRIGGERS = ["OnPlayerDamaged", "OnWouldBeDamaged", "OnStatusGained"];
// "target" (Hiaat 8b): enkel met een duur: de speler waarop de kaart gecast werd (Dreamless Slumber: "target Wizard").
const EVENT_BY_LIST = PLAYED_BY_LIST.concat(["target"]);
const EVENT_BY_LABELS = Object.assign({}, PLAYED_BY_LABELS, { target: "het doelwit van de kaart (enkel met een duur)" });
// "thisZone" (fase 1.2, Cloak of Flame): het schadetype van de zone waarin de reagerende kaart ligt.
const EVENT_TYPE_LIST = ["any", "body", "mind", "soul", "thisZone"];
// Duur (Hiaat 8a, 2026-12-05): een gebeurtenis-effect op een Incantation of Hex dat na het resolven BLIJFT werken tot
// een moment ("Until your next turn, whenever ..."). "" = geen duur (gewoon effect).
// Hiaat 8b: "nextTime" = eenmalig ("the next time ..."): verdwijnt nadat het een keer gevuurd heeft, zonder tijdslimiet.
// Met een duur betekenen OnExhausted ("een kaart wordt exhausted", event.card) en OnRest ("een Wizard rust") de
// gebeurtenis bij IEDEREEN, gefilterd met eventBy (incl. "target": de speler waarop de kaart gecast werd).
const DURATION_LIST = ["", "untilYourNextTurn", "untilYourNextAction", "nextTime"];
const DURATION_LABELS = { "": "— geen —", untilYourNextTurn: "tot je volgende beurt", untilYourNextAction: "tot je volgende actie", nextTime: "eenmalig: de volgende keer" };
const DURATION_TRIGGERS = ["OnPlayerDamaged", "OnActionTaken", "OnCardDrawn", "OnStatusGained", "OnExhausted", "OnRest"];
// Hiaat 8d: acties die zelf een duur kunnen hebben (tijdelijk: "until your next turn/Action"). Zonder duur: ModifyStat en
// SetStats blijvend, ReduceAllDamage tot je volgende beurt.
const DURATION_ACTIONS = ["ModifyStat", "ReduceAllDamage", "SetStats"];
const PREVENT_FROM_LIST = ["any", "opponents"];
const PREVENT_FROM_LABELS = { any: "alle schade", opponents: "enkel schade van tegenstanders (en hun kaarten)" };
// preventType (auteur 2026-12-05, Stoneskin "in this zone"): welk schadetype; "sourceZone" = het type van de zone waarin
// de bronkaart ligt. preventAll: de hele volgende schade negeren ("ignore the next damage"), waarde doet dan niet mee.
const REDUCE_COST_LIST = ["spite", "action"];
const REDUCE_COST_LABELS = { spite: "Spite", action: "Actions" };
// "Spell" = elke speelbare kaart (auteur 2026-12-05). Andere waarden = een kaarttype uit TYPE_LIST.
const REDUCE_FOR_TYPE_LIST = ["", "Spell"].concat(TYPE_LIST.filter(t => t !== "Wizard"));
const PREVENT_TYPE_LIST = ["any", "body", "mind", "soul", "sourceZone"];
const PREVENT_TYPE_LABELS = { any: "elk type", body: "Body", mind: "Mind", soul: "Soul", sourceZone: "type van de zone van deze kaart" };
// Schadetype "zelfde als de gebeurtenis" (Hiaat 8a, Wall of Flames: "damage of that type"); enkel bij OnPlayerDamaged.
const EVENT_DAMAGE_TYPE = "event";
// Label van het "wie"-veld in de cardbuilder, per trigger.
function eventByLabelFor(trigger){
  return ({ OnCardPlayed: "Gespeeld door", OnPlayerDamaged: "Schade genomen door", OnWouldBeDamaged: "Schade (zou) genomen door", OnActionTaken: "Actie genomen door",
    OnCardDrawn: "Getrokken door", OnStatusGained: "Status gekregen door" })[trigger] || "Door wie";
}
const EVENT_TYPE_LABELS = {
  OnPlayerDamaged: { any: "elk schadetype", body: "Body-schade", mind: "Mind-schade", soul: "Soul-schade", thisZone: "schade van het type van deze zone" },
  OnWouldBeDamaged: { any: "elk schadetype", body: "Body-schade", mind: "Mind-schade", soul: "Soul-schade", thisZone: "schade van het type van deze zone" },
  OnStatusGained: { any: "Vulnerable, Confused of Forlorn", body: "Vulnerable (Body-schild 0)", mind: "Confused (Mind-schild 0)", soul: "Forlorn (Soul-schild 0)", thisZone: "status van het type van deze zone" }
};

const EFFECT_KNOWN_KEYS = new Set([
  "id", "kind", "trigger", "action", "counterColor", "damageType", "target", "burdenId", "value",
  "isAttack", "condition", "costs", "cost",
  "valueExpr", "whenExpr", "targetFilter", "playedBy", "eventBy", "eventType", "replacesDamage", "unlessPaySpite", "onlyIfHasCounter", "duration", "preventFrom", "preventType", "preventAll", "reduceCost", "reduceFilter", "setStats", "holdWhile", "loseEffects",
  "consultZone", "consultFrom", "consultAll", "consultPickMin", "consultPickMax", "consultAction", "consultRest", "consultFilter", "consultChooser"
]);
function extraEffectFields(raw){
  const extra = {};
  if (raw && typeof raw === "object") Object.keys(raw).forEach(k => { if (!EFFECT_KNOWN_KEYS.has(k)) extra[k] = raw[k]; });
  return extra;
}

function normalizeEffect(raw){
  raw = raw || {};
  // kind: expliciet veld (cfr. Gamerules-specificatie.txt, vraag 7) i.p.v.
  // een impliciete conventie afgeleid uit trigger/cost — robuuster tegen
  // toekomstige combinaties. Migratie-fallback voor effects van vóór dit
  // veld bestond: had het effect al een cost, dan was het bedoeld als
  // activated ability; anders trigger.
  const legacyHadCost = raw.cost && (raw.cost.exhaustSelf || raw.cost.spite);
  const kind = (raw.kind === "trigger" || raw.kind === "activated")
    ? raw.kind
    : (legacyHadCost ? "activated" : "trigger");
  // costs: vervangt het oudere, vaste `cost: {spite, exhaustSelf}`-object
  // (cfr. Gamerules-specificatie.txt sectie 2f, vraag 13) door een vrije
  // lijst van kost-componenten, zodat combinaties (bv. exhaust + discard 1
  // kaart) mogelijk zijn. Migratie: bestaande effects met het oude `cost`-
  // object worden hier omgezet naar de nieuwe lijst-vorm.
  let costs;
  if (Array.isArray(raw.costs)){
    costs = raw.costs.map(normalizeCostEntry);
  } else if (raw.cost){
    costs = [];
    if (raw.cost.exhaustSelf) costs.push({ type: "ExhaustSelf", value: 1 });
    if (raw.cost.spite) costs.push({ type: "Spite", value: toNum(raw.cost.spite, 1) });
  } else {
    costs = [];
  }
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    kind: kind,
    // Trigger is enkel zinvol voor kind:"trigger" — voor kind:"activated"
    // blijft dit veld leeg (een activated ability wordt door de speler
    // geactiveerd door de costs hieronder te betalen, niet door een
    // spelgebeurtenis). De cardbuilder-UI toont het triggerveld dan ook
    // enkel voor kind:"trigger".
    trigger: (kind === "trigger" && TRIGGER_LIST.includes(raw.trigger)) ? raw.trigger : "",
    action: ACTION_LIST.includes(raw.action) ? raw.action : "",
    // counterColor: enkel bij action:"AddCounter"/"RemoveCounter" (Stap 9b-2). Anders leeg.
    counterColor: ((raw.action === "AddCounter" || raw.action === "RemoveCounter") && COUNTER_COLOR_LIST.includes(raw.counterColor)) ? raw.counterColor : "",
    // damageType: enkel zinvol bij action:"Damage" en niet bij een Attack
    // (zone-afhankelijk). Anders leeg.
    damageType: (((raw.action === "Damage" && !(kind === "activated" && raw.isAttack)) || raw.action === "ModifyShield" || raw.action === "ModifyStat" || raw.action === "BecomeStatus" || raw.action === "ConvertDamage") && DAMAGE_TYPE_LIST.includes(raw.damageType)) ? raw.damageType
      : (raw.action === "Damage" && !(kind === "activated" && raw.isAttack) && raw.damageType === UNTYPED_DAMAGE) ? UNTYPED_DAMAGE
      : ((raw.action === "Damage" && kind === "trigger" && raw.trigger === "OnPlayerDamaged" && raw.damageType === EVENT_DAMAGE_TYPE) ? EVENT_DAMAGE_TYPE : ""),
    target: TARGET_LIST.includes(raw.target) ? raw.target : "self",
    // burdenId: enkel bij action:"Inflict" — id van de Burden-kaart uit de collectie
    // (bewust een id, geen naam). Bij Inflict is `value` het AANTAL exemplaren.
    burdenId: (raw.action === "Inflict" && typeof raw.burdenId === "string") ? raw.burdenId : "",
    // Consult-velden (enkel bij action:"Consult"; anders ontbreken ze, zodat bestaande effecten ongewijzigd blijven).
    ...(raw.action === "Consult" ? normalizeConsultFields(raw) : {}),
    value: toNum(raw.value, 0),
    // isAttack: markeert een activated ability specifiek als "Attack"
    // (cfr. Gamerules-specificatie.txt 2c/2e: "activated ⊃ attack" — niet
    // elke activated ability is een attack, maar een attack is er altijd
    // een). Enkel een Attack volgt de zone-afhankelijke waarde/schadetype-
    // regel en target:"opponentZone"; een gewone activated ability (bv.
    // Mosquito) gebruikt gewoon zijn eigen vaste `value`/`target`.
    isAttack: !!raw.isAttack,
    // Vrije, niet-gevalideerde condition-string (bv. "bodyShield == 0") —
    // bewust niet dichtgetimmerd zolang er geen condition-parser bestaat.
    condition: typeof raw.condition === "string" ? raw.condition : "",
    // Kost om deze activated ability te activeren (leeg voor kind:"trigger").
    // Los van actionCost/spiteCost om de kaart zelf te CASTEN.
    costs: kind === "activated" ? costs : [],
    // Expressies (Expressietaal-spec, Stap 2): enkel aanwezig als ze op het effect staan, zodat bestaande effecten
    // ongewijzigd blijven. Bewaard als data, ook als ze ongeldig zijn (inactief + ⚠, zie exprIssues).
    ...(normalizeExpr(raw.valueExpr) !== undefined ? { valueExpr: normalizeExpr(raw.valueExpr) } : {}),
    ...(normalizeExpr(raw.whenExpr) !== undefined ? { whenExpr: normalizeExpr(raw.whenExpr) } : {}),
    ...(normalizeExpr(raw.targetFilter) !== undefined ? { targetFilter: normalizeExpr(raw.targetFilter) } : {}),
    // eventBy (Stap 7b, Hiaat 3): enkel bij een gebeurtenis-trigger; standaard "any". De oude naam playedBy wordt omgezet.
    ...((kind === "trigger" && (EVENT_TRIGGERS.includes(raw.trigger) || (DURATION_TRIGGERS.includes(raw.trigger) && raw.duration && DURATION_LIST.includes(raw.duration)))) ? { eventBy: EVENT_BY_LIST.includes(raw.eventBy) ? raw.eventBy : (EVENT_BY_LIST.includes(raw.playedBy) ? raw.playedBy : "any") } : {}),
    // duration (Hiaat 8a): enkel bij een speler-gebeurtenis-trigger en een geldige waarde (anders weggelaten).
    ...((kind === "trigger" && (DURATION_TRIGGERS.includes(raw.trigger) || DURATION_ACTIONS.includes(raw.action)) && raw.duration && DURATION_LIST.includes(raw.duration)) ? { duration: raw.duration } : {}),
    // setStats (Hiaat 8d, SetStats): de nieuwe Body/Mind/Soul.
    ...(raw.action === "SetStats" ? { setStats: { body: Math.max(0, Math.floor(toNum(raw.setStats && raw.setStats.body, 0))),
      mind: Math.max(0, Math.floor(toNum(raw.setStats && raw.setStats.mind, 0))), soul: Math.max(0, Math.floor(toNum(raw.setStats && raw.setStats.soul, 0))) } } : {}),
    // loseEffects (Hiaat 8d, Newt): bij SetStats op een kaart verliest ze ook haar effecten/abilities; standaard aan.
    ...(raw.action === "SetStats" ? { loseEffects: raw.loseEffects !== false } : {}),
    // holdWhile (Hiaat 8d, Public Debate): bij Exhaust, de kaart blijft exhausted zolang deze voorwaarde waar is.
    ...((raw.action === "Exhaust" && normalizeExpr(raw.holdWhile) !== undefined) ? { holdWhile: normalizeExpr(raw.holdWhile) } : {}),
    // preventFrom (Hiaat 8b): enkel bij PreventDamage; standaard "any".
    ...(raw.action === "ReduceCost" ? { reduceCost: REDUCE_COST_LIST.includes(raw.reduceCost) ? raw.reduceCost : "spite",
      reduceFilter: { type: (raw.reduceFilter && REDUCE_FOR_TYPE_LIST.includes(raw.reduceFilter.type)) ? raw.reduceFilter.type : "",
        subtype: (raw.reduceFilter && typeof raw.reduceFilter.subtype === "string") ? raw.reduceFilter.subtype.trim() : "" } } : {}),
    ...(raw.action === "PreventDamage" ? { preventFrom: PREVENT_FROM_LIST.includes(raw.preventFrom) ? raw.preventFrom : "any",
      preventType: PREVENT_TYPE_LIST.includes(raw.preventType) ? raw.preventType : "any", preventAll: raw.preventAll === true } : {}),
    // eventType (Hiaat 3): enkel bij OnPlayerDamaged/OnStatusGained; standaard "any".
    ...((kind === "trigger" && EVENT_TYPED_TRIGGERS.includes(raw.trigger)) ? { eventType: EVENT_TYPE_LIST.includes(raw.eventType) ? raw.eventType : "any" } : {}),
    // onlyIfHasCounter (fase 1.2, Perigee "cards that have Time Counters"): enkel bij AddCounter — enkel kaarten die al zo'n teller hebben.
    ...((raw.action === "AddCounter" && raw.onlyIfHasCounter === true) ? { onlyIfHasCounter: true } : {}),
    // unlessPaySpite (fase 1.2, Wild Horse): enkel bij Sacrifice — "pay N Spite or sacrifice".
    ...((raw.action === "Sacrifice" && toNum(raw.unlessPaySpite, 0) > 0) ? { unlessPaySpite: toNum(raw.unlessPaySpite, 0) } : {}),
    // replacesDamage (fase 1.2): enkel bij OnWouldBeDamaged — de schade wordt vervangen door dit effect.
    ...((kind === "trigger" && raw.trigger === "OnWouldBeDamaged" && raw.replacesDamage === true) ? { replacesDamage: true } : {}),
    // Onbekende velden blijven behouden (zie extraEffectFields hierboven).
    ...extraEffectFields(raw)
  };
}

const THEME_COLOR_VAR = {
  Fire:"--t-fire", Earth:"--t-earth", Water:"--t-water",
  Sky:"--t-sky", Shadow:"--t-shadow", Light:"--t-light"
};

/* -------------------------------------------------------------------------
   freshCounters (Road to sustainability, Fase 4-vervolg 2026-09-05): stond
   tot nog toe enkel lokaal in arena.html, maar shared/game-mechanics.js
   (tickSlumberOnce) had dezelfde vorm nodig en kon de lokale, IIFE-scoped
   versie in arena.html niet aanroepen — die werd daarom eerst inline
   gehardcodeerd, wat een tweede kopie van dezelfde {white,black}-vorm
   opleverde. Hier nu één keer gedefinieerd; arena.html se lokale kopie is
   verwijderd en game-mechanics.js roept deze versie aan. ------------------- */
function freshCounters(){ return { white: 0, black: 0 }; }

function uid(){
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "c_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2,9);
}

function toNum(v, fallback){
  if (v === "" || v === null || v === undefined) return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeCard(raw){
  raw = raw || {};
  return {
    // Onbekende/toekomstige velden (bv. aangemaakt door een later bijgewerkte
    // sessie) blijven behouden, ook als DEZE sessie ze nog niet kent —
    // voorkomt dataverlies wanneer een verouderde tab nog even meeschrijft
    // naar Drive terwijl een teamgenoot al met een nieuwer schema werkt.
    // De expliciete velden hieronder overschrijven/valideren wat er ook in
    // raw stond.
    ...raw,
    id: typeof raw.id === "string" && raw.id ? raw.id : uid(),
    name: typeof raw.name === "string" ? raw.name : "",
    type: TYPE_LIST.includes(raw.type) ? raw.type : "Manifestation",
    theme: THEME_LIST.includes(raw.theme) ? raw.theme : "",
    location: LOCATION_LIST.includes(raw.location) ? raw.location : "",
    phase: PHASE_LIST.includes(raw.phase) ? raw.phase : "",
    status: STATUS_LIST.includes(raw.status) ? raw.status : "In Design",
    actionCost: toNum(raw.actionCost, 0),
    spiteCost: toNum(raw.spiteCost, 0),
    // Slumber: elke in-play kaart wordt geacht dit te hebben, ook zonder
    // geprinte waarde (dan geldt Slumber 0). Bepaalt hoeveel witte Time
    // Counters een kaart krijgt bij het exhausten, en dus na hoeveel acties
    // van de eigenaar ze vanzelf weer ready wordt (zie spendAction in
    // arena.html). Bij Slumber 0 gebeurt dat al bij de eerstvolgende actie
    // na het exhausten. Bewust een apart veld i.p.v. vrije tekst in
    // gameText, zodat het niet kan afwijken van wat de engine toepast.
    slumber: toNum(raw.slumber, 0),
    body: raw.body === "" || raw.body === null || raw.body === undefined ? "" : toNum(raw.body, ""),
    mind: raw.mind === "" || raw.mind === null || raw.mind === undefined ? "" : toNum(raw.mind, ""),
    soul: raw.soul === "" || raw.soul === null || raw.soul === undefined ? "" : toNum(raw.soul, ""),
    gameText: typeof raw.gameText === "string" ? raw.gameText : "",
    flavorText: typeof raw.flavorText === "string" ? raw.flavorText : "",
    image: typeof raw.image === "string" ? raw.image : "",
    notes: typeof raw.notes === "string" ? raw.notes : "",
    tags: Array.isArray(raw.tags) ? raw.tags.filter(t => typeof t === "string" && t.trim()).map(t => t.trim()) : [],
    createdBy: typeof raw.createdBy === "string" ? raw.createdBy : "",

    // --- nieuw: aanmaak-/wijzigingsmetadata. firstCreated wordt éénmalig
    // gezet (bij newCard()/duplicateCard()) en daarna nooit overschreven
    // door normalizeCard zelf. lastUpdated/lastUpdatedBy worden bijgewerkt
    // telkens een kaart effectief wijzigt (zie syncFromForm in cardbuilder).
    // Bestaande kaarten van vóór deze uitbreiding hebben firstCreated/
    // lastUpdated op null — geen historische data beschikbaar, dus bewust
    // niet gegokt op een datum.
    firstCreated: (typeof raw.firstCreated === "number") ? raw.firstCreated : (raw.firstCreated || null),
    lastUpdated: (typeof raw.lastUpdated === "number") ? raw.lastUpdated : (raw.lastUpdated || null),
    lastUpdatedBy: typeof raw.lastUpdatedBy === "string" ? raw.lastUpdatedBy : "",

    // --- nieuw: subtypes (een kaart mag er meerdere hebben), afhankelijk
    // van (het genormaliseerde) type. Getoond op de kaart als "Type - Sub1, Sub2".
    // Bewust NIET meer gefilterd tegen SUBTYPE_LIST_BY_TYPE: sinds vrij
    // toegevoegde subtypes bestaan (spec sectie 6) kent normalizeCard() de
    // customSubtypes-lijst niet (die leeft in de host-module, niet hier) —
    // een harde validatie zou elk custom subtype dus meteen terug
    // wegfilteren. De chip-UI is de facto al de gatekeeper van geldige
    // waarden; hier enkel nog opschonen (geen lege/dubbele strings).
    subtypes: (() => {
      const incoming = Array.isArray(raw.subtypes) ? raw.subtypes : (typeof raw.subtype === "string" && raw.subtype ? [raw.subtype] : []);
      const cleaned = incoming.filter(s => typeof s === "string" && s.trim()).map(s => s.trim());
      return Array.from(new Set(cleaned));
    })(),

    // --- nieuw: machine-leesbare effecten naast gameText ---
    effects: Array.isArray(raw.effects) ? raw.effects.map(normalizeEffect) : [],
    // --- passieve effecten (Statics-specificatie, 2026-12-02); apart kaartveld, zie normalizeStatic ---
    statics: Array.isArray(raw.statics) ? raw.statics.map(normalizeStatic) : [],

    // --- nieuw: draft-metadata ---
    rarity: RARITY_LIST.includes(raw.rarity) ? raw.rarity : "",
    // Bewust default false: een kaart moet EXPLICIET vrijgegeven worden
    // voor draft, i.p.v. dat alles er per ongeluk instaat zodra het veld
    // bestaat. "Afgewerkt"-status is een voorwaarde, geen garantie.
    draftLegal: !!raw.draftLegal
  };
}

/* -------------------------------------------------------------------------
   Shuffle (Road to sustainability, Fase 1b): shuffleArray() (arena.html) en
   shuffled() (draft.html, onder die naam) waren woord-voor-woord hetzelfde
   Fisher-Yates-algoritme. shuffleArray schudt in-place en geeft dezelfde
   array terug (het gedrag dat arena.html al overal verwachtte); shuffled()
   is er nu een dunne wrapper omheen die eerst een kopie maakt, voor de
   plekken (zoals draft.html) die de invoerarray niet willen muteren. ------- */

function shuffleArray(arr){
  for (let i = arr.length - 1; i > 0; i--){
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function shuffled(arr){
  return shuffleArray(arr.slice());
}

/* -------------------------------------------------------------------------
   Deck-export/import (Road to sustainability, Fase 1c): het
   {name, qty, cards}-bestandsformaat werd apart opnieuw opgebouwd in
   collectie.html (exportDeck) en draft.html (exportDraftDeck), en apart
   weer ingelezen in collectie.html (importDeckFromFile) en arena.html
   (importDeckFromFile/cleanQty) — telkens met de hand overgetypt. --------- */

// Bouwt het exportformaat op uit een deck ({name, qty}) en de collectie
// (om bij elke cardId de kaartnaam mee op te slaan, puur leesbaarheid/
// documentatie in het bestand zelf — qty blijft de bron van waarheid bij
// het opnieuw inladen).
function buildDeckExportPayload(deck, collection){
  const qty = deck.qty || {};
  const cards = Object.entries(qty)
    .filter(([, q]) => q > 0)
    .map(([cardId, q]) => {
      const card = collection.find(c => c.id === cardId);
      return { id: cardId, name: card ? card.name : null, qty: q };
    });
  return { name: deck.name, qty, cards };
}

// Download-boilerplate (Blob → object-URL → onzichtbare <a> → klik →
// URL weer vrijgeven) — ongewijzigd overgenomen uit de drie plekken waar
// dit letterlijk hetzelfde stond.
function downloadJson(payload, filename){
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.replace(/[^a-z0-9\-_]/gi, "_") + ".json";
  a.click();
  URL.revokeObjectURL(url);
}

// Leest een geïmporteerd deck-JSON-bestand terug in {name, qty} — inclusief
// dezelfde qty-opschoning (negatief/NaN/0 eruit) die voorheen apart in
// collectie.html (inline) en arena.html (als cleanQty) stond.
function parseDeckImportPayload(json){
  const rawQty = (json && typeof json.qty === "object" && json.qty) ? json.qty : {};
  const qty = {};
  Object.entries(rawQty).forEach(([cardId, n]) => {
    const num = Math.max(0, parseInt(n) || 0);
    if (num > 0) qty[cardId] = num;
  });
  const name = (json && typeof json.name === "string" && json.name.trim()) ? json.name.trim() : "Geïmporteerd deck";
  return { name, qty };
}

// Hiaat 6 (big bang, 2026-12-05): een ability kan elke actie die bij OnResolve werkt (algemene route in resolveAbilityEntry).
(function(){
  const extra = (EFFECT_SUPPORT.triggers.OnResolve || []).filter(a => !EFFECT_SUPPORT.abilityActions.includes(a));
  EFFECT_SUPPORT.abilityGenericActions = extra.slice();
  extra.forEach(a => EFFECT_SUPPORT.abilityActions.push(a));
})();

// Big bang (Hiaat 4/7, 2026-12-05): stack-acties bij OnResolve (en als ability, zie abilityGenericActions hierboven niet:
// die lijst is al gevuld, dus hier apart toegevoegd).
["ConvertDamage", "Counter", "Redirect", "CopySpell"].forEach(a => {
  if (!EFFECT_SUPPORT.triggers.OnResolve.includes(a)) EFFECT_SUPPORT.triggers.OnResolve.push(a);
  if (!EFFECT_SUPPORT.abilityActions.includes(a)) EFFECT_SUPPORT.abilityActions.push(a);
  NO_VALUE_ACTIONS_EXTRA.push(a);
});
EFFECT_SUPPORT.abilityTargets.push("stackTop");

// Big bang (Hiaat 3-rest): de nieuwe triggers krijgen dezelfde acties/doelwitten als hun verwanten.
(function(){
  const copy = (from, to) => {
    ["triggers", "damageTargets", "inflictTargets"].forEach(k => {
      if (EFFECT_SUPPORT[k][from] && !EFFECT_SUPPORT[k][to]) EFFECT_SUPPORT[k][to] = EFFECT_SUPPORT[k][from].slice();
    });
  };
  copy("OnExhausted", "OnAttack"); copy("OnExhausted", "OnTimeCounterRemoved");
  copy("OnBanish", "OnDies"); copy("OnBanish", "OnSacrificed");
  copy("OnCardDrawn", "OnShuffle"); copy("OnCardDrawn", "OnSpiteGained");
  ["OnAttack", "OnTimeCounterRemoved", "OnDies", "OnSacrificed"].forEach(t => {
    EFFECT_SUPPORT.damageTargets[t] = EFFECT_SUPPORT.damageTargets[t].filter(x => x !== "eventCard" && x !== "triggeringPlayer" && x !== "eventSource");
    EFFECT_SUPPORT.inflictTargets[t] = EFFECT_SUPPORT.inflictTargets[t].filter(x => x !== "triggeringPlayer");
  });
})();

// Hiaat 7 (big bang): nieuwe kaart- en speler-acties overal waar hun verwanten werken.
(function(){
  const cardNew = ["Destroy", "Sacrifice", "GainControl", "MoveToZone", "PutOnDeck"];
  const playerNew = ["Discard", "Seek", "CreateToken", "ShuffleDeck"];
  Object.keys(EFFECT_SUPPORT.triggers).forEach(t => {
    const list = EFFECT_SUPPORT.triggers[t];
    if (list.includes("Banish")) cardNew.forEach(a => { if (!list.includes(a)) list.push(a); });
    if (list.includes("Draw")) playerNew.forEach(a => { if (!list.includes(a)) list.push(a); });
  });
  cardNew.forEach(a => { EFFECT_SUPPORT.cardActions.push(a); if (!EFFECT_SUPPORT.abilityActions.includes(a)) EFFECT_SUPPORT.abilityActions.push(a); NO_VALUE_ACTIONS_EXTRA.push(a); });
  playerNew.forEach(a => { EFFECT_SUPPORT.directActions.push(a); if (!EFFECT_SUPPORT.abilityActions.includes(a)) EFFECT_SUPPORT.abilityActions.push(a); });
  NO_VALUE_ACTIONS_EXTRA.push("ShuffleDeck");
  EFFECT_SUPPORT.costs.push("SacrificeSelf", "Discard"); // Discard als kost: fase 1.2 (Bellows)
})();

/* -------------------------------------------------------------------------
   DRAFT- EN DECKBOUWEFFECTEN (Hiaat 2, big bang 2026-12-05): kaartveld `draftEffects[]`, NIET in effects[] (ze draaien niet
   in de arena maar in draft.html). Vormen:
     { kind:"draftPicks", count, themes:[...] }   "Draft 2 Fire cards": extra pick-rondes met enkel kaarten van die thema's
                                                    (themes leeg of ["random"] = elk thema).
     { kind:"seek", cardId, count }                "Seek 1 Burn": die kaart komt meteen in je deck (ook bij een gewone kaart:
                                                    Malicious Whispers "when you draft this card, seek a Gossip").
     { kind:"swap", fromCardId, toCardId }         Wizards: "Swap your Startle for Goldflower's Temper" (starter-kaart vervangen).
     { kind:"requires", cardId }                   "Requires Engagement": de kaart wordt enkel aangeboden als je die al hebt.
     { kind:"autoAdd" }                            Mouse: zodra ze aangeboden wordt, komt ze in je deck (naast je pick).
   ------------------------------------------------------------------------- */
const DRAFT_EFFECT_KINDS = ["draftPicks", "seek", "swap", "requires", "autoAdd"];
const DRAFT_EFFECT_LABELS = { draftPicks: "Draft N kaarten (thema)", seek: "Seek (kaart in je deck)", swap: "Swap (starter-kaart vervangen)", requires: "Requires (enkel na deze kaart)", autoAdd: "Komt automatisch in je deck als ze aangeboden wordt" };
function normalizeDraftEffect(raw){
  raw = (raw && typeof raw === "object") ? raw : {};
  const kind = DRAFT_EFFECT_KINDS.includes(raw.kind) ? raw.kind : "";
  const out = { ...raw, id: typeof raw.id === "string" && raw.id ? raw.id : uid(), kind: kind };
  if (kind === "draftPicks"){
    out.count = Math.max(0, toNum(raw.count, 1));
    out.themes = (Array.isArray(raw.themes) ? raw.themes : []).filter(t => THEME_LIST.includes(t) || t === "random");
  }
  if (kind === "seek") out.count = Math.max(0, toNum(raw.count, 1));
  return out;
}
function draftEffectsOf(card){
  return (card && Array.isArray(card.draftEffects) ? card.draftEffects : []).map(normalizeDraftEffect).filter(d => d.kind);
}
function draftEffectIssues(d, findCardFn){
  const issues = [];
  const find = typeof findCardFn === "function" ? findCardFn : () => null;
  if (!d || !DRAFT_EFFECT_KINDS.includes(d.kind)){ issues.push("Onbekende soort draft-effect."); return issues; }
  if (d.kind === "draftPicks" && !(d.count > 0)) issues.push("Aantal is 0.");
  if (d.kind === "seek"){ if (!d.cardId || !find(d.cardId)) issues.push("Geen (bestaande) kaart gekozen om te seeken."); if (!(d.count > 0)) issues.push("Aantal is 0."); }
  if (d.kind === "swap"){ if (!d.fromCardId || !find(d.fromCardId)) issues.push("Geen starter-kaart gekozen om te vervangen."); if (!d.toCardId || !find(d.toCardId)) issues.push("Geen nieuwe kaart gekozen."); }
  if (d.kind === "requires" && (!d.cardId || !find(d.cardId))) issues.push("Geen (bestaande) vereiste kaart gekozen.");
  return issues;
}
// Mag deze kaart aangeboden worden? (requires: de vereiste kaart zit al in owned = lijst van kaarten/ids)
function draftRequiresMet(card, owned){
  const ids = new Set((owned || []).map(c => (c && typeof c === "object") ? c.id : c));
  return draftEffectsOf(card).filter(d => d.kind === "requires").every(d => ids.has(d.cardId));
}
// Past een thema-filter op een kaart? (leeg of "random" = elk thema)
function draftThemeMatches(card, themes){
  const list = Array.isArray(themes) ? themes.filter(t => t !== "random") : [];
  return !list.length || (!!card && list.includes(card.theme));
}
// Gevolgen van een pick (pure functie): { steps:[{ kind:"card", themes, label }], seek:[kaarten], swaps:[{ from, to }] }.
// De aanroeper (draft.html) voegt de stappen in, de seek-kaarten aan het deck toe en vervangt de starter-kaarten.
function draftPickConsequences(card, findCardFn){
  const find = typeof findCardFn === "function" ? findCardFn : () => null;
  const out = { steps: [], seek: [], swaps: [] };
  draftEffectsOf(card).forEach(d => {
    if (d.kind === "draftPicks"){
      const themeTxt = (d.themes || []).filter(t => t !== "random").join("/") || "willekeurige";
      for (let i = 0; i < d.count; i++) out.steps.push({ kind: "card", themes: (d.themes || []).slice(), extra: true, label: `Draft ${d.count} ${themeTxt} kaart(en) (${card.name || "?"})`, extraIndex: i, extraCount: d.count });
    } else if (d.kind === "seek"){
      const c = find(d.cardId);
      if (c) for (let i = 0; i < d.count; i++) out.seek.push(c);
    } else if (d.kind === "swap"){
      const from = find(d.fromCardId), to = find(d.toCardId);
      if (from && to) out.swaps.push({ from: from, to: to });
    }
  });
  return out;
}
function draftAutoAdds(offer, chosen){
  return (offer || []).filter(c => c && c !== chosen && (!chosen || c.id !== chosen.id) && draftEffectsOf(c).some(d => d.kind === "autoAdd"));
}
// Wizards (Hiaat 2): "Swap your Startle for ... / Seek an Anxiety" gebeurt bij het starten van een spel, op het deck zelf
// (qty-map { cardId: aantal }). Enkel voor kaarten van type Wizard (Destinies deden hun seek/swap al tijdens de draft).
// Geeft { qty, notes } terug; muteert de invoer niet.
function applyWizardDeckEffects(qty, findCardFn){
  const find = typeof findCardFn === "function" ? findCardFn : () => null;
  const out = Object.assign({}, qty || {});
  const notes = [];
  Object.keys(qty || {}).forEach(id => {
    const card = find(id);
    if (!card || card.type !== "Wizard" || !(qty[id] > 0)) return;
    draftEffectsOf(card).forEach(d => {
      if (d.kind === "swap"){
        if ((out[d.fromCardId] || 0) > 0 && find(d.toCardId)){
          out[d.fromCardId] -= 1; if (!out[d.fromCardId]) delete out[d.fromCardId];
          out[d.toCardId] = (out[d.toCardId] || 0) + 1;
          notes.push(`${card.name}: ${(find(d.fromCardId) || {}).name || "?"} -> ${(find(d.toCardId) || {}).name || "?"}`);
        }
      } else if (d.kind === "seek" && find(d.cardId)){
        out[d.cardId] = (out[d.cardId] || 0) + (d.count || 1);
        notes.push(`${card.name}: seek ${d.count || 1}× ${(find(d.cardId) || {}).name || "?"}`);
      }
    });
  });
  return { qty: out, notes: notes };
}
