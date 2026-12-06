/* =========================================================================
   rules-glossary.js — de spelregels in de app (ROADMAP 3.1, 2026-12-06).

   Bron: docs/spelregels/Spelregels.md. tools/scripts/spelregels-naar-app.js leest dat bestand en schrijft
   shared/rules-text.js (RULES_VERSION, RULES_MARKDOWN, RULES_GLOSSARY). Deze module bevat enkel pure functies
   en de weergave:
     - parseRulesVersion(md), parseRulesGlossary(md)   lezen Spelregels.md (ook gebruikt door de generator en de tests)
     - annotateRulesText(html)                         zet keywords in (al ge-escapete) kaarttekst in <span class="kw">
     - rulesTermsForCard(card)                         welke keywords horen bij een kaart (type, subtype, keywords, tekst)
     - buildKeywordLegendHtml(card), buildCardPreviewHtml(card)   uitleg naast een kaart (hover-preview, zoom)
     - renderRulesMarkdown(md)                         eenvoudige Markdown -> HTML voor het regelsvenster
   Geen state, geen DOM-mounting. Laden: na card-render.js (of ervoor; card-render controleert met typeof). Zonder
   rules-text.js werkt alles, maar zonder keywords.
   ========================================================================= */

// "Version 0.9.1 (2026-12-06)." -> "0.9.1"
function parseRulesVersion(md){
  const m = String(md || "").match(/^Version\s+([0-9][0-9.]*)/m);
  return m ? m[1].replace(/\.$/, "") : "";
}

// De tabel onder "## 11. Keywords": | Keyword | Also matches | Meaning | See |
// -> [{ term, aliases: [...], text, section }]. Rijen zonder term vallen weg.
function parseRulesGlossary(md){
  const lines = String(md || "").split(/\r?\n/);
  const start = lines.findIndex(l => /^##\s+\d+\.\s+Keywords\b/i.test(l));
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++){
    const l = lines[i];
    if (/^##\s/.test(l)) break;
    if (!/^\s*\|/.test(l)) continue;
    const cells = l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim());
    if (cells.length < 3) continue;
    if (/^-+$/.test(cells[0].replace(/:/g, "")) || /^keyword$/i.test(cells[0])) continue;
    const term = cells[0].replace(/\*\*/g, "").trim();
    if (!term) continue;
    const aliases = (cells[1] || "").split(",").map(a => a.replace(/\*\*/g, "").trim()).filter(Boolean);
    out.push({ term, aliases, text: (cells[2] || "").trim(), section: (cells[3] || "").trim() });
  }
  return out;
}

function rulesGlossaryList(){
  return (typeof RULES_GLOSSARY !== "undefined" && Array.isArray(RULES_GLOSSARY)) ? RULES_GLOSSARY : [];
}

function rulesEscapeRe(s){ return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

// Woorden die in gewone Engelse zinnen vaak voorkomen ("the rest of", "ready to", "block", "a stack of"): enkel met
// hoofdletter als keyword herkend. Alle andere keywords ook in kleine letters (kaartteksten zijn daarin niet consequent:
// "inflict", "gain 1 action", "a time counter").
const RULES_CASE_STRICT = ["rest", "ready", "readies", "block", "blocking", "stack"];
// Regex-bron voor één schrijfwijze: vrije hoofdletter per woord (behalve het eerste woord van RULES_CASE_STRICT),
// en altijd een optionele meervouds-s.
function rulesPhrasePattern(phrase){
  const words = String(phrase).trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const strict = RULES_CASE_STRICT.includes(String(phrase).trim().toLowerCase());
  const pat = words.map((w, i) => {
    if (i === 0 && strict) return rulesEscapeRe(w);
    const f = w.charAt(0);
    const head = (f.toLowerCase() !== f.toUpperCase()) ? `[${f.toUpperCase()}${f.toLowerCase()}]` : rulesEscapeRe(f);
    return head + rulesEscapeRe(w.slice(1));
  }).join("\\s+");
  return pat + "(?:s|es)?";
}

let rulesMatcherCache = null;
// Eén regex over alle termen en aliassen (langste eerst, zodat "Time Counter" voor "Counter" komt), met de term per groep.
function rulesMatcher(glossary){
  const list = glossary || rulesGlossaryList();
  if (!glossary && rulesMatcherCache && rulesMatcherCache.list === list) return rulesMatcherCache;
  const phrases = [];
  list.forEach(e => [e.term].concat(e.aliases || []).forEach(p => { if (p) phrases.push({ phrase: p, entry: e }); }));
  phrases.sort((a, b) => b.phrase.length - a.phrase.length);
  const byLower = {};
  phrases.forEach(p => { byLower[p.phrase.toLowerCase()] = p.entry; });
  const re = phrases.length ? new RegExp("(?<![A-Za-z])(" + phrases.map(p => rulesPhrasePattern(p.phrase)).join("|") + ")(?![A-Za-z])", "g") : null;
  const lookup = (found) => {
    const low = found.toLowerCase().replace(/\s+/g, " ");
    if (byLower[low]) return byLower[low];
    const noEs = low.replace(/es$/, ""), noS = low.replace(/s$/, "");
    return byLower[noEs] || byLower[noS] || null;
  };
  const m = { list, re, lookup };
  if (!glossary) rulesMatcherCache = m;
  return m;
}

function rulesAttr(s){ return String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// Zet keywords in ge-escapete tekst (escapeHtml uit card-render.js: enkel & < >) in een span met de uitleg als title.
// Werkt niet op tekst die al HTML-tags bevat. Zonder woordenlijst: tekst ongewijzigd.
function annotateRulesText(escapedText, glossary){
  const text = String(escapedText == null ? "" : escapedText);
  const m = rulesMatcher(glossary);
  if (!m.re || !text) return text;
  return text.replace(m.re, (found) => {
    const e = m.lookup(found);
    if (!e) return found;
    const tip = e.term + " — " + e.text + (e.section ? " (" + e.section + ")" : "");
    return `<span class="kw" data-kw="${rulesAttr(e.term)}" title="${rulesAttr(tip)}">${found}</span>`;
  });
}

// Alle keywords die bij een kaart horen, in volgorde: type, subtypes, keywords-veld, Slumber/Temporal, dan de tekst.
function rulesTermsForCard(card, glossary){
  if (!card) return [];
  const m = rulesMatcher(glossary);
  const out = [];
  const add = (e) => { if (e && !out.includes(e)) out.push(e); };
  const byTerm = (t) => t ? m.list.find(e => e.term.toLowerCase() === String(t).toLowerCase()) : null;
  add(byTerm(card.type));
  (Array.isArray(card.subtypes) ? card.subtypes : []).forEach(t => add(byTerm(t)));
  (Array.isArray(card.keywords) ? card.keywords : []).forEach(t => add(byTerm(t)));
  if ((parseInt(card.slumber, 10) || 0) > 0) add(byTerm("Slumber"));
  if ((parseInt(card.temporal, 10) || 0) > 0) add(byTerm("Temporal"));
  if (m.re && card.gameText){
    const re = new RegExp(m.re.source, "g");
    let r;
    while ((r = re.exec(String(card.gameText))) !== null) add(m.lookup(r[0]));
  }
  return out;
}

function rulesHtml(s){ return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

// Uitleg-blokjes naast een kaart (zoals de keyword-vakjes in andere digitale kaartspellen). Leeg als er geen keywords zijn.
function buildKeywordLegendHtml(card, opts){
  const terms = rulesTermsForCard(card, opts && opts.glossary);
  const max = (opts && opts.max) || 8;
  if (!terms.length) return "";
  return `<div class="kw-legend">` + terms.slice(0, max).map(e =>
    `<div class="kw-legend-item"><div class="kw-legend-term">${rulesHtml(e.term)}${e.section ? `<span class="kw-legend-sec">${rulesHtml(e.section)}</span>` : ""}</div>` +
    `<div class="kw-legend-text">${rulesHtml(e.text)}</div></div>`).join("") +
    (terms.length > max ? `<div class="kw-legend-more">+${terms.length - max} meer — zie 📖 Regels</div>` : "") + `</div>`;
}

// Kaart + uitleg naast elkaar (hover-preview, zoom). Zonder buildCardFrameHtml: enkel de uitleg.
function buildCardPreviewHtml(card, opts){
  const frame = (typeof buildCardFrameHtml === "function") ? buildCardFrameHtml(card) : "";
  const legend = buildKeywordLegendHtml(card, opts);
  return legend ? `<div class="card-with-kw">${frame}${legend}</div>` : frame;
}

// ---- Eenvoudige Markdown -> HTML (enkel wat Spelregels.md gebruikt) ----
// Koppen (#, ##, ###), alinea's, lijsten (- en 1.), tabellen, citaat (>), horizontale lijn, **vet**, *cursief*, `code`.
// Koppen krijgen een id (rules-<n>-...) zodat "§8" naar "## 8. Damage" kan springen.
function rulesInline(s){
  return rulesHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}
function rulesHeadingId(text){
  const m = String(text).match(/^(\d+)\./);
  return "rules-" + (m ? m[1] : String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""));
}
function renderRulesMarkdown(md){
  const lines = String(md || "").split(/\r?\n/);
  const out = [];
  let para = [], list = null, table = null;
  const flushPara = () => { if (para.length){ out.push(`<p>${rulesInline(para.join(" "))}</p>`); para = []; } };
  const flushList = () => { if (list){ out.push(`<${list.tag}>` + list.items.map(i => `<li>${rulesInline(i)}</li>`).join("") + `</${list.tag}>`); list = null; } };
  const flushTable = () => {
    if (!table) return;
    const rows = table.filter(r => !r.every(c => /^:?-+:?$/.test(c)));
    if (rows.length){
      out.push(`<table class="rules-table"><thead><tr>${rows[0].map(c => `<th>${rulesInline(c)}</th>`).join("")}</tr></thead><tbody>` +
        rows.slice(1).map(r => `<tr>${r.map(c => `<td>${rulesInline(c)}</td>`).join("")}</tr>`).join("") + `</tbody></table>`);
    }
    table = null;
  };
  const flushAll = () => { flushPara(); flushList(); flushTable(); };
  lines.forEach(raw => {
    const l = raw.replace(/\s+$/, "");
    let m;
    if (!l.trim()){ flushAll(); return; }
    if (/^\s*\|/.test(l)){
      flushPara(); flushList();
      table = table || [];
      table.push(l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(c => c.trim()));
      return;
    }
    flushTable();
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))){
      flushAll();
      const lvl = m[1].length;
      out.push(`<h${lvl} id="${rulesHeadingId(m[2])}">${rulesInline(m[2])}</h${lvl}>`);
      return;
    }
    if (/^-{3,}$/.test(l.trim())){ flushAll(); out.push("<hr>"); return; }
    if ((m = l.match(/^>\s?(.*)$/))){ flushAll(); out.push(`<blockquote>${rulesInline(m[1])}</blockquote>`); return; }
    if ((m = l.match(/^\s*[-*]\s+(.*)$/)) || (m = l.match(/^\s*\d+\.\s+(.*)$/))){
      flushPara();
      const tag = /^\s*\d+\./.test(l) ? "ol" : "ul";
      if (list && list.tag !== tag) flushList();
      list = list || { tag, items: [] };
      list.items.push(m[1]);
      return;
    }
    if (list && /^\s{2,}\S/.test(raw)){ list.items[list.items.length - 1] += " " + l.trim(); return; }
    flushList();
    para.push(l.trim());
  });
  flushAll();
  return out.join("\n");
}

// Zoeken in de woordenlijst (regelsvenster): term, aliassen en uitleg, hoofdletterongevoelig.
function searchRulesGlossary(query, glossary){
  const q = String(query || "").trim().toLowerCase();
  const list = glossary || rulesGlossaryList();
  if (!q) return list.slice();
  return list.filter(e => [e.term].concat(e.aliases || [], [e.text]).some(x => String(x).toLowerCase().includes(q)));
}
