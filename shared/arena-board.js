/* arena-board.js — het bord van de arena (ROADMAP 3.8, 2026-12-15). ENKEL weergave: wat mag, wat iets kost en wat er gebeurt, komt uit de
   engine (legalActions, previewStackDamage, attackCheck, ...). Een zet gaat via env.perform naar de bestaande functies van arena.html, die
   hem bij een gast naar de host sturen. Kaarten: card-render.js. Stijl: arena-board.css.

   const board = createArenaBoard({ mount, engine, findCard, getArena, seat, perform, moveHand, openConsult, newGame, overlayOpen, netStatus, sendChat, timeStr });
     seat()            welke speler onderaan zit (de ander zit bovenaan)
     perform(idx, zet) zet uit engine.legalActions, of { kind: "placeDestiny" | "block", ... }
     netStatus()       { text, bad } of null
     openMenu()        het menu van de arena (ook met Escape)
   board.render() na elke wijziging, board.show(true/false), board.toast(tekst), board.chatChanged().

   Laden na card-render.js, game-engine.js, hat-avatar.js en (optioneel) rules-glossary.js. */
function createArenaBoard(env){
"use strict";
const root = document.createElement("div"); root.id = "ab"; env.mount.append(root);
root.innerHTML = AB_SPRITE + `<div id="ab-board"></div><svg id="ab-arrows" aria-hidden="true"></svg><div id="ab-fly"></div><div id="ab-drag"></div><div id="ab-prev"></div><div id="ab-toast" role="status"></div>
<aside id="ab-log" class="drawer"><button type="button" class="x" data-close aria-label="Sluiten">×</button><h3>Verloop</h3><ol></ol><h3>Chat</h3><ol id="ab-chat"></ol><form><input maxlength="500" placeholder="Zeg iets" aria-label="Chatbericht"><button class="btn primary">Stuur</button></form></aside>
<div id="ab-plist"><div class="in"></div></div>`;
const $ = (s, r) => (r || root).querySelector(s), $$ = (s, r) => Array.from((r || root).querySelectorAll(s));
const esc = s => String(s === undefined || s === null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const sym = id => `<svg class="sym" aria-hidden="true"><use href="#ab-${id}"/></svg>`;
const E = env.engine, findCard = env.findCard;
let A = null, on = false, ME = 0, OPP = 1, sel = null, resting = false, dragging = null, prevNums = {}, unread = 0;
const ROOMS = [["inPlayBody", "body", "Body"], ["inPlayMind", "mind", "Mind"], ["inPlaySoul", "soul", "Soul"]];
const ZKEY = { inPlayBody: "body", inPlayMind: "mind", inPlaySoul: "soul" };

const P = i => A.players[i];
const name = i => P(i).name;

/* ---------- veel tonen zonder te tellen ----------
   Tot 5: losse fiches. Daarboven smelten ze samen: 5 = een groter voorwerp, 25 = een pronkstuk, met het totaal ernaast. */
function tokens(kind, n, opt){
  opt = opt || {}; n = Math.max(0, n | 0);
  const base = { candle: "candle", shield: "shield", drop: "drop" }[kind];
  let t = [];
  if (n <= 5) t = Array(n).fill(1);
  else { const q = Math.floor(n / 25); t = Array(Math.min(q, 4)).fill(25).concat(Array(Math.floor(n % 25 / 5)).fill(5), Array(n % 5).fill(1)); }
  // "will": zoveel gaan er weg als je de schade neemt; van achteren af.
  let will = opt.will || 0; const mark = t.map(() => false);
  for (let i = t.length - 1; i >= 0 && will > 0; i--){ mark[i] = true; will -= t[i]; }
  let h = t.map((v, i) => `<i class="t${v}${mark[i] ? " will" : ""}">${sym(base + (v === 1 ? "" : v))}</i>`).join("");
  if (opt.base && n < opt.base && opt.base <= 5) h += `<i class="t1 out">${sym("snuffed")}</i>`.repeat(opt.base - n);
  if (opt.plus) h += `<i class="t1 ghost">${sym(base)}</i>`;
  const num = n > 5 ? `<span class="n">${n}</span>` : "";
  const was = prevNums[opt.key]; prevNums[opt.key] = n;
  return `<span class="tk ${kind}${kind === "candle" ? " flick" : ""}${was !== undefined && n > was ? " grew" : ""}" role="img" aria-label="${n} ${opt.label}" title="${n} ${opt.label}">${h}${num}</span>`;
}

/* ---------- kaarten: de bouwstenen komen uit card-render.js ---------- */
const GONE = { name: "Verwijderde kaart", type: "Manifestation", body: "", mind: "", soul: "" };
const marks = (n, id, cls, t) => n > 0 ? `<span class="m ${cls}" title="${n} ${t}">${n <= 4 ? `<i>${sym(id)}</i>`.repeat(n) : `<i>${sym(id)}</i>${n}`}</span>` : "";
const modsOf = ci => (ci.counters && ci.counters.statMods) || null;
function boardCard(ci, zone, pi, cls){
  const c = findCard(ci.cardId) || GONE, k = ZKEY[zone], cnt = ci.counters || {}, status = k ? permanentStatusLabel(c, zone, cnt) : "";
  const tags = [status && `<span class="bad" title="De volgende schade vernietigt deze kaart">${esc(status)}</span>`, cnt.suppressed && `<span title="Door ${esc(cnt.suppressed)}">Geen effecten</span>`,
    ci.hold && `<span title="Blijft exhausted door ${esc(ci.hold.label)}">Vastgehouden</span>`, ci.token && "<span>Token</span>", ci.chosenMode && `<span>${esc(ci.chosenMode)}</span>`].filter(Boolean).join("");
  return `<button type="button" class="card bc wz-play ${cardTypeClass(c)}${ci.tapped ? " tapped" : ""}${cls || ""}" data-iid="${ci.instanceId}" data-key="c:${ci.instanceId}" data-zone="${zone}"${pi === ME ? " data-mine" : ""} data-pi="${pi}" data-card="${esc(ci.cardId)}" aria-label="${esc(c.name)}${ci.tapped ? ", exhausted" : ""}">
    <span class="inner">${cardArtHtml(c)}${cardNameHtml(c)}<span class="marks">${marks(cnt.white, "hour", "t", "Time Counters")}${marks(cnt.time, "hour", "t", "Time Counters (Temporal)")}${marks(cnt.black, "wound", "d", "schade")}</span>${tags ? `<span class="tags">${tags}</span>` : ""}${k ? cardStatsHtml(c, { main: k, mods: modsOf(ci) }) : ""}</span></button>`;
}
function handCard(ci, cls){
  const c = findCard(ci.cardId) || GONE;
  return `<button type="button" class="card hc wz-tile ${cardTypeClass(c)}${cls || ""}" data-iid="${ci.instanceId}" data-zone="hand" data-mine data-pi="${ME}" data-card="${esc(ci.cardId)}" aria-label="${esc(c.name)}, ${esc(c.type)}">${cardCostHtml(c)}<span class="inner">${cardArtHtml(c)}${cardStatsHtml(c, { mods: modsOf(ci) })}${cardNameHtml(c, `<small>${esc(c.type)}</small>`)}</span></button>`;
}

/* ---------- wat mag er nu? (alles uit de engine) ---------- */
const top = () => A.stack[A.stack.length - 1] || null;
const keyOf = a => {
  if (a.kind === "placeDestiny") return `z:${ME}:${a.destZone}`;
  const t = a.kind === "cast" ? a.targetInfo : a.targetRef;
  if (a.kind === "attack" && !t) return `z:${OPP}:${a.zone}`;
  if (t && (t.onStack || t.kind === "stack")) return "s:" + (t.stackInstanceId || t.instanceId);
  if (t && t.instanceId) return "c:" + t.instanceId;
  if (t && t.kind === "zone") return `z:${t.playerIdx}:${t.zone}`;
  if (a.kind === "cast" && a.destZone) return `z:${a.destPlayerIdx}:${a.destZone}`;
  return a.kind === "cast" ? "table" : "self";
};
function myActions(){
  if (A.readyCheck){
    const out = [];
    ["hand", "inPlayBody", "inPlayMind", "inPlaySoul"].forEach(z => P(ME)[z].forEach(ci => zonesForCard(findCard(ci.cardId)).forEach(d => {
      if (d !== z && E.checkPlaceDestiny(ME, ME, z, ci.instanceId, ME, d).ok) out.push({ kind: "placeDestiny", instanceId: ci.instanceId, src: z, destZone: d }); })));
    return out;
  }
  return E.legalActions(ME);
}
function act(a){
  sel = null; resting = false; closePop(); clearCost();
  env.perform(ME, a); render();
}

/* ---------- tekenen ---------- */
const place = () => { const m = {}; A.players.forEach((p, i) => ["deck", "hand", "discard", "banished", "inPlayBody", "inPlayMind", "inPlaySoul"].forEach(z => p[z].forEach(ci => { m[ci.instanceId] = { i, z, id: ci.cardId }; }))); A.stack.forEach(e => { m[e.instanceId] = { i: e.casterIdx, z: "stack", id: e.cardId }; }); return m; };
let before = null;
function snapshot(){ const r = {}; $$("#ab-board [data-iid]").forEach(e => { r[e.dataset.iid] = e.getBoundingClientRect(); }); return { rects: r, loc: before ? before.loc : {} }; }
const pileRect = l => { const e = $(`[data-pile="${l.i}:${l.z}"]`) || (l.z === "stack" ? $("#ab-table") : null); return e ? e.getBoundingClientRect() : null; };

// De stat van de Wizard met statics en tijdelijke wijzigingen; groen of rood als ze afwijkt van de basis.
function statHtml(pi, k){
  const i = statDisplayInfo(A.players, pi, k, E.staticFind), t = i.direction === "none" ? "" : ` class="${i.direction}" title="Basis ${i.base}"`;
  return `<b${t}>${i.effective}</b>`;
}
function wingRow(pi){
  const t = top(), pv = t && t.isDamage && t.targetIdx === pi && !t.targetCardRef ? E.previewStackDamage(t.instanceId) : null;
  const cand = pv && pi === ME ? E.stackDamageBlockCandidates(t.instanceId).map(c => c.ref.instanceId) : [];
  const blk = pv ? pv.blockers.map(b => b.ref.instanceId) : [];
  const can = new Set(sel || resting ? [] : myActions().map(a => a.instanceId));
  return ROOMS.map(([z, k, label]) => {
    const sh = P(pi).counters[k + "Shield"] || 0, hit = pv && t.damageType === k;
    const cards = P(pi)[z].map(ci => boardCard(ci, z, pi, (can.has(ci.instanceId) && pi === ME ? " can" : "") + (cand.includes(ci.instanceId) ? " blocker" : "") + (blk.includes(ci.instanceId) ? " blocking" : ""))).join("");
    const wall = sh > 0 || (resting && pi === ME) ? tokens("shield", sh, { key: pi + k, label: label + "-schild" + (sh === 1 ? "" : "en"), will: hit ? pv.absorbed : 0, plus: resting && pi === ME })
      : `<span class="status"><i>${sym("broken")}</i>${{ body: "Vulnerable", mind: "Confused", soul: "Forlorn" }[k]}</span>`;
    if (!sh) prevNums[pi + k] = 0;
    return `<section class="room ${k}${hit ? " hurt" : ""}${resting && pi === ME ? " target" : ""}" data-key="z:${pi}:${z}" aria-label="${label} van ${esc(name(pi))}"><div class="ribbon">${label} ${statHtml(pi, k)}</div><div class="cards">${cards}</div><div class="wallrow" style="--c:var(--${k})">${wall}</div></section>`;
  }).join("");
}
function pile(pi, z, label, hit){
  const l = P(pi)[z], n = l.length, open = z !== "deck", c = open && n ? findCard(l[n - 1].cardId) : null;
  const can = z === "deck" && pi === ME && !A.readyCheck && !A.gameOver && !sel && !resting && E.legalActions(ME).some(a => a.kind === "drawWithAction");
  const lay = open ? (c ? `<span class="lay" style="${z === "banished" ? "filter:grayscale(1) brightness(.6)" : ""}">${cardArtHtml(c)}</span>` : "") : `<span class="lay back"></span>`;
  return `<button type="button" class="pile${n ? "" : " empty"}${can ? " draw" : ""}" data-pile="${pi}:${z}" title="${label}${can ? ": trek een kaart voor 1 Action" : ""}" aria-label="${label}, ${n} kaarten"><span class="plab">${label}</span>${lay}<span class="cnt">${n}</span>${hit ? `<span class="burn">−${hit}</span>` : ""}</button>`;
}
const isBurden = e => { const c = e.cardId && findCard(e.cardId); return !!c && c.type === "Burden"; };
function stackHtml(){
  return A.stack.map((e, i) => {
    const isTop = i === A.stack.length - 1, by = `<canvas class="by" width="64" height="64" data-hat="${e.casterIdx}"></canvas>`;
    if (e.isDamage){
      const t = e.damageType === "untyped" ? "body" : e.damageType, pv = E.previewStackDamage(e.instanceId), tgt = e.targetCardRef ? "" :
        pv.replacedBy.length ? `<span>${esc(pv.replacedBy.join(", "))}</span>` : [pv.blocked ? `<span title="geblokkeerd">−${pv.blocked} <i>${sym("wound")}</i></span>` : "", pv.prevented + pv.reduced ? `<span title="voorkomen">−${pv.prevented + pv.reduced} voorkomen</span>` : "",
          pv.absorbed ? `<span title="het schild vangt dit op">−${pv.absorbed} <i>${sym("shield")}</i></span>` : "", `<span title="kaarten die gebanisht worden">${pv.banishes} banish</span>`].join("");
      return `<div class="se${isTop ? " top" : ""}" data-key="s:${e.instanceId}" data-sid="${e.instanceId}">${by}<div class="hit" style="--sc:var(--${t})"><div class="src"><b>${esc(e.sourceLabel)}</b>${e.targetCardRef ? "" : `<span class="on">treft ${e.targetIdx === ME ? "jou" : esc(name(e.targetIdx))}</span>`}</div><div class="big">${e.amount}<span>${{ body: "Body", mind: "Mind", soul: "Soul", untyped: "schade" }[e.damageType]} damage</span></div><div class="sum">${tgt}</div></div></div>`;
    }
    if (e.isInflict || e.isAbility || e.isConsult){
      const c = findCard(e.isInflict ? e.burdenCardId : e.sourceCardId);
      return `<div class="se${isTop ? " top" : ""}" data-key="s:${e.instanceId}" data-sid="${e.instanceId}">${by}<div class="hit" style="--sc:#6b4a2a"${c ? ` data-card="${c.id}"` : ""}><div class="src">${esc(e.sourceLabel)}</div><div class="big"><span>${e.isInflict ? `${esc(c ? c.name : "Burden")}${e.amount > 1 ? " ×" + e.amount : ""}` : esc(e.effectText || "Consult")}</span></div><div class="sum">${e.isInflict ? "naar de discard van " + esc(name(e.targetIdx)) : ""}</div></div></div>`;
    }
    const bd = isBurden(e) ? `<span class="why">${e.casterIdx === ME ? "Jij" : esc(name(e.casterIdx))} ${e.isDiscardTrigger ? "discardt" : "speelt"}</span>` : "";
    return `<div class="se${isTop ? " top" : ""}" data-sid="${e.instanceId}">${by}${bd}${boardCard(e, "stack", e.casterIdx).replace('data-key="c:', 'data-key="s:')}</div>`;
  }).join("");
}
function button(){
  const t = top(), leg = A.readyCheck ? [] : E.legalActions(ME), f = k => leg.find(a => a.kind === k);
  if (A.gameOver) return { t: "Nieuw duel", go: env.newGame };
  if (A.readyCheck && A.readyCheck.ready[ME]) return { t: "Toch niet klaar", h: `Wachten op ${name(OPP)}`, go: () => act({ kind: "ready" }) };
  if (A.readyCheck){ const left = P(ME).hand.some(ci => { const c = findCard(ci.cardId); return c.type === "Destiny" && zonesForCard(c).length; }); return left ? { t: "Ready", off: 1, h: "Sleep je Destinies eerst naar een kamer" } : { t: "Ready", go: () => act({ kind: "ready" }) }; }
  if (resting) return { t: "Toch niet", h: "Kies de kamer die een schild bij krijgt", go: () => { resting = false; paint(); } };
  if (f("takeDamage")){ const pv = E.previewStackDamage(t.instanceId);
    if (t.damageType === "untyped") return { t: "Neem de schade", c: "dmg", go: () => menu($("#ab-btn"), "Welke soort?", leg.filter(a => a.kind === "takeDamage").map(a => [{ body: "Body", mind: "Mind", soul: "Soul" }[a.damageType], () => act(a)])) };
    return { t: pv.blocked ? `Offer ${pv.blockers.length}, neem ${Math.max(0, pv.amount - pv.blocked)}` : `Neem ${pv.amount} ${{ body: "Body", mind: "Mind", soul: "Soul" }[t.damageType]}`, c: "dmg", h: E.stackDamageBlockCandidates(t.instanceId).length ? "Klik op een kaart in die kamer om ermee te blokkeren" : "", go: () => act(f("takeDamage")) }; }
  if (f("takeInflict")) return { t: "Neem de Burden", c: "dmg", go: () => act(f("takeInflict")) };
  if (f("consult")) return { t: "Bekijk de kaarten", go: () => env.openConsult(t.instanceId) };
  if (t && (t.isRest || t.isTrigger)) return f("resolve") ? { t: "Pass", h: t.isRest ? `${name(t.casterIdx)} rust. Laatste kans om te reageren` : "Of reageer met een Hex", go: () => act(f("resolve")) }
    : { t: t.isRest ? "Je rust" : `${name(OPP)} is aan zet`, off: 1, h: `${name(OPP)} mag nog reageren` };
  if (f("resolve")) return t.casterIdx === ME ? { t: "Resolve", h: "Niemand reageert", go: () => act(f("resolve")) } : { t: "Pass", h: isBurden(t) ? `${name(t.casterIdx)} ${t.isDiscardTrigger ? "discardt" : "speelt"} een eigen Burden` : "Of reageer met een Hex", go: () => act(f("resolve")) };
  if (f("endTurn")) return { t: "Rest", go: () => { resting = true; sel = null; paint(); } };
  return { t: `${name(OPP)} is aan zet`, off: 1 };
}
function paint(){
  A = env.getArena(); if (!on || !A || A.phase !== "board") return;
  const seat = env.seat(); if (seat !== ME){ ME = seat; OPP = 1 - seat; sel = null; resting = false; before = null; prevNums = {}; endDrag(); }
  if (resting && (A.turn !== ME || A.stack.length || A.readyCheck)) resting = false;
  const snap = snapshot(), prevLoc = snap.loc, t = top(), acts = myActions();
  if (sel && !acts.some(a => a.instanceId === sel.iid)) sel = null;
  const playable = new Set(acts.map(a => a.instanceId)), keep = A.readyCheck ? null : E.handKeepIds(ME);
  const pv = t && t.isDamage && !t.targetCardRef ? E.previewStackDamage(t.instanceId) : null, hitPile = (pi, k) => pv && t.targetIdx === pi && t.damageType === k ? pv.banishes : 0;
  const net = env.netStatus(), netBad = net && net.bad, B = button(), last = A.log.filter(l => !/pay-cost|spite/.test(l.type)).slice(-1)[0];
  const side = (pi) => `<div class="who${A.turn === pi ? " turn" : ""}">${P(pi).avatar ? `<img class="hat" src="${esc(P(pi).avatar)}" alt="">` : `<canvas class="hat" width="160" height="160" data-hat="${pi}"></canvas>`}<span class="nm">${esc(name(pi))}${A.readyCheck ? `<span class="sub">${A.readyCheck.ready[pi] ? "Klaar" : "Bereidt zich voor"}</span>` : ""}${buffs(pi)}</span></div>`;
  const left = pi => `<div class="side l">${pi === ME ? `<div class="piles">${pile(pi, "deck", "Deck", hitPile(pi, "body"))}</div>` + side(pi) : side(pi) + pile(pi, "deck", "Deck", hitPile(pi, "body"))}</div>`;
  const right = pi => `<div class="side r"><div class="piles">${pile(pi, "discard", "Discard", hitPile(pi, "soul"))}${pile(pi, "banished", "Banished")}</div></div>`;
  const act_ = pi => tokens("candle", P(pi).counters.actions, { key: pi + "act", label: "Actions", base: E.effStat(pi, "body") }), spt = pi => tokens("drop", P(pi).counters.spite, { key: pi + "spite", label: "Spite" });
  $("#ab-board").className = A.stack.length ? "busy" : "";
  $("#ab-board").innerHTML = `
   <div class="row opp">${left(OPP)}<div class="mid">${act_(OPP)}<div class="backs" data-pile="${OPP}:hand" style="position:relative">${P(OPP).hand.map(ci => `<span class="back" data-iid="${ci.instanceId}"></span>`).join("")}${hitPile(OPP, "mind") ? `<span class="pile" style="position:absolute;inset:0;margin:auto"><span class="burn">−${hitPile(OPP, "mind")}</span></span>` : ""}</div>${spt(OPP)}</div>${right(OPP)}</div>
   <div class="wing opp">${wingRow(OPP)}</div>
   <div id="ab-court"><div id="ab-tools"><button type="button" class="tool" data-open="ab-log" title="Verloop en chat" aria-label="Verloop en chat"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round"><path d="M5 3h10a2 2 0 0 1 0 4H7v8a2 2 0 1 1-4 0V5a2 2 0 0 1 2-2ZM7 15a2 2 0 0 0-2 2h8a2 2 0 0 0 2-2V7M9.500 10h3M9.500 13h3"/></svg>${unread ? `<span class="dot">${unread}</span>` : ""}</button><button type="button" class="tool" data-menu title="Menu (Esc)" aria-label="Menu"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linecap="round"><path d="M4 6h12M4 10h12M4 14h12"/></svg>${netBad ? `<span class="dot">!</span>` : ""}</button><div id="ab-last">${netBad ? esc(net.text) : last ? esc(last.text.replace(/^[^\p{L}\p{N}"“]+/u, "")) : ""}</div></div>
    <div id="ab-table" data-key="table"><span class="disc"></span>${stackHtml()}</div>
    <div id="ab-go"><span id="ab-hint">${esc(B.h || "")}</span><button type="button" id="ab-btn" class="${B.c || ""}" ${B.off ? "disabled" : ""}>${esc(B.t)}</button></div></div>
   <div class="wing me">${wingRow(ME)}</div>
   <div class="row me">${left(ME)}<div class="mid"><div class="mantel">${act_(ME)}${spt(ME)}</div><div class="hand" data-pile="${ME}:hand">${P(ME).hand.map(ci => handCard(ci, (playable.has(ci.instanceId) ? " can" : A.readyCheck ? "" : " no") + (resting && keep && !keep.includes(ci.instanceId) ? " leave" : ""))).join("")}${hitPile(ME, "mind") ? `<span class="pile" style="position:absolute;left:50%;translate:-50% 0;top:30%;z-index:30"><span class="burn">−${hitPile(ME, "mind")}</span></span>` : ""}</div></div>${right(ME)}</div>`;
  const btn = $("#ab-btn"); if (B.go) btn.onclick = e => { e.stopPropagation(); B.go(); };
  $$("[data-hat]").forEach(drawHat);
  fit(); if (sel){ light(sel.acts); showCost(sel.acts); }
  if (dragging){ const c = $(`#ab-board [data-iid="${dragging.iid}"]`); if (c){ dragging.el = c; c.style.opacity = .25; dragging.acts = myActions().filter(x => x.instanceId === dragging.iid && keyOf(x) !== "self"); light(dragging.acts); } else endDrag(); }
  before = { loc: place() }; fly(snap, prevLoc); arrows(); if (!touchPrev) hidePrev();
  if ($("#ab-log").classList.contains("on")) fillLog();
}
// Meerdere hertekeningen in dezelfde tik (de engine tekent na elke deelstap) worden er een.
let queued = false;
function render(){ if (queued) return; queued = true; queueMicrotask(() => { queued = false; paint(); }); }
function buffs(pi){ const l = E.lingeringFor(pi); return l.length ? `<button type="button" class="buffs" data-buffs="${pi}" title="${esc(l.map(b => b.label + ": " + b.text).join("\n"))}">${l.length} ${l.length === 1 ? "buff" : "buffs"}</button>` : ""; }
function drawHat(cv){ HatAvatar.renderCircle(cv, HatAvatar.getConfig(name(+cv.dataset.hat))); } // shared/hat-avatar.js onthoudt het beeld per hoed
/* Te veel kaarten voor de plaats? Dan schuiven ze over elkaar; er valt nooit iets buiten de kamer. */
function fit(){
  $$(".mid").forEach(m => { const own = $(".mantel", m), tk = $$(".tk", m); m.style.setProperty("--k", 1); if (own){ own.classList.remove("crowd"); if (own.scrollWidth > m.clientWidth) own.classList.add("crowd"); }
    const W = own ? m.clientWidth * .97 : m.clientWidth * .36, w = own ? own.scrollWidth : Math.max(...tk.map(t => t.scrollWidth)); if (w > W) m.style.setProperty("--k", Math.max(.4, W / w * .98)); });
  $$(".cards, .hand, .backs").forEach(box => {
    const k = $$(":scope > .card, :scope > .back", box); if (k.length < 2) return;
    const cs = getComputedStyle(box), W = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), w = k[0].offsetWidth, want = box.classList.contains("cards") ? w * .14 : box.classList.contains("hand") ? -w * .06 : -w * .3;
    const g = Math.min(want, (W - w - 4) / (k.length - 1) - w); k.forEach((e, i) => { if (i) e.style.marginLeft = g + "px"; });
  });
}

/* ---------- bewegen: vergelijk waar elke kaart lag met waar ze nu ligt ---------- */
const still = matchMedia("(prefers-reduced-motion: reduce)");
function fly(snap, prevLoc){
  if (still.matches || !Object.keys(prevLoc).length) return;
  const now = before.loc; let n = 0;
  for (const iid in now){
    const a = prevLoc[iid], b = now[iid], el = $(`#ab-board [data-iid="${iid}"]`), r0 = snap.rects[iid];
    if (!a) continue;
    const moved = a.z !== b.z || a.i !== b.i;
    if (el){
      const r1 = el.getBoundingClientRect(), from = r0 || pileRect(a); if (!from || (!moved && !r0)) continue;
      const dx = from.left + from.width / 2 - r1.left - r1.width / 2, dy = from.top + from.height / 2 - r1.top - r1.height / 2;
      if (Math.abs(dx) + Math.abs(dy) < 3) continue;
      el.animate([{ translate: `${dx}px ${dy}px`, scale: String(Math.min(1.4, from.width / r1.width)), zIndex: 40 }, { translate: "0 0", scale: "1", zIndex: 40 }], { duration: moved ? 420 : 220, delay: moved ? Math.min(n++, 8) * 55 : 0, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" });
    } else if (moved && n < 14){
      const from = r0 || pileRect(a), to = pileRect(b); if (!from || !to) continue;
      const c = findCard(b.id), g = document.createElement("div"), burn = b.z === "banished", hidden = b.z === "deck" && a.z === "deck";
      if (!c || hidden) continue;
      g.className = `card bc wz-play ${cardTypeClass(c)}`; g.style.cssText = `position:absolute;left:${to.left + to.width / 2}px;top:${to.top + to.height / 2}px;margin:calc(-61*var(--u)) 0 0 calc(-48*var(--u))`;
      g.innerHTML = b.z === "deck" ? `<span class="wz-art back" style="width:auto;height:auto"></span>` : cardArtHtml(c) + cardNameHtml(c); $("#ab-fly").append(g);
      const x = from.left + from.width / 2 - to.left - to.width / 2, y = from.top + from.height / 2 - to.top - to.height / 2, d = Math.min(n++, 10) * 110;
      const an = g.animate(burn ? [{ translate: `${x}px ${y}px`, scale: ".7", filter: "none" }, { translate: `${x * .55}px ${y * .55 - 40}px`, scale: "1.25", filter: "sepia(1) saturate(6) hue-rotate(-25deg) brightness(1.2)", offset: .5 }, { translate: "0 0", scale: ".45", filter: "grayscale(1) brightness(.4)", opacity: .2 }] : [{ translate: `${x}px ${y}px`, scale: "1" }, { translate: "0 0", scale: ".6", opacity: .5 }], { duration: burn ? 900 : 420, delay: d, easing: "cubic-bezier(.3,.7,.3,1)", fill: "both" });
      an.onfinish = () => g.remove();
    }
  }
}
function arrows(){
  const svg = $("#ab-arrows"); svg.innerHTML = ""; const t = top(); if (!t) return;
  const s = $(`[data-sid="${t.instanceId}"]`); if (!s) return; const a = s.getBoundingClientRect();
  const list = t.targetCardRef ? [{ kind: "card", instanceId: t.targetCardRef.instanceId, type: t.damageType }] : t.isAbility && t.targetRef ? [t.targetRef] : E.stackEntryTargets(t).concat(isBurden(t) ? [{ kind: "pile", playerIdx: t.destPlayerIdx }] : []); // een Burden gaat naar de discard van wie hem speelt
  list.forEach(g => {
    const el = g.kind === "card" ? $(`#ab-board [data-key="c:${g.instanceId}"]`) : g.kind === "pile" ? $(`#ab-board [data-pile="${g.playerIdx}:discard"]`) : g.kind === "stack" ? $(`#ab-board [data-key="s:${g.instanceId}"]`) : $(`#ab-board [data-key="z:${g.playerIdx}:${g.zone}"]`); if (!el) return;
    const b = el.getBoundingClientRect(), up = b.top < a.top, x1 = a.left + a.width / 2, y1 = up ? a.top : a.bottom, x2 = b.left + b.width / 2, y2 = up ? b.bottom - (g.kind !== "zone" ? 0 : b.height * .22) : b.top + (g.kind !== "zone" ? 0 : b.height * .22);
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", `M${x1} ${y1} C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`); p.setAttribute("stroke", g.type ? `var(--${g.type})` : "var(--gilt-hi)"); p.style.stroke = g.type ? { body: "#ff8a70", mind: "#7cc4f0", soul: "#c3a2f5" }[g.type] : "#f0d591"; svg.append(p);
  });
}

/* ---------- wat gaat dit kosten? De kaarsen en druppels die je zou uitgeven, bewegen ---------- */
function costOf(a){
  if (a.kind === "drawWithAction") return [1, 0];
  const ci = ["hand", "inPlayBody", "inPlayMind", "inPlaySoul"].flatMap(z => P(ME)[z]).find(c => c.instanceId === a.instanceId), c = ci && findCard(ci.cardId); if (!c) return [0, 0];
  if (a.kind === "cast"){ const k = effectiveCastCost(c, ME, A.lingering, A.players, findCard); return [k.action, k.spite]; }
  const costs = a.kind === "attack" ? attackEff(c).costs : a.kind === "ability" ? listAb(a).costs : []; return [actionCostOf(costs), costs.reduce((n, x) => n + (x.type === "Spite" ? +x.value || 0 : 0), 0)];
}
const attackEff = c => getEffectiveEffects(c).find(e => e.kind === "activated" && e.isAttack);
function clearCost(){ $$(".mantel .pay").forEach(e => e.classList.remove("pay")); }
function showCost(acts){
  clearCost(); const l = acts.map(costOf); if (!l.length || l.some(x => x.join() !== l[0].join())) return;
  ["candle", "drop"].forEach((k, j) => { let n = l[0][j]; $$(`.mantel .${k} i:not(.out)`).reverse().forEach(e => { if (n > 0){ e.classList.add("pay"); n -= e.classList.contains("t25") ? 25 : e.classList.contains("t5") ? 5 : 1; } }); });
}
document.addEventListener("pointerover", e => {
  if (!on || sel || dragging || resting || !A || A.readyCheck || !e.target.closest) return; const c = e.target.closest("#ab-board .can, #ab-board .pile.draw");
  if (!c) return clearCost(); showCost(c.classList.contains("pile") ? [{ kind: "drawWithAction" }] : myActions().filter(a => a.instanceId === c.dataset.iid));
});

/* ---------- kiezen: klik of sleep ---------- */
const els = k => $$(`#ab-board [data-key="${k}"]`);
function unlight(){ $$("#ab-board .target").forEach(e => { if (!(resting && e.classList.contains("room"))) e.classList.remove("target"); }); $$("#ab-board .over").forEach(e => e.classList.remove("over")); }
function light(acts){ unlight(); const c = $(`#ab-board [data-iid="${sel ? sel.iid : dragging.iid}"]`); if (sel && c) c.classList.add("sel"); acts.map(keyOf).forEach(k => els(k).forEach(e => e.classList.add("target"))); }
function perform(acts, key, at){
  const m = acts.filter(a => keyOf(a) === key); if (!m.length) return false;
  if (m.length === 1){ act(m[0]); return true; }
  const lab = a => a.kind === "attack" ? "Aanvallen" : a.kind === "ability" ? describeAbilityEffect(listAb(a), "") : (a.targetInfo && a.targetInfo.mode) || ({ inPlayBody: "In Body leggen", inPlayMind: "In Mind leggen", inPlaySoul: "In Soul leggen" }[(a.targetInfo && a.targetInfo.landZone) || a.destZone]) || "Spelen";
  menu(at, "Hoe?", m.map(a => [lab(a), () => act(a)])); return true;
}
const listAb = a => { const ci = ["inPlayBody", "inPlayMind", "inPlaySoul"].flatMap(z => P(ME)[z]).find(c => c.instanceId === a.instanceId); return E.listAbilityEffects(findCard(ci.cardId))[a.abilityIdx]; };
const abText = a => { const e = listAb(a), b = e.burdenId ? findCard(e.burdenId) : null; return `${describeAbilityEffect(e, b ? b.name : "")} (${costText(e.costs)})`; };
const costText = l => l.map(c => ({ Action: `${c.value} Action${c.value > 1 ? "s" : ""}`, Spite: `${c.value} Spite`, ExhaustSelf: "Exhaust", SacrificeSelf: "Sacrifice", Discard: `Discard ${c.value}`, SelfVulnerable: "Vulnerable" }[c.type] || c.type)).join(", ");
function choose(el){
  const iid = el.dataset.iid, acts = myActions().filter(a => a.instanceId === iid);
  if (sel && sel.iid === iid){ sel = null; paint(); return; }
  if (!acts.length){ sel = null; paint(); if (el.hasAttribute("data-mine")) why(el); return; }
  const kinds = []; acts.forEach(a => { const k = a.kind + (a.abilityIdx === undefined ? "" : a.abilityIdx); if (!kinds.some(x => x.k === k)) kinds.push({ k, a }); });
  const start = l => { if (l.length === 1 && ["self"].includes(keyOf(l[0]))) act(l[0]); else { sel = { iid, acts: l }; paint(); } };
  if (kinds.length === 1 && keyOf(acts[0]) !== "self") return start(acts);
  menu(el, findCard(el.dataset.card).name, kinds.map(({ k, a }) => [a.kind === "attack" ? `Aanvallen (${costText(attackEff(findCard(el.dataset.card)).costs)})` : a.kind === "ability" ? abText(a) : "Spelen", () => start(acts.filter(x => x.kind + (x.abilityIdx === undefined ? "" : x.abilityIdx) === k))]));
}
/* Waarom kan deze kaart niet? De engine geeft de reden. */
function why(el){
  if (A.gameOver) return; const c = findCard(el.dataset.card), z = el.dataset.zone; if (!c) return;
  if (ZKEY[z] && !A.readyCheck && attackEff(c)){ const ci = P(ME)[z].find(x => x.instanceId === el.dataset.iid), r = E.attackCheck(ME, z, ci, c, attackEff(c).costs); if (!r.ok) toast(r.reason); return; }
  if (z === "hand"){
    if (A.readyCheck) return toast(c.type === "Destiny" ? E.checkPlaceDestiny(ME, ME, "hand", el.dataset.iid, ME, "inPlayBody").reason : "Het duel is nog niet begonnen.");
    const ci = P(ME).hand.find(x => x.instanceId === el.dataset.iid), r = E.checkCast(ME, ci);
    return toast(!r.ok ? r.reason : c.type === "Manifestation" && !zonesForCard(c).length ? checkZoneForCard(c, "inPlayBody").reason : "Er is nu geen geldig doelwit voor deze kaart.");
  }
}
let down = null;
document.addEventListener("pointerdown", e => {
  if (!on || e.button) return; const c = e.target.closest("#ab-board [data-mine]"); hidePrev();
  if (c && !resting && !c.closest("#ab-table") && !c.classList.contains("blocker")) down = { c, x: e.clientX, y: e.clientY };
  // Aanraakscherm: lang drukken toont de volledige kaart.
  const t = e.pointerType === "touch" && e.target.closest("#ab [data-card]"); clearTimeout(pt); touchPrev = false;
  if (t) pt = setTimeout(() => { if (dragging) return; down = null; touchPrev = true; swallow = true; showPrev(t); }, 450);
});
document.addEventListener("pointermove", e => {
  if (!on) return;
  if (down && !dragging && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 7){
    clearTimeout(pt);
    const iid = down.c.dataset.iid; sel = null; closePop(); dragging = { iid, el: down.c, zone: down.c.dataset.zone, acts: myActions().filter(a => a.instanceId === iid && keyOf(a) !== "self") };
    const g = down.c.cloneNode(true); g.removeAttribute("data-iid"); g.style.marginLeft = 0; $("#ab-drag").replaceChildren(g); $("#ab-drag").style.display = "block"; down.c.style.opacity = .25; light(dragging.acts);
  }
  if (!dragging) return;
  const d = $("#ab-drag"); d.style.translate = `${e.clientX - d.offsetWidth / 2}px ${e.clientY - d.offsetHeight / 2}px`;
  $$("#ab-board .over").forEach(x => x.classList.remove("over")); const t = under(e); if (t) t.classList.add("over");
  else { const i = handSlot(e); if (i >= 0) slideHand(dragging.iid, i); }
});
/* De hand herschikken: de plaats onder de muis, berekend uit de vaste tussenafstand (dus zonder trillen terwijl de kaarten opschuiven). De hand
   zelf vangt geen muis (Actions en Spite staan erachter), daarom op coordinaten en niet met elementsFromPoint. -1 = niet boven de hand. */
function handSlot(e){
  const box = $("#ab-board .hand"); if (!box || !dragging || dragging.zone !== "hand") return -1;
  const r = box.getBoundingClientRect(), k = $$(":scope > .hc", box), n = k.length; if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top) return -1;
  if (n < 2) return 0;
  const a = k[0].offsetLeft + k[0].offsetWidth / 2, s = (k[n - 1].offsetLeft - k[0].offsetLeft) / (n - 1);
  return Math.max(0, Math.min(n - 1, Math.round((e.clientX - r.left - a) / s)));
}
function slideHand(iid, i){
  const box = $("#ab-board .hand"), k = $$(":scope > .hc", box), from = k.findIndex(x => x.dataset.iid === iid); if (from < 0 || from === i) return;
  const old = k.map(x => x.offsetLeft), gap = k[1].style.marginLeft, el = k.splice(from, 1)[0]; k.splice(i, 0, el);
  const was = new Map($$(":scope > .hc", box).map((x, j) => [x, old[j]])); box.insertBefore(el, k[i + 1] || null); k.forEach((x, j) => { x.style.marginLeft = j ? gap : ""; });
  if (!still.matches) k.forEach(x => { const dx = was.get(x) - x.offsetLeft; if (dx && x !== el) x.animate([{ translate: `${dx}px 0` }, { translate: "0 0" }], { duration: 140, easing: "ease-out" }); });
}
const under = e => { for (const x of document.elementsFromPoint(e.clientX, e.clientY)){ const t = x.closest && x.closest("#ab-board .target"); if (t) return t; } return null; };
document.addEventListener("pointercancel", () => { if (on && dragging){ endDrag(); render(); } down = null; clearTimeout(pt); if (touchPrev) hidePrev(); });
document.addEventListener("pointerup", e => {
  if (!on) return; if (e.pointerType === "touch") clearTimeout(pt);
  const slot = handSlot(e), d = dragging, w = down; down = null; if (!d) return; dragging = null; $("#ab-drag").style.display = "none"; swallow = true; setTimeout(() => { swallow = false; }, 0);
  const t = under(e); if (t && perform(d.acts, t.dataset.key, t)) { if ($(".pop")) paintKeepPop(); return; }
  // Terug in de hand gelegd: herschikken. De nieuwe volgorde staat er al; als gast komt de bevestiging van de host even later.
  if (slot >= 0){ slideHand(d.iid, slot); unlight(); const el = $(`#ab-board .hand [data-iid="${d.iid}"]`); if (el) el.style.opacity = ""; env.moveHand(ME, d.iid, slot); return; }
  const room = document.elementsFromPoint(e.clientX, e.clientY).map(x => x.closest && x.closest(".room")).find(Boolean), card = findCard(w.c.dataset.card);
  if (room && room.dataset.key.startsWith("z:" + ME) && d.zone === "hand" && (card.type === "Manifestation" || card.type === "Destiny") && d.acts.length){ const z = checkZoneForCard(card, room.dataset.key.split(":")[2]); if (!z.ok) toast(z.reason); }
  else if (!d.acts.length) why(w.c);
  render();
});
function endDrag(){ dragging = null; down = null; $("#ab-drag").style.display = "none"; }
function paintKeepPop(){ const p = $(".pop"); p.remove(); paint(); root.append(p); }
let swallow = false;
document.addEventListener("click", e => {
  if (!on || !root.contains(e.target)) return;
  if (swallow){ swallow = false; return; }
  if (touchPrev){ hidePrev(); return; }
  if (e.target.closest(".pop, #ab-btn, .drawer")) { const x = e.target.closest("[data-close]"); if (x){ x.closest(".drawer").classList.remove("on"); } return; }
  closePop(); if (e.target.closest("[data-menu]")) return env.openMenu();
  const op = e.target.closest("[data-open]"); if (op){ const n = $("#" + op.dataset.open), open = !n.classList.contains("on"); $$(".drawer").forEach(d => d.classList.remove("on")); if (open){ if (n.id === "ab-log"){ unread = 0; fillLog(); } n.classList.add("on"); } render(); return; }
  const bf = e.target.closest("[data-buffs]"); if (bf) return menu(bf, "Actieve buffs", E.lingeringFor(+bf.dataset.buffs).map(b => [`${b.label}: ${b.text}`, () => {}]));
  if (e.target.closest("#ab-plist")){ $("#ab-plist").classList.remove("on"); return; }
  const tg = e.target.closest("#ab-board .target");
  if (resting){ const r = e.target.closest(".me .room"); if (r){ const k = r.dataset.key.split(":")[2]; return act({ kind: "endTurn", shieldKey: ZKEY[k] + "Shield" }); } resting = false; return paint(); }
  if (sel && tg){ const s = sel; let t = tg; while (t && !s.acts.some(a => keyOf(a) === t.dataset.key)) t = t.parentElement && t.parentElement.closest(".target"); if (t && perform(s.acts, t.dataset.key, t)) return; }
  const b = e.target.closest("#ab-board .blocker"); if (b){ const t = top(); env.perform(ME, { kind: "block", entryId: t.instanceId, ref: { zone: b.dataset.zone, instanceId: b.dataset.iid } }); return render(); }
  const c = e.target.closest("#ab-board [data-mine]"); if (c && !c.closest("#ab-table")) return choose(c);
  const p = e.target.closest("#ab-board button.pile"); if (p){ const [i, z] = p.dataset.pile.split(":"); if (z === "deck"){ if (+i === ME && !A.readyCheck) act({ kind: "drawWithAction" }); } else showPile(+i, z); return; }
  if (sel){ sel = null; paint(); }
});
document.addEventListener("keydown", e => {
  if (!on || env.overlayOpen()) return;
  if (e.key === " " && !e.repeat && !e.target.closest("input, textarea, select, .pop, .drawer, .btn")){ e.preventDefault(); const b = $("#ab-btn"); if (b && !b.disabled) b.click(); }
});
// Escape (arena.html): sluit wat openstaat. false = er stond niets open, dan opent de arena het menu.
function escape(){
  if (dragging) return true;
  const had = !!(sel || resting || $(".pop, .drawer.on, #ab-plist.on"));
  closePop(); $$(".drawer").forEach(d => d.classList.remove("on")); $("#ab-plist").classList.remove("on"); if (sel || resting){ sel = null; resting = false; paint(); }
  return had;
}
document.addEventListener("keyup", e => { if (on && e.key === " " && !e.target.closest("input, textarea, select, .pop, .drawer, .btn")) e.preventDefault(); });
document.addEventListener("contextmenu", e => { if (!on) return; const c = e.target.closest("#ab [data-card]"); if (c){ e.preventDefault(); if (!touchPrev) showPrev(c); } });

/* ---------- grote kaart bij aanwijzen ---------- */
let pt = 0, hov = null, touchPrev = false;
document.addEventListener("pointermove", e => {
  if (!on || e.pointerType === "touch") return; const c = e.target.closest && e.target.closest("#ab [data-card]"); if (c === hov) return; hov = c; hidePrev(); if (!c || dragging || down) return;
  pt = setTimeout(() => { if (c.isConnected) showPrev(c); }, A && A.stack.length && c.dataset.zone !== "hand" ? 550 : 280);
});
function showPrev(c){
  const card = findCard(c.dataset.card), p = $("#ab-prev"); if (!card) return;
  const busy = A.stack.length && c.dataset.zone !== "hand"; p.innerHTML = (busy || typeof buildCardPreviewHtml !== "function" ? buildCardFrameHtml : buildCardPreviewHtml)(card);
  p.style.setProperty("--pz", 1); p.style.display = "block"; p.style.left = p.style.top = 0;
  const z = Math.min(busy ? .85 : 1.06, innerHeight / (p.offsetHeight + 26)); p.style.setProperty("--pz", z);
  const r = c.getBoundingClientRect(), w = p.offsetWidth * z, h = p.offsetHeight * z; let x = r.right + 18; if (x + w > innerWidth - 8) x = r.left - w - 18;
  const y = Math.max(14, Math.min(innerHeight - h - 10, r.top + r.height / 2 - h / 2)); p.style.left = Math.max(10, x) / z + "px"; p.style.top = y / z + "px";
}
function hidePrev(){ clearTimeout(pt); touchPrev = false; $("#ab-prev").style.display = "none"; }

/* ---------- kleine vensters ---------- */
function closePop(){ $$(".pop").forEach(p => p.remove()); }
function menu(at, title, items){
  closePop(); hidePrev(); const p = document.createElement("div"); p.className = "pop"; p.innerHTML = `<h4>${esc(title)}</h4>`;
  items.forEach(([t, f]) => { const b = document.createElement("button"); b.type = "button"; b.textContent = t; b.onclick = ev => { ev.stopPropagation(); closePop(); f(); }; p.append(b); });
  const r = at.getBoundingClientRect(); root.append(p); p.style.left = Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, r.left + r.width / 2 - p.offsetWidth / 2)) + "px"; p.style.top = Math.max(8, r.top - p.offsetHeight - 10) + "px"; $("button", p).focus({ preventScroll: true });
}
let tt = 0;
function toast(m, ms){ if (!m) return; const t = $("#ab-toast"); t.textContent = m; t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), ms || 2800); }
function showPile(i, z){ const l = P(i)[z]; if (!l.length) return; $("#ab-plist .in").innerHTML = l.slice().reverse().map(ci => handCard(ci)).join(""); $("#ab-plist").classList.add("on"); }
function fillLog(){
  const time = e => `<time>${esc(env.timeStr(e.time))}</time>`, chat = $("#ab-chat"), n = chat.childElementCount;
  $("#ab-log ol").innerHTML = A.log.slice().reverse().map(l => `<li>${time(l)}${esc(l.text)}</li>`).join("") || "<li>Nog geen acties.</li>";
  chat.innerHTML = (A.chat || []).map(m => `<li>${time(m)}<b>${esc(m.sender || "Speler")}</b> ${esc(m.text)}</li>`).join("") || "<li>Nog geen berichten.</li>"; if (chat.childElementCount !== n) chat.scrollTop = chat.scrollHeight;
}
// Een nieuw chatbericht: lijst bijwerken, of tellen als de lade dicht is.
function chatChanged(){ A = env.getArena(); if (!on || !A) return; if ($("#ab-log").classList.contains("on")) fillLog(); else { unread++; render(); } }
$("#ab-log form").addEventListener("submit", e => { e.preventDefault(); const i = $("#ab-log input"), t = i.value.trim(); if (t){ i.value = ""; env.sendChat(t); } });

const size = () => { root.style.setProperty("--u", Math.min(innerWidth / 1600, innerHeight / 860) + "px"); if (on) render(); };
addEventListener("resize", size); size();
return {
  render, toast, chatChanged, escape, isOn: () => on,
  show(v){ if (on === v) return; on = v; root.classList.toggle("on", v); $$(".drawer, #ab-plist").forEach(d => d.classList.remove("on")); if (v){ before = null; hov = null; size(); } else { closePop(); endDrag(); hidePrev(); } }
};
}

// Tekeningen: kaarsen, schilden, druppels (een, per 5 en per 25), zandloper en wonde.
const AB_SPRITE = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs><linearGradient id="ab-wax" x1="0" x2="1"><stop offset="0" stop-color="#fff7e2"/><stop offset=".6" stop-color="#ead9b0"/><stop offset="1" stop-color="#bfa777"/></linearGradient><linearGradient id="ab-brass" x1="0" x2="1"><stop offset="0" stop-color="#f2d88f"/><stop offset=".55" stop-color="#c9983b"/><stop offset="1" stop-color="#805a1d"/></linearGradient><radialGradient id="ab-fire" cx=".5" cy=".7" r=".7"><stop offset="0" stop-color="#fffbe0"/><stop offset=".45" stop-color="#ffd166"/><stop offset="1" stop-color="#f08a24"/></radialGradient><radialGradient id="ab-glow"><stop offset="0" stop-color="#ffd980" stop-opacity=".75"/><stop offset="1" stop-color="#ffb84d" stop-opacity="0"/></radialGradient><symbol id="ab-candle" viewBox="0 0 17 42"><circle cx="8.5" cy="9" r="11" fill="url(#ab-glow)"/><path class="fl" d="M8.5 1c3.4 4.4 4.2 6.6 4.2 8.6a4.2 4.2 0 0 1-8.4 0C4.300 7.600 5.600 5.700 8.500 1Z" fill="url(#ab-fire)"/><path d="M8.500 12v3" stroke="#3a2519" stroke-width="1.200"/><path d="M4.500 15.500q4-2 8 0V36h-8Z" fill="url(#ab-wax)"/><path d="M5 17q-.4 5 .6 7 1 .8 1.100-1.200l.1-5Z" fill="#fff" opacity=".7"/><path d="M1 36h15l-2 3.500H3Z" fill="url(#ab-brass)"/></symbol><symbol id="ab-snuffed" viewBox="0 0 17 42"><path d="M8.500 22q-3-3 0-6t0-6" fill="none" stroke="#cfc5aa" stroke-width="1" opacity=".5"/><path d="M8.500 23v3" stroke="#17100b" stroke-width="1.400"/><path d="M4.500 27q4-2 8 0v9h-8Z" fill="#9f9172"/><path d="M1 36h15l-2 3.500H3Z" fill="#7d6230"/></symbol><symbol id="ab-candle5" viewBox="0 0 50 48"><ellipse cx="25" cy="14" rx="28" ry="18" fill="url(#ab-glow)"/><path d="M2.4 31q3.600-1.800 7.200 0V42h-7.200Z" fill="url(#ab-wax)"/><path d="M6 27.5v3" stroke="#3a2519" stroke-width="1"/><path class="fl" d="M6 18c2.700 3.600 3.300 5.300 3.300 6.900a3.300 3.300 0 0 1-6.600 0C2.7 23.3 3.6 21.8 6 18Z" fill="url(#ab-fire)"/><path d="M11.4 23q3.600-1.800 7.200 0V42h-7.200Z" fill="url(#ab-wax)"/><path d="M15 19.5v3" stroke="#3a2519" stroke-width="1"/><path class="fl" d="M15 10c2.700 3.600 3.300 5.300 3.300 6.900a3.300 3.300 0 0 1-6.600 0C11.7 15.3 12.6 13.8 15 10Z" fill="url(#ab-fire)"/><path d="M21.4 16q3.600-1.800 7.200 0V42h-7.200Z" fill="url(#ab-wax)"/><path d="M25 12.5v3" stroke="#3a2519" stroke-width="1"/><path class="fl" d="M25 3c2.700 3.600 3.300 5.300 3.300 6.900a3.300 3.300 0 0 1-6.600 0C21.7 8.3 22.6 6.8 25 3Z" fill="url(#ab-fire)"/><path d="M31.4 24q3.600-1.800 7.200 0V42h-7.200Z" fill="url(#ab-wax)"/><path d="M35 20.5v3" stroke="#3a2519" stroke-width="1"/><path class="fl" d="M35 11c2.700 3.600 3.300 5.300 3.300 6.900a3.300 3.300 0 0 1-6.600 0C31.7 16.3 32.6 14.8 35 11Z" fill="url(#ab-fire)"/><path d="M40.4 32q3.600-1.800 7.200 0V42h-7.200Z" fill="url(#ab-wax)"/><path d="M44 28.5v3" stroke="#3a2519" stroke-width="1"/><path class="fl" d="M44 19c2.700 3.600 3.300 5.300 3.300 6.900a3.300 3.300 0 0 1-6.600 0C40.7 24.3 41.6 22.8 44 19Z" fill="url(#ab-fire)"/><path d="M0 41h50q-3 6-11 6H11Q3 47 0 41Z" fill="url(#ab-brass)"/></symbol><symbol id="ab-candle25" viewBox="0 0 62 52"><ellipse cx="31" cy="18" rx="34" ry="19" fill="url(#ab-glow)"/><path d="M31 0v14" stroke="url(#ab-brass)" stroke-width="2.400"/><g fill="none" stroke="url(#ab-brass)" stroke-width="3"><ellipse cx="31" cy="34" rx="27" ry="8"/><path d="M6 32 31 13l25 19"/></g><circle cx="31" cy="38" r="11" fill="#2a1a12" stroke="url(#ab-brass)" stroke-width="2"/><text x="31" y="42" text-anchor="middle" font-family="IM Fell DW Pica,Georgia,serif" font-size="11.500" fill="#f5dc9b">XXV</text><g fill="url(#ab-fire)"><circle class="fl" cx="5" cy="25" r="3"/><circle class="fl" cx="14" cy="22" r="3"/><circle class="fl" cx="23" cy="20.500" r="3"/><circle class="fl" cx="39" cy="20.500" r="3"/><circle class="fl" cx="48" cy="22" r="3"/><circle class="fl" cx="57" cy="25" r="3"/></g></symbol><symbol id="ab-shield" viewBox="0 0 22 27"><path d="M1 2.500Q11-1 21 2.500V13q0 9-10 13.500Q1 22 1 13Z" fill="currentColor" stroke="#efe6d1" stroke-width="1.600"/><path d="M3 4q8-2.700 8-2.700V24Q3 20 3 12.500Z" fill="#fff" opacity=".2"/></symbol><symbol id="ab-shield5" viewBox="0 0 29 34"><path d="M5 5 3 0l6 3 5.500-3L20 3l6-3-2 5Z" fill="url(#ab-brass)"/><path d="M1.500 6q13-4 26 0v11q0 11-13 16.500Q1.500 28 1.500 17Z" fill="currentColor" stroke="url(#ab-brass)" stroke-width="2.400"/><path d="M4 7.500q10.500-3 10.500-3V30Q4 25 4 16.500Z" fill="#fff" opacity=".18"/><text x="14.500" y="23" text-anchor="middle" font-family="IM Fell DW Pica,Georgia,serif" font-size="16" fill="#fff">V</text></symbol><symbol id="ab-shield25" viewBox="0 0 38 38"><path d="M10 8Q0 4 0 14q0 9 9 13M28 8q10-4 10 6 0 9-9 13" fill="url(#ab-brass)"/><path d="M11 6 9 0l6 3.500L19 0l4 3.500L29 0l-2 6Z" fill="url(#ab-brass)"/><path d="M6 7q13-4 26 0v11q0 12-13 18Q6 30 6 18Z" fill="currentColor" stroke="url(#ab-brass)" stroke-width="2.600"/><text x="19" y="23.500" text-anchor="middle" font-family="IM Fell DW Pica,Georgia,serif" font-size="12.500" fill="#fff">XXV</text></symbol><symbol id="ab-broken" viewBox="0 0 22 27"><path d="M1 2.500Q6 .7 10 .9L7 9l5 5-4 11Q1 20 1 13Z" fill="currentColor"/><path d="M13 1q4 .3 8 1.500V13q0 8-9 12.800L15 14l-5-5Z" fill="currentColor" transform="rotate(7 16 13) translate(1.500 0)"/></symbol><symbol id="ab-drop" viewBox="0 0 17 23"><path d="M8.500 1C14 9 16 12 16 15.500a7.500 7 0 0 1-15 0C1 12 3 9 8.500 1Z" fill="currentColor" stroke="#1c2608" stroke-width="1"/><path d="M5 12q-2 4 .5 6.500" fill="none" stroke="#fff" stroke-width="1.600" opacity=".65" stroke-linecap="round"/></symbol><symbol id="ab-drop5" viewBox="0 0 24 34"><path d="M9 2h6v9q7 4 7 12a10 10 0 0 1-20 0q0-8 7-12Z" fill="#dfe9d8" fill-opacity=".3" stroke="#e9efdf" stroke-width="1.500"/><path d="M3.500 21q8.500-4 17 0v2a8.500 8.500 0 0 1-17 0Z" fill="currentColor"/><path d="M8 0h8v4H8Z" fill="#8a5a2c"/><text x="12" y="28.500" text-anchor="middle" font-family="IM Fell DW Pica,Georgia,serif" font-size="11" fill="#17210a">V</text></symbol><symbol id="ab-drop25" viewBox="0 0 38 38"><ellipse cx="19" cy="11" rx="16" ry="5" fill="currentColor"/><circle cx="12" cy="6" r="3" fill="currentColor"/><circle cx="23" cy="4" r="2.200" fill="currentColor"/><path d="M2 11q-1 24 17 24T36 11q-4 6-17 6T2 11Z" fill="#2c2b30" stroke="#8d8a93" stroke-width="1.300"/><path d="M8 33l-3 5M30 33l3 5" stroke="#2c2b30" stroke-width="3"/><text x="19" y="30" text-anchor="middle" font-family="IM Fell DW Pica,Georgia,serif" font-size="11.500" fill="currentColor">XXV</text></symbol><symbol id="ab-hour" viewBox="0 0 10 14"><path d="M1 1h8M1 13h8M2 1q0 4 3 6-3 2-3 6M8 1q0 4-3 6 3 2 3 6" fill="none" stroke="currentColor" stroke-width="1.400" stroke-linecap="round"/><path d="M3 12.500q2-3.500 4 0Z" fill="currentColor"/></symbol><symbol id="ab-wound" viewBox="0 0 10 14"><path d="M5 .5C8.500 6 9.500 7.500 9.500 9.500a4.500 4 0 0 1-9 0C.5 7.500 1.500 6 5 .5Z" fill="currentColor"/></symbol></defs></svg>`;
