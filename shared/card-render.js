/* =========================================================================
   card-render.js — gedeelde logica voor het tekenen van een "kaart".
   Gebruikt door: cardbuilder.html en arena.html (en later council.html indien
   nodig). Laad dit bestand samen met card-render.css.

   Bevat:
     - PHASE_COLOR, TYPE_COLOR_VAR, TYPE_CONFIG  (kaarttype-configuratie)
     - escapeHtml(str)
     - buildCardFrameHtml(card)  → de volledige kaart (detail, mouse-over, editor, draft)
     - buildCardTileHtml(card)   → het kaartje (collectie); buildCardTileInner voor de hand in de arena
     - cardArtHtml, cardStatsHtml, cardCostHtml, cardNameHtml → de bouwstenen daarvan

   Deze module bewaart GEEN state en doet GEEN DOM-mounting zelf — dat blijft
   per app anders (renderPreview, collectie-grid, arena-bord, ...) en hoort
   dus in de app-specifieke bestanden thuis.

   Herkomst: dit was tot nog toe letterlijk gedupliceerde code in zowel
   cardbuilder.html als arena.html. Bij het samenvoegen bleek TYPE_CONFIG
   voor Destiny/Burden uiteen te zijn gegroeid (stats: true vs. false) —
   opgelost door hier bewust te kiezen voor stats: true (zoals Cardbuilder). */

const PHASE_COLOR = { Starter: "#9a9a9a", Apprentice: "#b08d57", Journeyman: "#c3c7d1", Master: "#d4af37" };

const TYPE_COLOR_VAR = {
  Wizard: "--c-wizard",
  Manifestation: "--c-manifestation",
  Incantation: "--c-incantation",
  Hex: "--c-hex",
  Destiny: "--c-destiny",
  Burden: "--c-burden"
};

// NB: `cost` hier is enkel WEERGAVE (toont/verbergt het kostveld en de pips). Welke types bij het casten
// ook echt betalen is een spelregel en staat in shared/game-mechanics.js (CAST_COST_TYPES / castPaysCost).
// Welke veldgroepen relevant zijn per kaarttype (stuurt enkel show/hide aan —
// er wordt niets afgedwongen en onderliggende data gaat nooit verloren bij verbergen).
const TYPE_CONFIG = {
  Wizard:        { theme:false, location:false, cost:false, stats:true  },
  Manifestation: { theme:true,  location:false, cost:true,  stats:true  },
  Incantation:   { theme:true,  location:false, cost:true,  stats:false },
  Hex:           { theme:true,  location:false, cost:true,  stats:false },
  Destiny:       { theme:false, location:true,  cost:false, stats:true  },
  Burden:        { theme:false, location:false, cost:true,  stats:true  }
};

function escapeHtml(str){
  return String(str)
    .replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;")
    .replace(/"/g,"&quot;").replace(/'/g,"&#39;"); // ook aanhalingstekens: de tekst belandt soms in een attribuut (title="…")
}

/* ---------- Bouwstenen (2026-12-15: de stijl van de arena, overal) ----------
   Alle kaarten in de app komen uit deze functies; de vormgeving staat in card-render.css. */
const CARD_STATS = [["body", "b", "Body"], ["mind", "m", "Mind"], ["soul", "s", "Soul"]]; // vaste volgorde, van boven naar beneden
const cardHasStat = (card, key) => !(card[key] === "" || card[key] === null || card[key] === undefined);

// Toont deze kaart een statkolom? Manifestations, Destinies en Wizards altijd (een ontbrekende stat = "-"); een ander type enkel als er een stat is.
function cardShowsStats(card){
  return ["Manifestation", "Destiny", "Wizard"].includes(card.type) || CARD_STATS.some(([k]) => cardHasStat(card, k));
}
// opts.mods = { body, mind, soul } (tijdelijk gewijzigd), opts.main = de stat die groot staat (kaart in het spel).
function cardStatHtml(card, key, opts){
  const [, cls, label] = CARD_STATS.find(x => x[0] === key), mod = (opts && opts.mods && parseInt(opts.mods[key], 10)) || 0;
  if (!cardHasStat(card, key)) return `<span class="${cls} no" title="Geen ${label}-stat">-</span>`;
  const v = mod ? Math.max(0, (parseInt(card[key], 10) || 0) + mod) : card[key];
  return `<span class="${cls}${opts && opts.main === key ? " main" : ""}${mod ? " mod" : ""}" title="${label}${mod ? ` (gedrukt ${escapeHtml(card[key])})` : ""}">${escapeHtml(v)}</span>`;
}
function cardStatsHtml(card, opts){
  return cardShowsStats(card) ? `<span class="wz-stats">${CARD_STATS.map(([k]) => cardStatHtml(card, k, opts)).join("")}</span>` : "";
}
function cardArtHtml(card, cls){
  const c = cls ? " " + cls : "";
  return card.image ? `<span class="wz-art${c}" style="background-image:url('${String(card.image).replace(/['"\\<>]/g, "")}')"></span>`
    : `<span class="wz-art none th-${String(card.theme || "").replace(/[^A-Za-z]/g, "")}${c}"></span>`;
}
// Kosten als kaarsen en druppels; vanaf 4 een voorwerp met het getal ernaast.
function cardCostHtml(card, show){
  const cfg = TYPE_CONFIG[card.type] || TYPE_CONFIG.Manifestation, a = parseInt(card.actionCost, 10) || 0, s = parseInt(card.spiteCost, 10) || 0;
  if ((!cfg.cost && !show) || (a <= 0 && s <= 0)) return "";
  const n = (v, cls) => v <= 0 ? "" : v <= 3 ? `<i class="${cls}"></i>`.repeat(v) : `<i class="${cls}"></i><b>${v}</b>`;
  const t = [a > 0 ? `${a} Action${a > 1 ? "s" : ""}` : "", s > 0 ? `${s} Spite` : ""].filter(Boolean).join(" + ");
  return `<span class="wz-cost" role="img" aria-label="Kost: ${t}" title="Kost: ${t}">${n(a, "a")}${n(s, "d")}</span>`;
}
const cardNameHtml = (card, extra) => `<span class="wz-nm${String(card.name || "").length > 22 ? " long" : ""}">${escapeHtml(card.name || "(naamloos)")}${extra || ""}</span>`;
const cardTypeClass = (card) => "wz-tc-" + String(card.type || "").replace(/[^A-Za-z]/g, "");

// Het kaartje (collectie, hand). De tegel zelf is de omhulling; de arena zet er zijn eigen knop rond (buildCardTileInner).
function buildCardTileInner(card, opts){
  return cardCostHtml(card) + cardArtHtml(card) + cardStatsHtml(card, opts) + cardNameHtml(card, `<small>${escapeHtml(card.type || "")}</small>`);
}
function buildCardTileHtml(card, opts){
  return `<div class="wz-tile ${cardTypeClass(card)}">${buildCardTileInner(card, opts)}</div>`;
}

// De volledige kaart: detail, mouse-over, editor, draft. Wordt langer als de tekst dat vraagt.
function buildCardFrameHtml(card){
  const cfg = TYPE_CONFIG[card.type] || TYPE_CONFIG.Manifestation;
  // Subtype(s) naast het hoofdtype ("Manifestation, Minion"), dan het thema of de locatie. Rarity, draftLegal en effects staan bewust NOOIT
  // op de kaart: dat zijn interne velden.
  const line = [card.type].concat(Array.isArray(card.subtypes) ? card.subtypes : []).map(escapeHtml).join(", ");
  const sub = cfg.theme && card.theme ? card.theme : cfg.location && card.location ? card.location : "";
  const stats = cardShowsStats(card) ? `<div class="wz-stats card-stats">${CARD_STATS.map(([k, , label]) => `<div class="stat">${cardStatHtml(card, k)}${label}</div>`).join("")}</div>` : "";
  // Slumber: automatisch afgeleide keyword-regel op basis van het geprinte getal (0 = geen), bewust niet getypt in gameText.
  // ROADMAP 3.1: keywords krijgen hun uitleg als tooltip (rules-glossary.js + rules-text.js; zonder die bestanden gewoon tekst).
  const kw = (html) => (typeof annotateRulesText === "function") ? annotateRulesText(html) : html;
  return `
    <div class="card-frame ${cardTypeClass(card)}">
      <div class="card-inner">
        ${cardCostHtml(card)}${cardArtHtml(card, "card-art")}${stats}
        <div class="card-name-banner">${escapeHtml(card.name || "") || "&nbsp;"}</div>
        <div class="card-type-ribbon">${line}${sub ? ` (${escapeHtml(sub)})` : ""}</div>
        ${card.slumber > 0 ? `<div class="card-keyword-line"><strong>${kw("Slumber")} ${escapeHtml(card.slumber)}</strong></div>` : ""}
        ${card.gameText ? `<div class="card-text">${kw(escapeHtml(card.gameText))}</div>` : ""}
        ${card.flavorText ? `<div class="card-flavor">${escapeHtml(card.flavorText)}</div>` : ""}
        ${card.phase ? `<div class="card-phase-strip" style="background:${PHASE_COLOR[card.phase] || "#9a9a9a"};">${escapeHtml(card.phase)}</div>` : ""}
      </div>
    </div>
  `;
}

/* ---------- Zwevende hover-preview ----------
   Generieke helper (o.a. gebruikt in de deck-tabel en de arena) om op hover
   een volledige kaart te tonen naast de aanwijzer. Eenmalig aan <body>
   gehangen. */
let cardPreviewEl = null;
function ensureCardPreviewEl(){
  if (!cardPreviewEl){
    cardPreviewEl = document.createElement("div");
    cardPreviewEl.id = "card-hover-preview";
    document.body.appendChild(cardPreviewEl);
  }
  return cardPreviewEl;
}

// note (optioneel): een regel gewone tekst onder de kaart (bv. status en laatste wijziging).
function showCardPreview(triggerEl, card, note){
  if (!card) return;
  const el = ensureCardPreviewEl();
  // ROADMAP 3.1: met de spelregels geladen staat de uitleg van de keywords naast de kaart.
  el.innerHTML = (typeof buildCardPreviewHtml === "function") ? buildCardPreviewHtml(card) : buildCardFrameHtml(card);
  if (note) el.insertAdjacentHTML("beforeend", `<div class="card-preview-note">${escapeHtml(note)}</div>`);
  el.style.display = "block"; el.style.zoom = 1;
  const tr = triggerEl.getBoundingClientRect();
  requestAnimationFrame(() => {
    // Een lange kaart wordt verkleind tot ze in het venster past.
    const h = el.offsetHeight + 24, z = Math.min(1, window.innerHeight / h); el.style.zoom = z;
    const r = { width: el.offsetWidth * z, height: el.offsetHeight * z };
    let x = tr.right + 14;
    let y = tr.top;
    if (x + r.width > window.innerWidth - 8) x = tr.left - r.width - 14;
    if (x < 8) x = 8;
    if (y + r.height > window.innerHeight - 8) y = window.innerHeight - r.height - 8;
    if (y < 8) y = 8;
    el.style.left = x / z + "px";
    el.style.top = Math.max(14, y) / z + "px";
  });
}

function hideCardPreview(){
  if (cardPreviewEl) cardPreviewEl.style.display = "none";
}

/* prepareCardImage (Claude, 2026-12-04): verkleint een geüploade kaartafbeelding
   vóór ze als data-URI in de kaart komt, zodat de database niet opnieuw opzwelt
   tussen twee runs van afbeeldingen-migratie.js. Langste zijde max 1000 px, JPEG
   0.85. Een kleine PNG (< 400 kB, mogelijk transparant) en een GIF blijven
   ongewijzigd. Gebruikt door cardbuilder.html en Wizards_Mobile.html. */
function prepareCardImage(file, cb){
  const MAX_SIDE = 1000, QUALITY = 0.85, KEEP_PNG_UNDER = 400 * 1024;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = reader.result;
    if (file.type === "image/gif" || (file.type === "image/png" && file.size < KEEP_PNG_UNDER)) { cb(dataUrl); return; }
    const img = new Image();
    img.onload = () => {
      const ratio = Math.min(MAX_SIDE / img.width, MAX_SIDE / img.height, 1);
      const w = Math.max(1, Math.round(img.width * ratio)), h = Math.max(1, Math.round(img.height * ratio));
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, w, h); // transparantie -> wit i.p.v. zwart
      ctx.drawImage(img, 0, 0, w, h);
      const out = canvas.toDataURL("image/jpeg", QUALITY);
      cb(out.length < dataUrl.length ? out : dataUrl);
    };
    img.onerror = () => cb(dataUrl);
    img.src = dataUrl;
  };
  reader.readAsDataURL(file);
}
