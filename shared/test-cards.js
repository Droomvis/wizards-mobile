/* shared/test-cards.js — ingebouwde testkaarten (ROADMAP Fase 2.1, 2026-12-06).
   ==========================================================================================
   Kaarten om het tempo van het spel te meten zonder de echte collectie te vervuilen:
   - ze staan enkel in de code, NIET in wizards-cards.json op Drive (worden nooit opgeslagen);
   - id's beginnen met "test-", naam met "TEST ", tag "TEST", isTestCard: true;
   - elke client kent ze (ze zitten in de code), dus ook in multiplayer werken testdecks.
   De arena zoekt een kaart eerst in de collectie en daarna hier (findCard in arena.html).
   Elke testkaart gebruikt enkel effecten die de engine al uitvoert (zie EFFECT_SUPPORT in card-data.js) en
   doelwitten zonder keuze ("opponent"/"controller"), zodat ook de bot ze kan spelen.
   Een kaart toevoegen: een object in TEST_CARD_DEFS; tools/tests/tests-bot.js controleert dat effectIssues leeg is.
   Laden NA shared/card-data.js (normalizeCard). */

const TEST_CARD_DEFS = [
  { id: "test-bolt", name: "TEST Bolt", type: "Incantation", actionCost: 1, spiteCost: 0,
    gameText: "Deal 1 Body damage to target opponent.",
    effects: [ { kind: "trigger", trigger: "OnResolve", action: "Damage", target: "opponent", value: 1, damageType: "body" } ] },
  { id: "test-mind-bolt", name: "TEST Mind Bolt", type: "Incantation", actionCost: 1, spiteCost: 0,
    gameText: "Deal 1 Mind damage to target opponent.",
    effects: [ { kind: "trigger", trigger: "OnResolve", action: "Damage", target: "opponent", value: 1, damageType: "mind" } ] },
  { id: "test-soul-bolt", name: "TEST Soul Bolt", type: "Incantation", actionCost: 1, spiteCost: 0,
    gameText: "Deal 1 Soul damage to target opponent.",
    effects: [ { kind: "trigger", trigger: "OnResolve", action: "Damage", target: "opponent", value: 1, damageType: "soul" } ] },
  { id: "test-spark", name: "TEST Spark", type: "Hex", actionCost: 0, spiteCost: 1,
    gameText: "Deal 1 Body damage to target opponent.",
    effects: [ { kind: "trigger", trigger: "OnResolve", action: "Damage", target: "opponent", value: 1, damageType: "body" } ] },
  { id: "test-draw-two", name: "TEST Draw 2", type: "Incantation", actionCost: 1, spiteCost: 0,
    gameText: "Draw 2 cards.",
    effects: [ { kind: "trigger", trigger: "OnResolve", action: "Draw", target: "controller", value: 2 } ] },
  { id: "test-ward", name: "TEST Ward", type: "Incantation", actionCost: 1, spiteCost: 0,
    gameText: "Gain 2 Body shield.",
    effects: [ { kind: "trigger", trigger: "OnResolve", action: "ModifyShield", target: "controller", value: 2, damageType: "body" } ] },
  { id: "test-brute", name: "TEST Brute", type: "Manifestation", subtypes: ["Minion"], actionCost: 1, spiteCost: 0,
    body: 2, mind: 1, soul: 1, slumber: 1,
    gameText: "Minion. Exhaust: deal damage equal to this card's stat in its zone." },
  { id: "test-blank", name: "TEST Blank", type: "Incantation", actionCost: 1, spiteCost: 0,
    gameText: "Does nothing. (Baseline for tempo tests.)" },
  { id: "test-chore", name: "TEST Chore", type: "Burden", actionCost: 1, spiteCost: 0,
    gameText: "Costs one Action. Does nothing." }
];

let _testCardsCache = null;

// Alle testkaarten, genormaliseerd zoals elke kaart uit de collectie (eenmalig berekend).
function getTestCards(){
  if (_testCardsCache) return _testCardsCache;
  _testCardsCache = TEST_CARD_DEFS.map(def => {
    const c = normalizeCard(Object.assign({ theme: "", location: "", phase: "", status: "In Design", flavorText: "",
      image: "", tags: ["TEST"], draftLegal: false, createdBy: "test-cards.js" }, def));
    c.isTestCard = true;
    return c;
  });
  return _testCardsCache;
}

function findTestCard(id){
  if (typeof id !== "string" || id.indexOf("test-") !== 0) return null;
  return getTestCards().find(c => c.id === id) || null;
}

function isTestCardId(id){ return typeof id === "string" && id.indexOf("test-") === 0 && !!findTestCard(id); }

// Testdecks voor de deckkeuze in de arena: 30 keer elke testkaart, en een gemengd deck met ballast (Burdens en lege kaarten). Dat laatste ligt
// dichter bij een echt deck: een deck van 30 dezelfde kaarten heeft geen verdunning en doet dus elke beurt precies hetzelfde.
const TEST_MIXED_DECK = { "test-bolt": 8, "test-mind-bolt": 3, "test-soul-bolt": 3, "test-brute": 6, "test-draw-two": 2, "test-ward": 2, "test-blank": 2, "test-chore": 4 };
function getTestDecks(){
  return [{ id: "test:gemengd", name: "TEST Gemengd", qty: Object.assign({}, TEST_MIXED_DECK) }]
    .concat(getTestCards().map(c => ({ id: "test:" + c.id, name: c.name + " ×30", qty: { [c.id]: 30 } })));
}
function findTestDeck(id){ return (typeof id === "string" && id.indexOf("test:") === 0 && getTestDecks().find(d => d.id === id)) || null; }
