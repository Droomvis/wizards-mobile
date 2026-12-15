/* =========================================================================
   card-editor.js — de effecten-editor van een kaart, gedeeld door de desktop-Kaartbuilder (cardbuilder.html) en de
   mobiele app (Wizards_Mobile.html). ROADMAP 3.6 (2026-12-06): vroeger had elke pagina haar eigen editor en liep de
   mobiele achter (geen duration, eventBy/eventType, targetFilter, holdWhile, kosten, statics ...). Nu dezelfde code.

   Inhoud (verhuisd uit cardbuilder.html, gedrag ongewijzigd):
     - expressie-editor (valueExpr / whenExpr / targetFilter): buildExprBlock, mountValueEditor, mountCondEditor, ...
     - effecten (triggers en activated abilities, kosten, big-bang-velden): renderEffectsList, buildEffectRowEl,
       refreshEffectRowSupport, addEffect, removeEffect, syncEffectsFromForm
     - passieve effecten (statics): renderStaticsList, buildStaticRowEl, refreshStaticRowWarnings, addStatic,
       removeStatic, syncStaticsFromForm

   De pagina koppelt zich met setupCardEditor({ getCard, findCard, getCollection, syncFromForm, renderPreview, autosave }) en heeft in
   haar formulier #effects-list, #btn-add-effect, en (optioneel) #statics-list en #btn-add-static. Bij een input-event op
   het formulier roept ze cardEditorOnFormInput(e) aan (werkt de ⚠-meldingen van de gewijzigde rij bij).
   Laden na card-data.js en card-render.js (escapeHtml). Stijlen: shared/card-editor.css.
   ========================================================================= */

let ceHost = { getCard: () => null, findCard: () => null, getCollection: () => [], syncFromForm(){}, renderPreview(){}, autosave(){} };
function ceCard(){ return ceHost.getCard ? ceHost.getCard() : null; }
function ceCollection(){ const c = ceHost.getCollection ? ceHost.getCollection() : null; return Array.isArray(c) ? c : []; }

function setupCardEditor(host){
  ceHost = Object.assign({}, ceHost, host || {});
  const addEff = document.getElementById("btn-add-effect");
  if (addEff && !addEff.dataset.ceBound){ addEff.dataset.ceBound = "1"; addEff.addEventListener("click", addEffect); }
  const addSt = document.getElementById("btn-add-static");
  if (addSt && !addSt.dataset.ceBound){ addSt.dataset.ceBound = "1"; addSt.addEventListener("click", addStatic); }
}

// De ⚠-melding over de kaart zelf (cardIssues in card-data.js) in #card-issues; de pagina roept dit aan bij elke preview.
function renderCardIssues(card){
  const box = document.getElementById("card-issues");
  if (!box) return;
  const issues = cardIssues(card);
  box.style.display = issues.length ? "" : "none";
  box.innerHTML = "";
  issues.forEach(t => { const d = document.createElement("div"); d.textContent = "⚠ " + t; box.appendChild(d); });
}

// Na een input-event in het kaartformulier (en na ceHost.syncFromForm): de ⚠-meldingen van de gewijzigde rij bijwerken.
function cardEditorOnFormInput(e){
  const t = e && e.target && e.target.closest ? e.target : null;
  if (!t) return;
  const card = ceCard();
  if (!card) return;
  const sRow = t.closest(".static-row");
  if (sRow){
    const s = (card.statics || []).find(x => x.id === sRow.dataset.staticId);
    if (s) refreshStaticRowWarnings(sRow, s);
  }
  const eRow = t.closest(".effect-row");
  if (eRow){
    const eff = (card.effects || []).find(x => x.id === eRow.dataset.effectId);
    if (eff) refreshEffectRowSupport(eRow, eff);
  }
}

// ---------- Expressie-editor (Expressietaal-specificatie Stap 4, 2026-12-04) ----------
// Keuzelijsten voor valueExpr / whenExpr / targetFilter (geen vrije tekst, besluit 1). De editor wijzigt de expressie in
// place en roept set() aan; describeExpr (shared/card-data.js) toont de leesbare tekst, exprIssues de ⚠'s (via
// effectIssues/staticIssues). De arena past ze nog NIET toe (Stap 5-7): de ⚠'s zeggen dat.
const EXPR_VALUE_KINDS = [
  ["number", "Vast getal"], ["stat", "Stat van een speler"], ["shield", "Schild van een speler"], ["counter", "Teller (Spite/Actions)"],
  ["count", "Aantal kaarten in een zone"], ["cardStat", "Stat van een kaart (doelwit/bron)"], ["timeCounters", "Time Counters op een kaart"],
  ["prev", "Uitkomst van de vorige actie"], ["choice", "⚠ Keuze van de speler (hiaat 7)"], ["event", "⚠ Gebeurtenis: aantal (hiaat 3)"],
  ["add", "Optellen (a + b)"], ["sub", "Aftrekken (a − b)"], ["mul", "Vermenigvuldigen (a × b)"], ["min", "Minimum van a en b"],
  ["max", "Maximum van a en b"], ["diff", "Verschil (a − b, anders 0)"]
];
const EXPR_COND_KINDS = [
  ["cmp", "Vergelijking"], ["status", "Status van een speler"], ["match", "Kaart voldoet aan filter"],
  ["all", "Alle van (EN)"], ["any", "Minstens één van (OF)"], ["not", "Niet"]
];
const EXPR_WHO_LABELS = { self: "Jij (controller)", opponent: "Tegenstander", triggering: "Speler van de gebeurtenis" };
const EXPR_STAT_LABELS = { body: "Body", mind: "Mind", soul: "Soul" };
const EXPR_COUNTER_LABELS = { spite: "Spite", actions: "Actions" };
const EXPR_ZONE_LABELS = { hand: "Hand", deck: "Deck", discard: "Discard", banished: "Banished", inPlay: "In play (alle zones)", inPlayBody: "In play: Body-zone", inPlayMind: "In play: Mind-zone", inPlaySoul: "In play: Soul-zone" };
const EXPR_OF_LABELS = { target: "Doelwit", source: "Bron (deze kaart)" };
const EXPR_STATUS_PICK_LABELS = { vulnerable: "Vulnerable (Body-schild 0)", confused: "Confused (Mind-schild 0)", forlorn: "Forlorn (Soul-schild 0)", resting: "⚠ Aan het rusten (enkel binnen een rust-trigger)" };
const EXPR_SUBJECT_PICK_LABELS = { "target": "Doelwit", "source": "Bron (deze kaart)", "event.card": "⚠ Kaart van de gebeurtenis (hiaat 3)", "event.source": "⚠ Bron van de gebeurtenis (hiaat 3)" };
const EXPR_OP_PICK_LABELS = { "=": "=", "!=": "≠", "<": "<", "<=": "≤", ">": ">", ">=": "≥" };
const EXPR_FIELD_PICK_LABELS = { actionCost: "Action-kost", spiteCost: "Spite-kost", body: "Body", mind: "Mind", soul: "Soul" };
const exprOpts = (list, labels) => list.map(v => [v, (labels && labels[v]) || v]);

function exprDefaultValue(kind){
  switch (kind){
    case "number": return 1;
    case "stat": return { stat: { who: "self", key: "mind" } };
    case "shield": return { shield: { who: "self", key: "body" } };
    case "counter": return { counter: { who: "self", key: "spite" } };
    case "count": return { count: { who: "self", zone: "hand", filter: {} } };
    case "cardStat": return { cardStat: { of: "target", key: "body" } };
    case "timeCounters": return { timeCounters: { of: "target" } };
    case "prev": return { prev: true };
    case "choice": return { choice: "" };
    case "event": return { event: "amount" };
  }
  return { [kind]: [1, 1] }; // rekenen
}
function exprDefaultCond(kind){
  switch (kind){
    case "cmp": return { cmp: { op: ">", a: { stat: { who: "self", key: "mind" } }, b: 0 } };
    case "status": return { status: { who: "self", is: "vulnerable" } };
    case "match": return { match: { subject: "target", filter: {} } };
    case "all": return { all: [] };
    case "any": return { any: [] };
    case "not": return { not: { status: { who: "self", is: "vulnerable" } } };
  }
  return { status: { who: "self", is: "vulnerable" } };
}
const exprIsObj = (x) => !!x && typeof x === "object" && !Array.isArray(x);
// Welke soort is deze expressie? null = onbekend of kapot (de editor toont dan de ruwe JSON, niets gaat verloren).
function exprValueKind(e){
  if (typeof e === "number") return "number";
  if (!exprIsObj(e)) return null;
  const keys = Object.keys(e);
  if (keys.length !== 1) return null;
  const k = keys[0], a = e[k];
  if (EXPR_ARITH_KEYS.includes(k)) return (Array.isArray(a) && a.length === 2) ? k : null;
  if (["stat", "shield", "counter", "count", "cardStat", "timeCounters"].includes(k)) return exprIsObj(a) ? k : null;
  if (k === "prev") return "prev";
  if (k === "choice") return typeof a === "string" ? k : null;
  if (k === "event") return typeof a === "string" ? k : null;
  return null;
}
function exprCondKind(e){
  if (!exprIsObj(e)) return null;
  const keys = Object.keys(e);
  if (keys.length !== 1) return null;
  const k = keys[0], a = e[k];
  if (k === "all" || k === "any") return Array.isArray(a) ? k : null;
  if (k === "cmp" || k === "status" || k === "match" || k === "not") return exprIsObj(a) ? k : null;
  return null;
}

function exprSelect(options, current, onPick){
  const s = document.createElement("select");
  s.className = "expr-sel";
  if (!options.some(o => o[0] === current)){
    const o = document.createElement("option");
    o.value = current === undefined || current === null ? "" : String(current);
    o.textContent = "⚠ " + (o.value === "" ? "— kies —" : o.value + " (ongeldig)");
    o.selected = true;
    s.appendChild(o);
  }
  options.forEach(([v, l]) => {
    const o = document.createElement("option");
    o.value = v; o.textContent = l; if (v === current) o.selected = true;
    s.appendChild(o);
  });
  s.addEventListener("change", () => onPick(s.value));
  return s;
}
function exprField(body, text, el){
  const f = document.createElement("label");
  f.className = "expr-f";
  f.appendChild(document.createTextNode(text + " "));
  f.appendChild(el);
  body.appendChild(f);
}
function exprRawJson(box, e){
  const c = document.createElement("code");
  c.className = "expr-raw";
  let t; try { t = JSON.stringify(e); } catch (x) { t = String(e); }
  c.textContent = "⚠ onbekende of onvolledige expressie (blijft bewaard): " + t;
  box.appendChild(c);
}
function exprButton(text, onClick, cls){
  const b = document.createElement("button");
  b.type = "button"; b.className = "btn " + (cls || "expr-btn"); b.textContent = text;
  b.addEventListener("click", onClick);
  return b;
}

// WAARDE-editor. set(nieuweExpressie) wordt na elke wijziging aangeroepen.
function mountValueEditor(box, expr, set){
  box.innerHTML = ""; box.className = "expr-node";
  const kind = exprValueKind(expr);
  box.appendChild(exprSelect(EXPR_VALUE_KINDS, kind === null ? "" : kind, (k) => { if (!k) return; const e = exprDefaultValue(k); set(e); mountValueEditor(box, e, set); }));
  const body = document.createElement("div");
  body.className = "expr-body";
  box.appendChild(body);
  if (kind === null){ exprRawJson(body, expr); return; }
  if (kind === "number"){
    const n = document.createElement("input");
    n.type = "number"; n.step = "1"; n.className = "expr-num"; n.value = expr;
    n.addEventListener("input", () => { expr = toNum(n.value, 0); set(expr); });
    body.appendChild(n);
    return;
  }
  const a = expr[kind];
  const changed = () => set(expr);
  if (EXPR_ARITH_KEYS.includes(kind)){
    [0, 1].forEach(i => {
      const child = document.createElement("div");
      const wrap = document.createElement("div");
      wrap.className = "expr-child";
      const lab = document.createElement("span"); lab.className = "expr-child-label"; lab.textContent = i === 0 ? "a" : "b";
      wrap.appendChild(lab); wrap.appendChild(child); body.appendChild(wrap);
      mountValueEditor(child, a[i], (ne) => { a[i] = ne; changed(); });
    });
    return;
  }
  switch (kind){
    case "stat": case "shield":
      exprField(body, "van", exprSelect(exprOpts(EXPR_WHO_LIST, EXPR_WHO_LABELS), a.who, v => { a.who = v; changed(); }));
      exprField(body, kind === "stat" ? "stat" : "schild", exprSelect(exprOpts(EXPR_STAT_KEYS, EXPR_STAT_LABELS), a.key, v => { a.key = v; changed(); }));
      break;
    case "counter":
      exprField(body, "van", exprSelect(exprOpts(EXPR_WHO_LIST, EXPR_WHO_LABELS), a.who, v => { a.who = v; changed(); }));
      exprField(body, "teller", exprSelect(exprOpts(EXPR_COUNTER_KEYS, EXPR_COUNTER_LABELS), a.key, v => { a.key = v; changed(); }));
      break;
    case "count": {
      exprField(body, "van", exprSelect(exprOpts(EXPR_WHO_LIST, EXPR_WHO_LABELS), a.who, v => { a.who = v; changed(); }));
      exprField(body, "zone", exprSelect(exprOpts(EXPR_COUNT_ZONES, EXPR_ZONE_LABELS), a.zone, v => { a.zone = v; changed(); }));
      const fbox = document.createElement("div");
      body.appendChild(fbox);
      mountFilterEditor(fbox, a.filter, (f) => { a.filter = f; changed(); }, "Telt enkel kaarten die voldoen aan");
      break;
    }
    case "cardStat":
      exprField(body, "van", exprSelect(exprOpts(EXPR_OF_LIST, EXPR_OF_LABELS), a.of, v => { a.of = v; changed(); }));
      exprField(body, "stat", exprSelect(exprOpts(EXPR_STAT_KEYS, EXPR_STAT_LABELS), a.key, v => { a.key = v; changed(); }));
      break;
    case "timeCounters":
      exprField(body, "op", exprSelect(exprOpts(EXPR_OF_LIST, EXPR_OF_LABELS), a.of, v => { a.of = v; changed(); }));
      break;
    case "choice": {
      const t = document.createElement("input");
      t.type = "text"; t.className = "expr-text"; t.value = a; t.placeholder = "naam van de keuze";
      t.addEventListener("input", () => { expr.choice = t.value; changed(); });
      exprField(body, "keuze", t);
      break;
    }
    case "prev": case "event": {
      const s = document.createElement("span"); s.className = "expr-note";
      s.textContent = kind === "prev" ? "de hoeveelheid die de vorige actie van deze kaart echt uitvoerde" : "het aantal van de gebeurtenis (bv. de schade)";
      body.appendChild(s);
      break;
    }
  }
}

// FILTER-editor (past een kaart?): type/thema met vinkjes, subtype/naam als kommalijst, vergelijkingen op kost/stats.
function mountFilterEditor(box, filter, set, title){
  box.innerHTML = ""; box.className = "expr-node expr-filter";
  const valid = filter === undefined || filter === null || exprIsObj(filter);
  const state = Object.assign({}, valid && filter ? filter : {});
  const head = document.createElement("div");
  head.className = "expr-note";
  head.textContent = (title || "Filter") + (Object.keys(state).length ? "" : " (nu: elke kaart)");
  box.appendChild(head);
  if (!valid){ exprRawJson(box, filter); }
  const commit = () => {
    const out = Object.assign({}, state);
    ["type", "subtype", "theme", "name"].forEach(k => { if (Array.isArray(out[k]) && !out[k].length) delete out[k]; });
    if (Array.isArray(out.cmp) && !out.cmp.length) delete out.cmp;
    set(out);
    return out;
  };
  const checks = (key, label, list, optLabel) => {
    const wrap = document.createElement("div");
    wrap.className = "expr-checks";
    const cur = Array.isArray(state[key]) ? state[key] : [];
    const extras = cur.filter(x => !list.includes(x));
    const lab = document.createElement("span"); lab.className = "expr-child-label"; lab.textContent = label;
    wrap.appendChild(lab);
    const boxes = list.map(v => {
      const l = document.createElement("label"); l.className = "expr-check";
      const c = document.createElement("input"); c.type = "checkbox"; c.checked = cur.includes(v);
      c.addEventListener("change", () => { state[key] = boxes.filter(b => b.c.checked).map(b => b.v).concat(extras); commit(); });
      l.appendChild(c); l.appendChild(document.createTextNode(" " + ((optLabel && optLabel[v]) || v)));
      wrap.appendChild(l);
      return { v, c };
    });
    box.appendChild(wrap);
  };
  const list = (key, label, placeholder) => {
    const t = document.createElement("input");
    t.type = "text"; t.className = "expr-text";
    t.value = Array.isArray(state[key]) ? state[key].join(", ") : ""; t.placeholder = placeholder;
    t.addEventListener("input", () => { state[key] = t.value.split(",").map(s => s.trim()).filter(Boolean); commit(); });
    const wrap = document.createElement("div"); wrap.className = "expr-body";
    exprField(wrap, label, t);
    box.appendChild(wrap);
  };
  checks("type", "type", TYPE_LIST.concat(["Spell"]), { Spell: "Spell (Incantation of Hex)" });
  checks("theme", "thema", THEME_LIST);
  list("subtype", "subtype (komma = of)", "bv. Minion, Structure");
  list("name", "naam (komma = of)", "bv. Distraction");
  (Array.isArray(state.cmp) ? state.cmp : []).forEach((c, i) => {
    const bad = !exprIsObj(c);
    const row = document.createElement("div"); row.className = "expr-cmp-row";
    if (bad){ exprRawJson(row, c); }
    else {
      row.appendChild(exprSelect(exprOpts(EXPR_FILTER_CMP_FIELDS, EXPR_FIELD_PICK_LABELS), c.field, v => { c.field = v; commit(); }));
      row.appendChild(exprSelect(exprOpts(EXPR_CMP_OPS, EXPR_OP_PICK_LABELS), c.op, v => { c.op = v; commit(); }));
      const vb = document.createElement("div"); row.appendChild(vb);
      mountValueEditor(vb, c.value, (ne) => { c.value = ne; commit(); });
    }
    row.appendChild(exprButton("✕", () => { state.cmp = state.cmp.filter((x, j) => j !== i); const out = commit(); mountFilterEditor(box, out, set, title); }, "expr-btn expr-x"));
    box.appendChild(row);
  });
  box.appendChild(exprButton("+ Vergelijking (kost/stat)", () => {
    state.cmp = (Array.isArray(state.cmp) ? state.cmp : []).concat([{ field: "soul", op: ">", value: 0 }]);
    const out = commit(); mountFilterEditor(box, out, set, title);
  }));
}

// CONDITIE-editor.
function mountCondEditor(box, expr, set){
  box.innerHTML = ""; box.className = "expr-node";
  const kind = exprCondKind(expr);
  box.appendChild(exprSelect(EXPR_COND_KINDS, kind === null ? "" : kind, (k) => { if (!k) return; const e = exprDefaultCond(k); set(e); mountCondEditor(box, e, set); }));
  const body = document.createElement("div");
  body.className = "expr-body";
  box.appendChild(body);
  if (kind === null){ exprRawJson(body, expr); return; }
  const a = expr[kind];
  const changed = () => set(expr);
  switch (kind){
    case "cmp": {
      const wa = document.createElement("div"), wb = document.createElement("div");
      const ca = document.createElement("div"); ca.className = "expr-child"; ca.appendChild(wa);
      const cb = document.createElement("div"); cb.className = "expr-child"; cb.appendChild(wb);
      body.appendChild(ca);
      body.appendChild(exprSelect(exprOpts(EXPR_CMP_OPS, EXPR_OP_PICK_LABELS), a.op, v => { a.op = v; changed(); }));
      body.appendChild(cb);
      mountValueEditor(wa, a.a, (ne) => { a.a = ne; changed(); });
      mountValueEditor(wb, a.b, (ne) => { a.b = ne; changed(); });
      break;
    }
    case "status":
      exprField(body, "wie", exprSelect(exprOpts(EXPR_WHO_LIST, EXPR_WHO_LABELS), a.who, v => { a.who = v; changed(); }));
      exprField(body, "is", exprSelect(exprOpts(EXPR_STATUS_LIST, EXPR_STATUS_PICK_LABELS), a.is, v => { a.is = v; changed(); }));
      break;
    case "match": {
      exprField(body, "kaart", exprSelect(exprOpts(EXPR_MATCH_SUBJECTS, EXPR_SUBJECT_PICK_LABELS), a.subject, v => { a.subject = v; changed(); }));
      const fb = document.createElement("div"); body.appendChild(fb);
      mountFilterEditor(fb, a.filter, (f) => { a.filter = f; changed(); }, "is een kaart die voldoet aan");
      break;
    }
    case "all": case "any": {
      a.forEach((c, i) => {
        const wrap = document.createElement("div"); wrap.className = "expr-child";
        const cbox = document.createElement("div"); wrap.appendChild(cbox);
        wrap.appendChild(exprButton("✕", () => { a.splice(i, 1); changed(); mountCondEditor(box, expr, set); }, "expr-btn expr-x"));
        body.appendChild(wrap);
        mountCondEditor(cbox, c, (ne) => { a[i] = ne; changed(); });
      });
      body.appendChild(exprButton("+ Conditie toevoegen", () => { a.push(exprDefaultCond("status")); changed(); mountCondEditor(box, expr, set); }));
      if (!a.length){
        const s = document.createElement("span"); s.className = "expr-note";
        s.textContent = kind === "all" ? "leeg = altijd waar" : "leeg = nooit waar";
        body.appendChild(s);
      }
      break;
    }
    case "not": {
      const cbox = document.createElement("div"); cbox.className = "expr-child";
      const inner = document.createElement("div"); cbox.appendChild(inner); body.appendChild(cbox);
      mountCondEditor(inner, a, (ne) => { expr.not = ne; changed(); });
      break;
    }
  }
}

// Een blok met label, "+ toevoegen"-knop of de editor + "= leesbare tekst" + Verwijder. opts: { label, kind: "value"|"cond"|"filter",
// addLabel, get(), set(expr|undefined), make(), after() }.
function buildExprBlock(opts){
  const wrap = document.createElement("div");
  wrap.className = "expr-block";
  const render = () => {
    wrap.innerHTML = "";
    const head = document.createElement("div");
    head.className = "expr-head";
    const lab = document.createElement("span"); lab.className = "expr-label"; lab.textContent = opts.label;
    head.appendChild(lab);
    wrap.appendChild(head);
    const cur = opts.get();
    if (cur === undefined){
      head.appendChild(exprButton(opts.addLabel, () => { opts.set(opts.make()); opts.after(); render(); }));
      return;
    }
    head.appendChild(exprButton("Verwijder", () => { opts.set(undefined); opts.after(); render(); }, "expr-btn expr-x"));
    const host = document.createElement("div");
    wrap.appendChild(host);
    const desc = document.createElement("div");
    desc.className = "expr-desc";
    const refreshDesc = () => { desc.textContent = "= " + describeExpr(opts.get(), opts.kind); };
    const onSet = (e) => { opts.set(e); refreshDesc(); opts.after(); };
    if (opts.kind === "value") mountValueEditor(host, cur, onSet);
    else if (opts.kind === "cond") mountCondEditor(host, cur, onSet);
    else mountFilterEditor(host, cur, onSet, "Doelwit-filter");
    wrap.appendChild(desc);
    refreshDesc();
  };
  render();
  return wrap;
}

// ---------- Effecten (arena-engine) ----------
function renderEffectsList(card){
  const wrap = document.getElementById("effects-list");
  wrap.innerHTML = "";
  (card.effects || []).forEach((eff, idx) => {
    wrap.appendChild(buildEffectRowEl(eff, idx));
  });
}

// Cost-labels: leesbaar voor de type-select, met of zonder "waarde"-input
// (cfr. Gamerules-specificatie.txt punt 1: exhausten/self-vulnerable
// hebben geen bedrag, spite/action/discard wel).
const COST_TYPE_LABELS = {
  ExhaustSelf: "Exhaust deze kaart",
  Spite: "Betaal Spite",
  Action: "Betaal Actie(s)",
  Discard: "Discard kaart(en) uit hand",
  SelfVulnerable: "Maak jezelf Vulnerable/Confused/Forlorn"
};
const COST_TYPE_HAS_VALUE = { Spite: true, Action: true, Discard: true };
// Tellerkleur bij AddCounter/RemoveCounter (Stap 9b-2).
const COUNTER_COLOR_LABELS = { white: "Wit (Time Counter)", black: "Zwart (damage)" };
const isCounterAction = (a) => a === "AddCounter" || a === "RemoveCounter";

function buildCostRowHtml(cost, idx){
  return `
    <div class="cost-row" data-cost-idx="${idx}">
      <select class="cost-type">
        ${COST_TYPE_LIST.map(t => `<option value="${t}"${cost.type === t ? " selected" : ""}>${COST_TYPE_LABELS[t] || t}</option>`).join("")}
      </select>
      <input type="number" class="cost-value" min="1" step="1" value="${cost.value || 1}" style="${COST_TYPE_HAS_VALUE[cost.type] ? "" : "visibility:hidden;"}">
      <select class="cost-filter-type" title="Discard als kost: welk kaarttype uit de hand (fase 1.2)" style="${cost.type === "Discard" ? "" : "display:none;"}">
        ${["", ...TYPE_LIST.filter(t => t !== "Wizard")].map(t => `<option value="${t}"${((cost.filter && cost.filter.type) || "") === t ? " selected" : ""}>${t ? t : "elke kaart"}</option>`).join("")}
      </select>
      <button type="button" class="btn-remove-cost">Verwijder</button>
    </div>
  `;
}

function buildEffectRowEl(eff, idx){
  const row = document.createElement("div");
  row.className = "effect-row";
  row.dataset.effectId = eff.id;
  const isActivated = eff.kind === "activated";
  row.innerHTML = `
    <div class="effect-row-head">
      <span class="effect-index">Effect ${idx + 1}</span>
      <button type="button" class="btn-remove-effect">Verwijder</button>
    </div>
    <div class="effect-fields">
      <div class="field">
        <label>Soort</label>
        <select class="ef-kind">
          <option value="trigger"${!isActivated ? " selected" : ""}>Trigger (automatisch)</option>
          <option value="activated"${isActivated ? " selected" : ""}>Activated ability (speler betaalt de cost bewust)</option>
        </select>
      </div>
      <div class="field ef-trigger-field" style="${isActivated ? "display:none;" : ""}">
        <label>Trigger</label>
        <select class="ef-trigger">
          <option value="">— geen —</option>
          ${TRIGGER_LIST.map(t => `<option value="${t}"${eff.trigger === t ? " selected" : ""}>${t}</option>`).join("")}
        </select>
      </div>
      <div class="field ef-playedby-field" style="${(!isActivated && (EVENT_TRIGGERS.includes(eff.trigger) || (DURATION_TRIGGERS.includes(eff.trigger) && eff.duration))) ? "" : "display:none;"}">
        <label class="ef-playedby-label">${eventByLabelFor(eff.trigger)}</label>
        <select class="ef-playedby">
          ${EVENT_BY_LIST.map(p => `<option value="${p}"${(eff.eventBy || eff.playedBy || "any") === p ? " selected" : ""}>${EVENT_BY_LABELS[p]}</option>`).join("")}
        </select>
      </div>
      <div class="field ef-eventtype-field" style="${(!isActivated && EVENT_TYPED_TRIGGERS.includes(eff.trigger)) ? "" : "display:none;"}">
        <label class="ef-eventtype-label">${eff.trigger === "OnStatusGained" ? "Welke status" : "Welk schadetype"}</label>
        <select class="ef-eventtype">
          ${EVENT_TYPE_LIST.map(v => `<option value="${v}"${(eff.eventType || "any") === v ? " selected" : ""}>${(EVENT_TYPE_LABELS[eff.trigger] || EVENT_TYPE_LABELS.OnPlayerDamaged)[v]}</option>`).join("")}
        </select>
      </div>
      <div class="field ef-preventfrom-field" style="${eff.action === "PreventDamage" ? "" : "display:none;"}">
        <label>Welke schade</label>
        <select class="ef-preventfrom">
          ${PREVENT_FROM_LIST.map(v => `<option value="${v}"${(eff.preventFrom || "any") === v ? " selected" : ""}>${PREVENT_FROM_LABELS[v]}</option>`).join("")}
        </select>
      </div>
      <div class="field ef-setstats-field" style="${eff.action === "SetStats" ? "" : "display:none;"}">
        <label>Nieuwe stats (Body / Mind / Soul)</label>
        <span style="display:flex;gap:4px;">
          <input type="number" class="ef-ss-body" min="0" step="1" style="width:48px;" value="${(eff.setStats && eff.setStats.body) || 0}">
          <input type="number" class="ef-ss-mind" min="0" step="1" style="width:48px;" value="${(eff.setStats && eff.setStats.mind) || 0}">
          <input type="number" class="ef-ss-soul" min="0" step="1" style="width:48px;" value="${(eff.setStats && eff.setStats.soul) || 0}">
        </span>
      </div>
      ${bbEffectFieldsHtml(eff)}
      <div class="field ef-reducecost-field" style="${eff.action === "ReduceCost" ? "" : "display:none;"}">
        <label>Kost die zakt</label>
        <select class="ef-reducecost">
          ${REDUCE_COST_LIST.map(v => `<option value="${v}"${(eff.reduceCost || "spite") === v ? " selected" : ""}>${REDUCE_COST_LABELS[v]}</option>`).join("")}
        </select>
        <label style="display:block;margin-top:3px;">Voor de volgende kaart van type</label>
        <select class="ef-reducetype">
          ${REDUCE_FOR_TYPE_LIST.map(v => `<option value="${v}"${((eff.reduceFilter && eff.reduceFilter.type) || "") === v ? " selected" : ""}>${v === "" ? "— elk type —" : (v === "Spell" ? "Spell (Incantation of Hex)" : v)}</option>`).join("")}
        </select>
        <input type="text" class="ef-reducesub" placeholder="subtype, bv. Minion (optioneel)" value="${escapeHtml((eff.reduceFilter && eff.reduceFilter.subtype) || "")}">
      </div>
      <div class="field ef-preventtype-field" style="${eff.action === "PreventDamage" ? "" : "display:none;"}">
        <label>Welk schadetype</label>
        <select class="ef-preventtype">
          ${PREVENT_TYPE_LIST.map(v => `<option value="${v}"${(eff.preventType || "any") === v ? " selected" : ""}>${PREVENT_TYPE_LABELS[v]}</option>`).join("")}
        </select>
        <label style="display:block;margin-top:3px;"><input type="checkbox" class="ef-preventall"${eff.preventAll ? " checked" : ""}> hele volgende schade negeren (waarde telt niet)</label>
      </div>
      <div class="field ef-duration-field" style="${(!isActivated && (DURATION_TRIGGERS.includes(eff.trigger) || DURATION_ACTIONS.includes(eff.action))) ? "" : "display:none;"}">
        <label>Duur</label>
        <select class="ef-duration">
          ${DURATION_LIST.map(v => `<option value="${v}"${(eff.duration || "") === v ? " selected" : ""}>${DURATION_LABELS[v]}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>Actie</label>
        <select class="ef-action">
          <option value="">— geen —</option>
          ${ACTION_LIST.map(a => `<option value="${a}"${eff.action === a ? " selected" : ""}>${a}</option>`).join("")}
        </select>
      </div>
      <div class="field ef-burden-field" style="${eff.action === "Inflict" ? "" : "display:none;"}">
        <label>Burden</label>
        <select class="ef-burden">
          <option value="">— kies een Burden —</option>
          ${ceCollection().filter(c => c.type === "Burden").map(c => `<option value="${escapeHtml(c.id)}"${eff.burdenId === c.id ? " selected" : ""}>${escapeHtml(c.name || "(naamloos)")}</option>`).join("")}
        </select>
      </div>
      <div class="field ef-damagetype-field" style="${((eff.action === "Damage" && !(isActivated && eff.isAttack)) || eff.action === "ModifyShield" || eff.action === "ModifyStat" || eff.action === "BecomeStatus" || eff.action === "ConvertDamage") ? "" : "display:none;"}">
        <label class="ef-damagetype-label">${eff.action === "ModifyShield" ? "Schild" : (eff.action === "ModifyStat" ? "Stat (blijvend)" : (eff.action === "BecomeStatus" ? "Status (body = Vulnerable, mind = Confused, soul = Forlorn)" : "Schadetype"))}</label>
        <select class="ef-damagetype">
          <option value="">— kies —</option>
          ${DAMAGE_TYPE_LIST.map(t => `<option value="${t}"${eff.damageType === t ? " selected" : ""}>${t.charAt(0).toUpperCase() + t.slice(1)}</option>`).join("")}
          <option value="${EVENT_DAMAGE_TYPE}"${eff.damageType === EVENT_DAMAGE_TYPE ? " selected" : ""}>Zelfde als de gebeurtenis (enkel Damage bij OnPlayerDamaged)</option>
          ${eff.damageType === UNTYPED_DAMAGE ? `<option value="${UNTYPED_DAMAGE}" selected>⚠ Zonder type (wordt geschrapt, auteur 2026-12-05)</option>` : ""}
        </select>
      </div>
      <div class="field ef-countercolor-field" style="${isCounterAction(eff.action) ? "" : "display:none;"}">
        <label>Tellerkleur</label>
        <select class="ef-countercolor">
          <option value="">— kies —</option>
          ${COUNTER_COLOR_LIST.map(c => `<option value="${c}"${eff.counterColor === c ? " selected" : ""}>${COUNTER_COLOR_LABELS[c] || c}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label>Target</label>
        <select class="ef-target">
          ${TARGET_LIST.map(t => `<option value="${t}"${eff.target === t ? " selected" : ""}>${t}</option>`).join("")}
        </select>
      </div>
      <div class="field">
        <label class="ef-value-label">${(eff.action === "ModifyShield" || eff.action === "ModifyStat") ? "Waarde (negatief = verlagen)" : (eff.action === "Consult" ? "Aantal te bekijken" : ((eff.action === "Inflict" || isCounterAction(eff.action)) ? "Aantal" : "Waarde"))}</label>
        <input type="number" class="ef-value" value="${eff.value || 0}" step="1">
      </div>
    </div>
    <div class="field">
      <label>⚠ Conditie (vrije tekst, optioneel — bv. "bodyShield == 0")</label>
      <input type="text" class="ef-condition" value="${escapeHtml(eff.condition || "")}" placeholder="nog geen condition-parser — puur ter documentatie">
    </div>
    <div class="ef-expr-host expr-host-wrap"></div>
    ${(() => {
      // Consult-velden (Consult-spec C5): enkel zichtbaar bij actie Consult. Wiens zone = het gewone Target (controller/opponent).
      const cf = normalizeConsultFields(eff);
      const opt = (list, labels, cur) => list.map(v => `<option value="${v}"${cur === v ? " selected" : ""}>${labels[v] || v}</option>`).join("");
      const zoneL = { deck: "Deck", hand: "Hand", discard: "Discard", banished: "Banished" };
      const fromL = { top: "Bovenkant", bottom: "Onderkant" };
      const actL = { discard: "Discard (met Burden-stack/OnDiscard)", hand: "In hand nemen", banish: "Banish", topDeck: "Bovenop deck", bottomDeck: "Onderaan deck" };
      const restL = { stay: "Blijven liggen", topDeck: "Bovenop deck", bottomDeck: "Onderaan deck", discard: "Discard", banish: "Banish" };
      return `
    <div class="effect-fields ef-consult-block" style="${eff.action === "Consult" ? "" : "display:none;"}">
      <div class="field"><label>Bekijk zone</label>
        <select class="ef-c-zone"><option value="">— kies —</option>${opt(CONSULT_ZONE_LIST, zoneL, cf.consultZone)}</select></div>
      <div class="field ef-c-from-field" style="${cf.consultZone === "deck" ? "" : "display:none;"}"><label>Vanaf</label>
        <select class="ef-c-from">${opt(CONSULT_FROM_LIST, fromL, cf.consultFrom)}</select></div>
      <div class="field"><label>Alle kaarten</label>
        <label style="font-size:12px;display:flex;align-items:center;gap:6px;"><input type="checkbox" class="ef-c-all" ${cf.consultAll ? "checked" : ""}> hele zone bekijken (negeert Aantal)</label></div>
      <div class="field"><label>Kies minstens</label>
        <input type="number" class="ef-c-min" min="0" step="1" value="${cf.consultPickMin}"></div>
      <div class="field"><label>Kies hoogstens (0 = enkel kijken)</label>
        <input type="number" class="ef-c-max" min="0" step="1" value="${cf.consultPickMax}"></div>
      <div class="field"><label>Gekozen kaarten →</label>
        <select class="ef-c-action"><option value="">— kies —</option>${opt(CONSULT_ACTION_LIST, actL, cf.consultAction)}</select></div>
      <div class="field"><label>Niet-gekozen kaarten</label>
        <select class="ef-c-rest">${opt(CONSULT_REST_LIST, restL, cf.consultRest)}</select></div>
      <div class="field"><label>Wie kiest</label>
        <select class="ef-c-chooser">${opt(CONSULT_CHOOSER_LIST, CONSULT_CHOOSER_LABELS, cf.consultChooser)}</select></div>
      <div class="field"><label>Kiesbaar: type (optioneel)</label>
        <select class="ef-c-ftype"><option value="">— alles —</option>${TYPE_LIST.map(t => `<option value="${t}"${cf.consultFilter.type === t ? " selected" : ""}>${t}</option>`).join("")}</select></div>
      <div class="field"><label>Kiesbaar: subtype (optioneel)</label>
        <input type="text" class="ef-c-fsub" value="${escapeHtml(cf.consultFilter.subtype)}" placeholder="bv. Manifestation"></div>
    </div>`;
    })()}
    <div class="effect-warnings"></div>
    <div class="effect-costs-block ef-costs-field" style="${isActivated ? "" : "display:none;"}">
      <div class="costs-label">Cost om te activeren (combineerbaar — bv. exhaust + discard 1 kaart)</div>
      <div class="ef-costs-list">
        ${(eff.costs || []).map((c, ci) => buildCostRowHtml(c, ci)).join("") || `<div style="font-size:11.5px;color:var(--ink-dim);font-style:italic;">Nog geen cost — voeg er minstens één toe.</div>`}
      </div>
      <button type="button" class="btn-add-cost">+ Cost toevoegen</button>
      <label style="font-size:11px; color: var(--ink-dim); display:flex; align-items:center; gap:6px;" title="Markeert dit specifiek als een Attack (zone-afhankelijke waarde/schadetype, cfr. Gamerules-specificatie.txt) — voor Minions al automatisch aanwezig via het keyword, dit is voor andere kaarten met een eigen Attack-achtige ability.">
        <input type="checkbox" class="ef-is-attack" ${eff.isAttack ? "checked" : ""}> Dit is een Attack
      </label>
    </div>
  `;
  row.querySelector(".btn-remove-effect").addEventListener("click", () => removeEffect(eff.id));
  row.querySelector(".ef-kind").addEventListener("change", (e) => {
    ceHost.syncFromForm();
    const card = ceCard();
    if (card) renderEffectsList(card);
    ceHost.renderPreview();
    ceHost.autosave();
  });
  // Schadetype-veld enkel tonen bij actie Damage (en niet bij een Attack,
  // waar het type uit de zone van de kaart volgt).
  const refreshDamageTypeField = () => {
    const isDmg = row.querySelector(".ef-action").value === "Damage";
    const isShield = row.querySelector(".ef-action").value === "ModifyShield";
    const isStatMod = row.querySelector(".ef-action").value === "ModifyStat";
    const isStatus = row.querySelector(".ef-action").value === "BecomeStatus";
    const isConvert = row.querySelector(".ef-action").value === "ConvertDamage";
    const kindActivated = row.querySelector(".ef-kind").value === "activated";
    const atkEl = row.querySelector(".ef-is-attack");
    const isAtk = kindActivated && !!(atkEl && atkEl.checked);
    row.querySelector(".ef-damagetype-field").style.display = ((isDmg && !isAtk) || isShield || isStatMod || isStatus || isConvert) ? "" : "none";
    row.querySelector(".ef-damagetype-label").textContent = isShield ? "Schild" : (isStatMod ? "Stat (blijvend)" : (isStatus ? "Status (body = Vulnerable, mind = Confused, soul = Forlorn)" : "Schadetype"));
    // Gebeurtenis-triggers (Stap 7b, Hiaat 3): "wie" tonen; bij OnPlayerDamaged/OnStatusGained ook het type.
    const trigVal = row.querySelector(".ef-trigger").value;
    const pbField = row.querySelector(".ef-playedby-field");
    if (pbField){
      const durNow = row.querySelector(".ef-duration");
      pbField.style.display = (!kindActivated && (EVENT_TRIGGERS.includes(trigVal) || (DURATION_TRIGGERS.includes(trigVal) && durNow && durNow.value))) ? "" : "none";
      const pbLabel = row.querySelector(".ef-playedby-label");
      if (pbLabel) pbLabel.textContent = eventByLabelFor(trigVal);
    }
    const pfField = row.querySelector(".ef-preventfrom-field");
    if (pfField) pfField.style.display = row.querySelector(".ef-action").value === "PreventDamage" ? "" : "none";
    const rcField = row.querySelector(".ef-reducecost-field");
    if (rcField) rcField.style.display = row.querySelector(".ef-action").value === "ReduceCost" ? "" : "none";
    const ptField = row.querySelector(".ef-preventtype-field");
    if (ptField) ptField.style.display = row.querySelector(".ef-action").value === "PreventDamage" ? "" : "none";
    const duField = row.querySelector(".ef-duration-field");
    const actNow = row.querySelector(".ef-action").value;
    if (duField) duField.style.display = (!kindActivated && (DURATION_TRIGGERS.includes(trigVal) || DURATION_ACTIONS.includes(actNow))) ? "" : "none";
    const ssField = row.querySelector(".ef-setstats-field");
    if (ssField) ssField.style.display = actNow === "SetStats" ? "" : "none";
    row.querySelectorAll(".ef-bb-field").forEach(f => { f.style.display = f.dataset.bbAction.split(",").includes(actNow) ? "" : "none"; });
    const etField = row.querySelector(".ef-eventtype-field");
    if (etField){
      etField.style.display = (!kindActivated && EVENT_TYPED_TRIGGERS.includes(trigVal)) ? "" : "none";
      const etLabel = row.querySelector(".ef-eventtype-label");
      if (etLabel) etLabel.textContent = trigVal === "OnStatusGained" ? "Welke status" : "Welk schadetype";
      const etSel = row.querySelector(".ef-eventtype");
      const labels = EVENT_TYPE_LABELS[trigVal] || EVENT_TYPE_LABELS.OnPlayerDamaged;
      if (etSel) Array.from(etSel.options).forEach(o => { o.textContent = labels[o.value] || o.value; });
    }
    // Inflict: Burden-keuze tonen; Waarde heet dan Aantal (default 1).
    const actionVal = row.querySelector(".ef-action").value;
    const isInfl = actionVal === "Inflict";
    const isCnt = isCounterAction(actionVal);
    row.querySelector(".ef-burden-field").style.display = isInfl ? "" : "none";
    // AddCounter/RemoveCounter: tellerkleur tonen; Waarde heet dan Aantal (default 1), net als bij Inflict.
    row.querySelector(".ef-countercolor-field").style.display = isCnt ? "" : "none";
    const isCon = actionVal === "Consult";
    row.querySelector(".ef-value-label").textContent = (isShield || isStatMod) ? "Waarde (negatief = verlagen)" : (isCon ? "Aantal te bekijken" : ((isInfl || isCnt) ? "Aantal" : "Waarde"));
    // Consult: eigen veldenblok; het Aantal geldt enkel voor een deck zonder "alle kaarten" (default 3).
    row.querySelector(".ef-consult-block").style.display = isCon ? "" : "none";
    const conZone = row.querySelector(".ef-c-zone").value;
    const conAll = row.querySelector(".ef-c-all").checked;
    row.querySelector(".ef-c-from-field").style.display = conZone === "deck" ? "" : "none";
    const conValEl = row.querySelector(".ef-value");
    conValEl.closest(".field").style.display = (isCon && (conZone !== "deck" || conAll)) ? "none" : "";
    if (isCon && conZone === "deck" && !conAll && !(Number(conValEl.value) > 0)){
      conValEl.value = 3;
      conValEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
    const valEl = row.querySelector(".ef-value");
    if ((isInfl || isCnt) && !(Number(valEl.value) > 0)){
      valEl.value = 1;
      valEl.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };
  row.querySelector(".ef-action").addEventListener("change", refreshDamageTypeField);
  row.querySelector(".ef-trigger").addEventListener("change", refreshDamageTypeField);
  const durSelEl = row.querySelector(".ef-duration");
  if (durSelEl) durSelEl.addEventListener("change", refreshDamageTypeField);
  const isAttackBox = row.querySelector(".ef-is-attack");
  if (isAttackBox) isAttackBox.addEventListener("change", refreshDamageTypeField);
  row.querySelectorAll(".ef-c-zone, .ef-c-all").forEach(el => el.addEventListener("change", refreshDamageTypeField));
  row.querySelector(".btn-add-cost").addEventListener("click", () => addCostToEffect(eff.id));
  row.querySelectorAll(".btn-remove-cost").forEach(btn => {
    btn.addEventListener("click", () => {
      const costIdx = Number(btn.closest(".cost-row").dataset.costIdx);
      removeCostFromEffect(eff.id, costIdx);
    });
  });
  row.querySelectorAll(".cost-type").forEach(sel => {
    sel.addEventListener("change", () => {
      ceHost.syncFromForm();
      const card = ceCard();
      if (card) renderEffectsList(card);
      ceHost.autosave();
    });
  });
  // Expressies (Expressietaal-spec Stap 4): berekende waarde, voorwaarde en doelwit-filter. Altijd de levende effect-instantie
  // gebruiken (de kaart kan intussen vervangen zijn door een normalisatie), zoals de andere handlers via findCard doen.
  const liveEff = () => { const c = ceCard(); return (c && (c.effects || []).find(x => x.id === eff.id)) || eff; };
  const afterExpr = () => { refreshEffectRowSupport(row, liveEff()); ceHost.autosave(); };
  const exprHost = row.querySelector(".ef-expr-host");
  [
    { field: "valueExpr", kind: "value", label: "Berekende waarde (valueExpr) — vervangt het vaste getal zodra de arena het toepast", addLabel: "+ Berekende waarde", make: () => ({ stat: { who: "self", key: "mind" } }) },
    { field: "whenExpr", kind: "cond", label: "Voorwaarde (whenExpr) — het effect vuurt enkel als dit waar is", addLabel: "+ Voorwaarde", make: () => ({ status: { who: "self", is: "vulnerable" } }) },
    { field: "targetFilter", kind: "filter", label: "Doelwit-filter (targetFilter) — welke kaarten als doelwit mogen", addLabel: "+ Doelwit-filter", make: () => ({}) },
    // Hiaat 8d (Public Debate): enkel zinvol bij Exhaust.
    { field: "holdWhile", kind: "cond", label: "Blijft exhausted zolang (holdWhile, enkel bij Exhaust)", addLabel: "+ Blijft exhausted zolang", make: () => ({ cmp: { op: ">", a: { stat: { who: "self", key: "mind" } }, b: { stat: { who: "opponent", key: "mind" } } } }) }
  ].forEach(d => exprHost.appendChild(buildExprBlock({
    label: d.label, kind: d.kind, addLabel: d.addLabel, make: d.make, after: afterExpr,
    get: () => liveEff()[d.field],
    set: (e) => { const t = liveEff(); if (e === undefined) delete t[d.field]; else t[d.field] = e; }
  })));
  refreshEffectRowSupport(row, eff);
  return row;
}

// Markeert opties die (nog) niets doen met ⚠ en toont onder het effect een gele
// lijst met wat er in deze combinatie niet werkt. Regels: EFFECT_SUPPORT in
// shared/card-data.js. Wordt live herberekend bij elke wijziging in een rij.
function refreshEffectRowSupport(row, eff){
  const mark = (opt, ok, label) => { opt.textContent = (ok ? "" : "⚠ ") + label; };
  row.querySelectorAll(".ef-trigger option").forEach(o => { if (o.value) mark(o, isTriggerImplemented(o.value), o.value); });
  row.querySelectorAll(".ef-action option").forEach(o => { if (o.value) mark(o, isActionImplemented(o.value), o.value); });
  row.querySelectorAll(".ef-target option").forEach(o => mark(o, !effectTargetNote(o.value, eff), o.value));
  row.querySelectorAll(".cost-type").forEach(sel => {
    Array.from(sel.options).forEach(o => mark(o, isCostImplemented(o.value), COST_TYPE_LABELS[o.value] || o.value));
  });
  const box = row.querySelector(".effect-warnings");
  if (!box) return;
  const issues = effectIssues(eff);
  // Collectie-check hoort hier (effectIssues in card-data.js kent de collectie niet).
  if (eff.action === "Inflict" && eff.burdenId){
    const b = ceHost.findCard(eff.burdenId);
    if (!b || b.type !== "Burden") issues.push("De gekozen Burden bestaat niet (meer) in de collectie of is geen Burden-kaart.");
  }
  box.style.display = issues.length ? "" : "none";
  box.innerHTML = issues.map(i => `<div>⚠ ${escapeHtml(i)}</div>`).join("");
}

function addEffect(){
  const card = ceCard();
  if (!card) return;
  if (!card.effects) card.effects = [];
  card.effects.push(normalizeEffect({}));
  renderEffectsList(card);
  ceHost.autosave();
}

function removeEffect(effectId){
  const card = ceCard();
  if (!card) return;
  card.effects = (card.effects || []).filter(e => e.id !== effectId);
  renderEffectsList(card);
  ceHost.autosave();
}

function addCostToEffect(effectId){
  const card = ceCard();
  if (!card) return;
  const eff = (card.effects || []).find(e => e.id === effectId);
  if (!eff) return;
  if (!eff.costs) eff.costs = [];
  eff.costs.push(normalizeCostEntry({}));
  renderEffectsList(card);
  ceHost.autosave();
}

function removeCostFromEffect(effectId, costIdx){
  const card = ceCard();
  if (!card) return;
  const eff = (card.effects || []).find(e => e.id === effectId);
  if (!eff) return;
  eff.costs = (eff.costs || []).filter((c, i) => i !== costIdx);
  renderEffectsList(card);
  ceHost.autosave();
}

function syncEffectsFromForm(card){
  if (!card || !card.effects) return;
  document.querySelectorAll("#effects-list .effect-row").forEach(row => {
    const id = row.dataset.effectId;
    const eff = card.effects.find(e => e.id === id);
    if (!eff) return;
    eff.kind = row.querySelector(".ef-kind").value === "activated" ? "activated" : "trigger";
    // Trigger is enkel zinvol/zichtbaar voor kind:"trigger" — voor
    // "activated" blijft dit veld leeg (cfr. punt 1: een activated
    // ability wordt nooit door een spelgebeurtenis afgevuurd).
    eff.trigger = eff.kind === "trigger" ? row.querySelector(".ef-trigger").value : "";
    // eventBy (Stap 7b, Hiaat 3): enkel bij gebeurtenis-triggers; eventType enkel bij OnPlayerDamaged/OnStatusGained.
    const playedByEl = row.querySelector(".ef-playedby");
    delete eff.playedBy;
    const durSel = row.querySelector(".ef-duration");
    if (EVENT_TRIGGERS.includes(eff.trigger) || (DURATION_TRIGGERS.includes(eff.trigger) && durSel && durSel.value)) eff.eventBy = playedByEl ? playedByEl.value : "any"; else delete eff.eventBy;
    const preventFromEl = row.querySelector(".ef-preventfrom");
    if (eff.action === "PreventDamage") eff.preventFrom = preventFromEl ? preventFromEl.value : "any"; else delete eff.preventFrom;
    const preventTypeEl = row.querySelector(".ef-preventtype");
    const preventAllEl = row.querySelector(".ef-preventall");
    if (eff.action === "PreventDamage"){ eff.preventType = preventTypeEl ? preventTypeEl.value : "any"; eff.preventAll = !!(preventAllEl && preventAllEl.checked); }
    else { delete eff.preventType; delete eff.preventAll; }
    if (eff.action === "ReduceCost"){
      const rc = row.querySelector(".ef-reducecost"), rt = row.querySelector(".ef-reducetype"), rs = row.querySelector(".ef-reducesub");
      eff.reduceCost = rc ? rc.value : "spite";
      eff.reduceFilter = { type: rt ? rt.value : "", subtype: rs ? rs.value.trim() : "" };
    } else { delete eff.reduceCost; delete eff.reduceFilter; }
    const eventTypeEl = row.querySelector(".ef-eventtype");
    if (EVENT_TYPED_TRIGGERS.includes(eff.trigger)) eff.eventType = eventTypeEl ? eventTypeEl.value : "any"; else delete eff.eventType;
    // duration (Hiaat 8a): enkel bij speler-gebeurtenissen en als er een duur gekozen is.
    const durationEl = row.querySelector(".ef-duration");
    if ((DURATION_TRIGGERS.includes(eff.trigger) || DURATION_ACTIONS.includes(eff.action)) && durationEl && durationEl.value) eff.duration = durationEl.value; else delete eff.duration;
    readBbEffectFields(row, eff, row.querySelector(".ef-action").value);
    // setStats (Hiaat 8d): enkel bij SetStats.
    if (eff.action === "SetStats"){
      const g = (c) => { const el = row.querySelector(c); return el ? Math.max(0, Math.floor(toNum(el.value, 0))) : 0; };
      eff.setStats = { body: g(".ef-ss-body"), mind: g(".ef-ss-mind"), soul: g(".ef-ss-soul") };
    } else delete eff.setStats;
    eff.action = row.querySelector(".ef-action").value;
    eff.target = row.querySelector(".ef-target").value;
    eff.value = toNum(row.querySelector(".ef-value").value, 0);
    eff.condition = row.querySelector(".ef-condition").value;
    const isAttackEl = row.querySelector(".ef-is-attack");
    eff.isAttack = isAttackEl ? isAttackEl.checked : false;
    const dmgTypeEl = row.querySelector(".ef-damagetype");
    eff.damageType = ((eff.action === "Damage" && !(eff.kind === "activated" && eff.isAttack)) || eff.action === "ModifyShield" || eff.action === "ModifyStat" || eff.action === "BecomeStatus" || eff.action === "ConvertDamage") && dmgTypeEl ? dmgTypeEl.value : "";
    if (eff.damageType === UNTYPED_DAMAGE && eff.action !== "Damage") eff.damageType = "";
    // Schadetype "event" bestaat enkel voor Damage (normalizeEffect wist het bij een andere trigger).
    if (eff.damageType === EVENT_DAMAGE_TYPE && eff.action !== "Damage") eff.damageType = "";
    const burdenEl = row.querySelector(".ef-burden");
    eff.burdenId = (eff.action === "Inflict" && burdenEl) ? burdenEl.value : "";
    const counterColorEl = row.querySelector(".ef-countercolor");
    eff.counterColor = (isCounterAction(eff.action) && counterColorEl) ? counterColorEl.value : "";
    if (eff.action === "Consult"){
      const q = (s) => row.querySelector(s);
      Object.assign(eff, normalizeConsultFields({
        consultZone: q(".ef-c-zone").value,
        consultFrom: q(".ef-c-from").value,
        consultAll: q(".ef-c-all").checked,
        consultPickMin: q(".ef-c-min").value,
        consultPickMax: q(".ef-c-max").value,
        consultAction: q(".ef-c-action").value,
        consultRest: q(".ef-c-rest").value,
        consultChooser: q(".ef-c-chooser") ? q(".ef-c-chooser").value : "caster",
        consultFilter: { type: q(".ef-c-ftype").value, subtype: q(".ef-c-fsub").value }
      }));
    }
    if (eff.kind === "activated"){
      eff.costs = Array.from(row.querySelectorAll(".ef-costs-list .cost-row")).map(costRow => normalizeCostEntry({
        type: costRow.querySelector(".cost-type").value,
        value: toNum(costRow.querySelector(".cost-value").value, 1),
        filter: costRow.querySelector(".cost-filter-type") ? { type: costRow.querySelector(".cost-filter-type").value } : null
      }));
    } else {
      eff.costs = [];
    }
  });
}

// ---------- Passieve effecten / statics (Statics-specificatie Stap 3, 2026-12-02) ----------
// Eigen kaartveld card.statics[] (niet effects[]). Regels en ondersteuning: STATIC_* en staticIssues in shared/card-data.js.
// ---------- Big bang (2026-12-05): velden voor de nieuwe acties (Hiaat 4/7) en de modus ----------
const BB_EFFECT_FIELDS = [
  { action: "Discard", key: "discardMode", label: "Hoe", kind: "select", list: () => DISCARD_MODE_LIST, labels: () => DISCARD_MODE_LABELS },
  { action: "Discard", key: "discardFilter.type", label: "Enkel type (optioneel)", kind: "select", list: () => [""].concat(CARD_TYPES_FOR_FILTER()), labels: () => ({ "": "— elk type —" }) },
  { action: "Seek", key: "seekCardId", label: "Welke kaart", kind: "card" },
  { action: "Seek", key: "seekTo", label: "Waarheen", kind: "select", list: () => SEEK_TO_LIST, labels: () => SEEK_TO_LABELS },
  { action: "CreateToken", key: "tokenCardId", label: "Token-kaart (leeg = deze kaart zelf)", kind: "card", allowEmpty: true },
  { action: "CreateToken", key: "tokenZone", label: "In welke zone", kind: "select", list: () => TOKEN_ZONE_LIST, labels: () => ({ sameZone: "dezelfde zone als deze kaart", inPlayBody: "Body", inPlayMind: "Mind", inPlaySoul: "Soul" }) },
  { action: "GainControl", key: "swapSelf", label: "Deze kaart gaat naar de andere speler (Changeling)", kind: "check" },
  { action: "MoveToZone", key: "moveZone", label: "Naar zone", kind: "select", list: () => MOVE_ZONE_LIST, labels: () => ({ random: "willekeurig", inPlayBody: "Body", inPlayMind: "Mind", inPlaySoul: "Soul" }) },
  { action: "Counter", key: "counterFilter", label: "Wat mag gecounterd worden", kind: "select", list: () => COUNTER_FILTER_LIST, labels: () => COUNTER_FILTER_LABELS },
  { action: "Counter", key: "counterUnlessPay", label: "Tenzij de eigenaar zoveel Actions betaalt (0 = nooit)", kind: "number" }
];
const CARD_TYPES_FOR_FILTER = () => (typeof TYPE_LIST !== "undefined" ? TYPE_LIST : ["Manifestation", "Incantation", "Hex", "Burden", "Destiny", "Wizard"]);
function bbGet(eff, key){ return key.split(".").reduce((o, k) => (o && typeof o === "object") ? o[k] : undefined, eff); }
function bbSet(eff, key, v){ const ks = key.split("."); let o = eff; ks.slice(0, -1).forEach(k => { if (!o[k] || typeof o[k] !== "object") o[k] = {}; o = o[k]; }); o[ks[ks.length - 1]] = v; }
function bbEffectFieldsHtml(eff){
  const groups = {};
  BB_EFFECT_FIELDS.forEach(f => { (groups[f.action] = groups[f.action] || []).push(f); });
  const cardOpts = (sel, allowEmpty) => (allowEmpty ? `<option value="">— deze kaart zelf —</option>` : `<option value="">— kies —</option>`) +
    ceCollection().slice().sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))).map(c => `<option value="${escapeHtml(c.id)}"${sel === c.id ? " selected" : ""}>${escapeHtml(c.name || "(naamloos)")} (${escapeHtml(c.type || "")})</option>`).join("");
  const html = Object.keys(groups).map(action => `<div class="field ef-bb-field" data-bb-action="${action}" style="${eff.action === action ? "" : "display:none;"}">` +
    groups[action].map(f => {
      const v = bbGet(eff, f.key);
      if (f.kind === "select"){ const labels = f.labels(); return `<label>${f.label}</label><select data-bb-key="${f.key}">${f.list().map(o => `<option value="${o}"${(v === undefined ? f.list()[0] : v) === o ? " selected" : ""}>${escapeHtml(labels[o] || o)}</option>`).join("")}</select>`; }
      if (f.kind === "card") return `<label>${f.label}</label><select data-bb-key="${f.key}">${cardOpts(v || "", f.allowEmpty)}</select>`;
      if (f.kind === "check") return `<label><input type="checkbox" data-bb-key="${f.key}"${v ? " checked" : ""}> ${f.label}</label>`;
      return `<label>${f.label}</label><input type="number" min="0" step="1" style="width:60px;" data-bb-key="${f.key}" value="${parseInt(v, 10) || 0}">`;
    }).join("") + `</div>`).join("");
  // Modus (Hiaat 7): bij elk effect, optioneel.
  return html + `<div class="field ef-mode-field"><label>Modus (optioneel, bv. "Lizard": enkel als die bij het casten gekozen wordt)</label><input type="text" class="ef-mode" value="${escapeHtml(eff.mode || "")}" placeholder="leeg = altijd"></div>`;
}
function readBbEffectFields(row, eff, action){
  BB_EFFECT_FIELDS.forEach(f => { if (f.action !== action){ const top = f.key.split(".")[0]; if (!BB_EFFECT_FIELDS.some(g => g.action === action && g.key.split(".")[0] === top)) delete eff[top]; } });
  const box = row.querySelector(`.ef-bb-field[data-bb-action="${action}"]`);
  if (box) box.querySelectorAll("[data-bb-key]").forEach(el => {
    const f = BB_EFFECT_FIELDS.find(x => x.action === action && x.key === el.dataset.bbKey);
    if (!f) return;
    const v = f.kind === "check" ? el.checked : (f.kind === "number" ? Math.max(0, Math.floor(toNum(el.value, 0))) : el.value);
    bbSet(eff, f.key, v);
  });
  const modeEl = row.querySelector(".ef-mode");
  const m = modeEl ? modeEl.value.trim() : "";
  if (m) eff.mode = m; else delete eff.mode;
}

const STATIC_TYPE_LABELS = {
  stat: "Stat van de speler (Body/Mind/Soul)", limit: "Limiet (hand size / Spite cap)", restActions: "Rust: acties (nog niet)",
  rule: "Regel (cannot rest...)", restCost: "Rust-kost (nog niet)", costDelta: "Kostenverschuiving",
  slumberBonus: "Slumber-bonus (nog niet)", damageDelta: "Schade +/−", damageConvert: "Schade omzetten van type"
};
const STATIC_SCOPE_LABELS = { controller: "Jij (eigenaar)", opponent: "Tegenstander", allPlayers: "Alle spelers" };

function renderStaticsList(card){
  const wrap = document.getElementById("statics-list");
  if (!wrap) return;
  wrap.innerHTML = "";
  (card.statics || []).forEach((s, idx) => wrap.appendChild(buildStaticRowEl(s, idx)));
}

function buildStaticRowEl(s, idx){
  const row = document.createElement("div");
  row.className = "effect-row static-row";
  row.dataset.staticId = s.id;
  const mark = (ok, label) => (ok ? "" : "⚠ ") + label;
  const typeKnown = STATIC_TYPE_LIST.includes(s.type);
  const keys = typeKnown ? STATIC_KEYS_BY_TYPE[s.type] : [];
  const typeOpts = (typeKnown ? "" : `<option value="${escapeHtml(s.type)}" selected>⚠ ${escapeHtml(s.type || "(leeg)")} (onbekend)</option>`) +
    STATIC_TYPE_LIST.map(t => `<option value="${t}"${s.type === t ? " selected" : ""}>${mark(!!STATIC_SUPPORT[t], STATIC_TYPE_LABELS[t] || t)}</option>`).join("");
  const keyValid = keys.includes(s.key);
  const keyOpts = (keys.length && !keyValid && s.key ? `<option value="${escapeHtml(s.key)}" selected>⚠ ${escapeHtml(s.key)} (ongeldig)</option>` : "") +
    keys.map(k => `<option value="${k}"${s.key === k ? " selected" : ""}>${mark(!!(STATIC_SUPPORT[s.type] && STATIC_SUPPORT[s.type].includes(k)), k)}</option>`).join("");
  row.innerHTML = `
    <div class="effect-row-head">
      <span class="effect-index">Passief effect ${idx + 1}</span>
      <button type="button" class="btn-remove-static">Verwijder</button>
    </div>
    <div class="effect-fields">
      <div class="field"><label>Type</label><select class="st-type">${typeOpts}</select></div>
      <div class="field st-key-field" style="${keys.length ? "" : "display:none;"}"><label>Sleutel</label><select class="st-key">${keyOpts}</select></div>
      <div class="field"><label>Waarde (negatief = verlagen)</label><input type="number" class="st-value" step="1" value="${s.value || 0}"></div>
      <div class="field"><label>Voor wie</label><select class="st-scope">${STATIC_SCOPE_LIST.map(sc => `<option value="${sc}"${s.scope === sc ? " selected" : ""}>${STATIC_SCOPE_LABELS[sc]}</option>`).join("")}</select></div>
    </div>
    <div class="effect-fields st-dmg-fields" style="${(s.type === "damageDelta" || s.type === "damageConvert") ? "" : "display:none;"}">
      <div class="field"><label>Wiens schade</label><select class="st-dealtby">${STATIC_DEALT_BY_LIST.map(v => `<option value="${v}"${(s.dealtBy || "controller") === v ? " selected" : ""}>${({ controller: "van jou", opponent: "van de tegenstander", any: "van iedereen" })[v]}</option>`).join("")}</select></div>
      <div class="field"><label>Aan wie/wat</label><select class="st-to">${STATIC_DAMAGE_TO_LIST.map(v => `<option value="${v}"${(s.to || "any") === v ? " selected" : ""}>${({ any: "alles", wizard: "Wizards", card: "kaarten", minion: "Minions", self: "deze kaart", thisZone: "deze zone (Wizard-schade van dit type aan jou)" })[v]}</option>`).join("")}</select></div>
      <div class="field"><label>Enkel schadetype</label><select class="st-dmgtype"><option value="">— elk —</option>${DAMAGE_TYPE_LIST.map(v => `<option value="${v}"${s.damageType === v ? " selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="field"><label>Bron</label><select class="st-srckind">${STATIC_SOURCE_KIND_LIST.map(v => `<option value="${v}"${(s.sourceKind || "any") === v ? " selected" : ""}>${({ any: "elke bron", spell: "spells (Incantation/Hex)", minion: "Attacks" })[v]}</option>`).join("")}</select></div>
      <div class="field st-convert-only" style="${s.type === "damageConvert" ? "" : "display:none;"}"><label>Van type</label><select class="st-fromtype">${STATIC_FROM_TYPE_LIST.map(v => `<option value="${v}"${(s.fromType || "any") === v ? " selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="field st-convert-only" style="${s.type === "damageConvert" ? "" : "display:none;"}"><label>Naar type</label><select class="st-totype"><option value="">— kies —</option>${DAMAGE_TYPE_LIST.map(v => `<option value="${v}"${s.toType === v ? " selected" : ""}>${v}</option>`).join("")}</select></div>
    </div>
    <div class="effect-fields st-cost-fields" style="${s.type === "costDelta" ? "" : "display:none;"}">
      <div class="field"><label>Enkel kaarttype</label><select class="st-f-type">${["", "Spell", ...TYPE_LIST.filter(t => t !== "Wizard")].map(v => `<option value="${v}"${((s.filter && s.filter.type) || "") === v ? " selected" : ""}>${v || "— elk —"}</option>`).join("")}</select></div>
      <div class="field"><label>Enkel subtype</label><input type="text" class="st-f-sub" value="${escapeHtml((s.filter && s.filter.subtype) || "")}" placeholder="bv. Minion"></div>
      <div class="field"><label>Enkel thema</label><select class="st-f-theme">${["", ...Object.keys(THEME_COLOR_VAR)].map(v => `<option value="${v}"${((s.filter && s.filter.theme) || "") === v ? " selected" : ""}>${v || "— elk —"}</option>`).join("")}</select></div>
    </div>
    <div class="field"><label>Modus (optioneel, bv. "Lizard")</label><input type="text" class="st-mode" value="${escapeHtml(s.mode || "")}" placeholder="leeg = altijd"></div>
    <div class="field">
      <label>⚠ Conditie (vrije tekst — zolang er een conditie staat wordt de static NIET toegepast)</label>
      <input type="text" class="st-condition" value="${escapeHtml(s.condition || "")}" placeholder="leeg = altijd actief zolang de kaart in play ligt">
    </div>
    <div class="st-expr-host expr-host-wrap"></div>
    <div class="effect-warnings static-warnings"></div>
  `;
  row.querySelector(".btn-remove-static").addEventListener("click", () => removeStatic(s.id));
  // Een ander type heeft andere sleutels: opnieuw opbouwen en de (nieuwe) eerste sleutel meteen in de kaart zetten.
  row.querySelector(".st-type").addEventListener("change", () => {
    ceHost.syncFromForm();
    const card = ceCard();
    if (card){
      const s = (card.statics || []).find(x => x.id === row.dataset.staticId);
      if (s) s.key = (STATIC_KEYS_BY_TYPE[s.type] || [])[0] || "";
      renderStaticsList(card);
    }
    ceHost.syncFromForm();
    ceHost.renderPreview();
    ceHost.autosave();
  });
  // Voorwaarde als expressie (whenExpr, Expressietaal-spec Stap 4/6, B7): de static geldt enkel zolang ze waar is.
  const liveStatic = () => { const c = ceCard(); return (c && (c.statics || []).find(x => x.id === s.id)) || s; };
  row.querySelector(".st-expr-host").appendChild(buildExprBlock({
    label: "Voorwaarde (whenExpr) — de static geldt enkel als dit waar is", kind: "cond", addLabel: "+ Voorwaarde",
    make: () => ({ status: { who: "self", is: "vulnerable" } }),
    get: () => liveStatic().whenExpr,
    set: (e) => { const t = liveStatic(); if (e === undefined) delete t.whenExpr; else t.whenExpr = e; },
    after: () => { refreshStaticRowWarnings(row, liveStatic()); ceHost.autosave(); }
  }));
  refreshStaticRowWarnings(row, s);
  return row;
}

function refreshStaticRowWarnings(row, s){
  const box = row.querySelector(".static-warnings");
  if (!box) return;
  const issues = staticIssues(s);
  box.style.display = issues.length ? "" : "none";
  box.innerHTML = issues.map(i => `<div>⚠ ${escapeHtml(i)}</div>`).join("");
}

function addStatic(){
  const card = ceCard();
  if (!card) return;
  if (!card.statics) card.statics = [];
  card.statics.push(normalizeStatic({ type: "stat", key: "mind", value: 1 }));
  renderStaticsList(card);
  ceHost.autosave();
}

function removeStatic(staticId){
  const card = ceCard();
  if (!card) return;
  card.statics = (card.statics || []).filter(s => s.id !== staticId);
  renderStaticsList(card);
  ceHost.autosave();
}

// Muteert de bestaande static-objecten in place, zodat onbekende extra velden (nieuwere sessie) behouden blijven.
function syncStaticsFromForm(card){
  if (!card || !card.statics) return;
  document.querySelectorAll("#statics-list .static-row").forEach(row => {
    const s = card.statics.find(x => x.id === row.dataset.staticId);
    if (!s) return;
    s.type = row.querySelector(".st-type").value;
    const keyField = row.querySelector(".st-key-field");
    s.key = (keyField && keyField.style.display !== "none") ? row.querySelector(".st-key").value : "";
    s.value = toNum(row.querySelector(".st-value").value, 0);
    s.scope = row.querySelector(".st-scope").value;
    s.condition = row.querySelector(".st-condition").value;
    // Big bang (Hiaat 4/7): schade-velden en modus.
    if (s.type === "damageDelta" || s.type === "damageConvert"){
      const q = (c) => row.querySelector(c);
      s.dealtBy = q(".st-dealtby").value; s.to = q(".st-to").value; s.damageType = q(".st-dmgtype").value; s.sourceKind = q(".st-srckind").value;
      if (s.type === "damageConvert"){ s.fromType = q(".st-fromtype").value; s.toType = q(".st-totype").value; } else { delete s.fromType; delete s.toType; }
    } else { ["dealtBy", "to", "damageType", "sourceKind", "fromType", "toType"].forEach(k => delete s[k]); }
    // Fase 1.2: costDelta-filter (type/subtype/thema).
    if (s.type === "costDelta"){
      const f = { type: row.querySelector(".st-f-type").value, subtype: row.querySelector(".st-f-sub").value.trim(), theme: row.querySelector(".st-f-theme").value };
      if (f.type || f.subtype || f.theme) s.filter = f; else delete s.filter;
    }
    const md = row.querySelector(".st-mode").value.trim();
    if (md) s.mode = md; else delete s.mode;
  });
}
