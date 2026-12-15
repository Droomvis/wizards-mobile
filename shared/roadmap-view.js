/* =========================================================================
   roadmap-view.js — de roadmap als kaart (ROADMAP 3.9, 2026-12-10).
   Gebruikt door roadmap.html (los) en council.html (bibliotheek → Roadmap).

   Gegevens: window.ROADMAP uit shared/roadmap-data.js (gemaakt uit roadmap.json door
   tools/scripts/roadmap-naar-app.js). Notities: de threads van de council (wizards-council.json via het
   Apps Script, actie councilGet), soort "roadmap", gekoppeld op stap-id ("roadmap:<id>"). Threads van vóór 3.9
   hingen aan de titel (slug); die worden ook gevonden.

   RoadmapView.mount(element, opties) → { setThreads(threads, status), refresh(), openStep(id) }
     opties.data        de roadmap (standaard window.ROADMAP)
     opties.actions     function(stap) → [{ label, title?, run() }]  knoppen onder een opengeklapte stap
     opties.fullLink    url voor "volledig scherm" (leeg = geen link)
     opties.onSummary   function(tekst) (optioneel)
   Hulpfuncties (ook voor de tests, zonder DOM): slug, md, notesFor, phaseStats, currentPhase.
   ========================================================================= */
(function(global){
  "use strict";
  const STATUS = {
    gepland: { label: "Gepland", color: "#bdb192" },
    volgende: { label: "Volgende", color: "#8db4ec" },
    bezig: { label: "Bezig", color: "#f0a65a" },
    klaar: { label: "Klaar", color: "#7cc48a" },
    geparkeerd: { label: "Geparkeerd", color: "#857c6e" }
  };
  const esc = s => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  // Zelfde slug als council.html (oude roadmap-threads hingen aan slug(titel)).
  const slug = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "x";
  const numCmp = (a, b) => String(a).localeCompare(String(b), "nl", { numeric: true });

  function inline(s){
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
      .replace(/(https:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  // Kleine markdown: alinea's, lijstjes ("- " of "1. "), vet, code. Regels die met spaties beginnen horen bij het vorige punt.
  function md(text){
    const out = []; let para = [], list = null;
    const flushP = () => { if (para.length){ out.push("<p>" + inline(para.join(" ")) + "</p>"); para = []; } };
    const flushL = () => { if (list){ out.push(`<${list.tag}>` + list.items.map(i => "<li>" + inline(i) + "</li>").join("") + `</${list.tag}>`); list = null; } };
    String(text || "").split(/\r?\n/).forEach(l => {
      const ul = l.match(/^\s*[-•]\s+(.*)$/), ol = l.match(/^\s*\d+\.\s+(.*)$/);
      if (ul || ol){ flushP(); const tag = ul ? "ul" : "ol"; if (!list || list.tag !== tag){ flushL(); list = { tag, items: [] }; } list.items.push((ul || ol)[1]); return; }
      if (!l.trim()){ flushP(); flushL(); return; }
      if (list && /^\s+/.test(l)){ list.items[list.items.length - 1] += " " + l.trim(); return; }
      flushL(); para.push(l.trim());
    });
    flushP(); flushL();
    return out.join("");
  }

  function notesFor(step, threads){
    if (!step || !threads) return [];
    const keys = ["roadmap:" + step.id];
    const old = "roadmap:" + slug(step.title);
    if (keys.indexOf(old) < 0) keys.push(old);
    const notes = [];
    keys.forEach(k => { const th = threads[k]; if (th && Array.isArray(th.notes)) th.notes.forEach(n => notes.push(n)); });
    return notes.sort((a, b) => (a.at || 0) - (b.at || 0));
  }
  const stepsOf = (r, ph) => (r.steps || []).filter(s => s.phase === ph).sort((a, b) => numCmp(a.num, b.num));
  function phaseStats(r, ph){
    const live = stepsOf(r, ph).filter(s => s.status !== "geparkeerd");
    const done = live.filter(s => s.status === "klaar").length, parked = stepsOf(r, ph).length - live.length;
    // "vol" (gouden zegel) enkel als alles klaar is en er niets geparkeerd ligt: fase 4 (Later) is niet "af".
    return { done, total: live.length, parked, frac: live.length ? done / live.length : 0, full: !!live.length && done === live.length && !parked };
  }
  function currentPhase(r){
    return (r.phases || []).find(p => { const st = phaseStats(r, p.id); return st.total && st.done < st.total; }) || null;
  }
  function fmtDay(ymd){
    if (!ymd) return "";
    const m = String(ymd).match(/^(\d{4})-(\d{2})-(\d{2})/); if (!m) return String(ymd);
    return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString("nl-BE", { day: "numeric", month: "short", year: "numeric" });
  }
  function fmtWhen(ts){ const d = new Date(ts); return isNaN(d) ? "" : d.toLocaleString("nl-BE", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); }

  const STYLE = `
.rv{ --rv-gold:var(--gold,#c9a24b); --rv-gold2:var(--gold-soft,#f0d591); --rv-ink:var(--ink-light,#ebe1cb); --rv-dim:var(--ink-muted,#bdb192);
  --rv-panel:var(--panel,#21170f); --rv-panel2:var(--panel-2,#2e2016); --rv-line:var(--border,#4f3a25); --rv-road:#4a3522;
  color:var(--rv-ink); font-family:var(--font-ui,system-ui,sans-serif); font-size:14px; line-height:1.5; }
.rv *{ box-sizing:border-box; }
.rv h2,.rv h3,.rv .rv-serif{ font-family:var(--font-display,Georgia,serif); font-weight:700; margin:0; letter-spacing:-.01em; }
.rv a{ color:var(--rv-gold2); }
.rv code{ font-family:var(--font-mono,monospace); font-size:.9em; background:rgba(255, 255, 255,.06); padding:1px 4px; border-radius:3px; }
.rv-sum{ color:var(--rv-dim); font-size:13.5px; display:flex; flex-wrap:wrap; gap:4px 14px; align-items:baseline; }
.rv-sum b{ color:var(--rv-ink); }
.rv-sum .rv-full{ margin-left:auto; }
.rv-road{ position:relative; height:200px; margin:4px 0 2px; }
.rv-road svg{ position:absolute; inset:0; width:100%; height:100%; overflow:visible; }
.rv-road text{ font-family:var(--font-display,Georgia,serif); pointer-events:none; }
.rv-road g[data-ph]{ cursor:pointer; outline:none; }
.rv-road g[data-ph]:hover .face,.rv-road g[data-ph]:focus-visible .face{ stroke:var(--rv-gold2); stroke-width:3; }
.rv-bar{ display:flex; flex-wrap:wrap; gap:6px; align-items:center; padding:8px 0; border-bottom:1px solid var(--rv-line); margin-bottom:4px; }
.rv-chip{ border:1px solid var(--rv-line); background:var(--rv-panel2); color:var(--rv-ink); border-radius:16px; padding:5px 12px; cursor:pointer; font:inherit; font-size:12.5px; }
.rv-chip[aria-pressed=true]{ background:var(--rv-gold); border-color:var(--rv-gold); color:#1b140b; font-weight:600; }
.rv-chip:focus-visible,.rv-q:focus-visible,.rv-step>.rv-row:focus-visible,.rv-act:focus-visible{ outline:2px solid var(--rv-gold2); outline-offset:2px; }
.rv-q{ flex:1 1 160px; min-width:140px; border:1px solid var(--rv-line); background:var(--rv-panel); color:var(--rv-ink); border-radius:16px; padding:5px 12px; font:inherit; font-size:13px; }
.rv-phase{ margin:18px 0 22px; scroll-margin-top:12px; }
.rv-ph-head{ display:grid; grid-template-columns:auto minmax(0,1fr) auto; gap:3px 12px; align-items:center; margin-bottom:8px; }
.rv-seal{ width:38px; height:38px; border-radius:50%; display:grid; place-items:center; font-family:var(--font-display,Georgia,serif); font-weight:700; font-size:18px; background:var(--rv-panel2); border:2px solid var(--rv-line); }
.rv-phase.cur .rv-seal{ border-color:var(--rv-gold); box-shadow:0 0 0 4px rgba(201, 162, 75,.22); }
.rv-phase.full .rv-seal{ background:var(--rv-gold); border-color:var(--rv-gold); color:#1b140b; }
.rv-ph-head h3{ font-size:19px; color:var(--rv-gold2); }
.rv-count{ color:var(--rv-dim); font-size:12.5px; white-space:nowrap; }
.rv-goal{ grid-column:2/4; color:var(--rv-dim); font-size:13px; }
.rv-meter{ grid-column:2/4; height:5px; border-radius:3px; background:var(--rv-panel2); overflow:hidden; }
.rv-meter i{ display:block; height:100%; background:#7cc48a; }
.rv-steps{ display:flex; flex-direction:column; gap:5px; }
.rv-step{ background:var(--rv-panel); border:1px solid var(--rv-line); border-radius:9px; }
.rv-step.open{ border-color:var(--rv-gold); }
.rv-row{ display:grid; grid-template-columns:10px 2.4em minmax(0,1fr) auto; gap:10px; align-items:center; padding:8px 12px; cursor:pointer; border-radius:9px; }
.rv-row:hover{ background:var(--rv-panel2); }
.rv-dot{ width:10px; height:10px; border-radius:50%; }
.rv-dot.geparkeerd{ background:transparent!important; border:2px solid #857c6e; }
.rv-num{ font-family:var(--font-display,Georgia,serif); color:var(--rv-gold2); font-weight:700; }
.rv-title{ min-width:0; }
.rv-step.klaar .rv-title{ color:var(--rv-dim); }
.rv-meta{ display:flex; gap:6px; align-items:center; white-space:nowrap; color:var(--rv-dim); font-size:12px; }
.rv-who{ border:1px solid var(--rv-line); border-radius:10px; padding:0 7px; }
.rv-st{ font-size:11.5px; border-radius:10px; padding:0 7px; color:#1b140b; font-weight:600; }
.rv-pin{ font-size:13px; }
.rv-notes-n{ color:var(--rv-gold2); }
.rv-more{ padding:2px 14px 14px 46px; border-top:1px solid var(--rv-line); }
.rv-more p{ margin:8px 0; }
.rv-more ul,.rv-more ol{ margin:6px 0; padding-left:20px; }
.rv-lbl{ display:block; margin-top:12px; font-size:11px; text-transform:uppercase; letter-spacing:.08em; color:var(--rv-dim); }
.rv-out{ border-left:3px solid var(--rv-gold); padding:4px 10px; margin:8px 0; color:var(--rv-ink); background:rgba(201, 162, 75,.06); border-radius:0 6px 6px 0; }
.rv-note{ border:1px solid var(--rv-line); background:var(--rv-panel2); border-radius:8px; padding:7px 10px; margin:6px 0; }
.rv-note .m{ font-size:11.5px; color:var(--rv-dim); }
.rv-note .m b{ color:var(--rv-gold2); }
.rv-note .t{ white-space:pre-wrap; margin-top:2px; }
.rv-note.old{ border-style:dashed; }
.rv-log{ border-left:2px solid var(--rv-line); padding:0 0 0 10px; margin:8px 0; }
.rv-log .d{ font-size:11.5px; color:var(--rv-dim); }
.rv-acts{ display:flex; flex-wrap:wrap; gap:6px; margin-top:12px; }
.rv-act{ font:inherit; font-size:12.5px; background:var(--rv-panel2); color:var(--rv-gold2); border:1px solid var(--rv-gold); border-radius:6px; padding:6px 12px; cursor:pointer; }
.rv-act:hover{ background:#6a4b29; }
.rv-stand{ margin:10px 0 0 50px; }
.rv-stand summary{ cursor:pointer; color:var(--rv-dim); font-size:12.5px; }
.rv-stand summary:hover{ color:var(--rv-gold2); }
.rv-empty{ color:var(--rv-dim); font-size:13px; padding:10px 2px; }
.rv-hint{ color:var(--rv-dim); font-size:12.5px; }
.rv-warn{ color:#e79aaa; font-size:12.5px; }
.rv-intro{ color:var(--rv-dim); font-size:13px; margin:4px 0 0; }
.rv-intro b{ color:var(--rv-ink); }
@media (max-width:560px){ .rv-road{ height:150px; } .rv-more{ padding-left:14px; } .rv-stand{ margin-left:0; } .rv-meta .rv-who{ display:none; } }
@media (prefers-reduced-motion:reduce){ .rv animate{ display:none; } }
`;
  function injectCss(){
    if (typeof document === "undefined" || document.getElementById("rv-style")) return;
    const st = document.createElement("style"); st.id = "rv-style"; st.textContent = STYLE; document.head.appendChild(st);
  }

  function mount(el, opts){
    opts = opts || {};
    injectCss();
    const R = opts.data || global.ROADMAP;
    const ui = { f: "all", q: "", open: new Set(), threads: null, notesStatus: "laden" };
    if (!R || !Array.isArray(R.phases)){ el.innerHTML = `<p class="rv-warn">De roadmap is niet geladen (shared/roadmap-data.js ontbreekt).</p>`; return { setThreads(){}, refresh(){}, openStep(){} }; }
    el.classList.add("rv");
    const phases = R.phases.slice();
    const stepById = id => R.steps.find(s => s.id === id);
    const nNotes = s => ui.threads ? notesFor(s, ui.threads).length : 0;

    function visible(s){
      if (ui.f === "open" && (s.status === "klaar" || s.status === "geparkeerd")) return false;
      if (ui.f === "discuss" && !s.discuss) return false;
      if (ui.f === "notes" && !nNotes(s)) return false;
      if (ui.q){
        const txt = [s.num, s.title, s.detail, s.outcome, s.who].concat((s.log || []).map(l => l.text), (s.remarks || []).map(c => c.text), ui.threads ? notesFor(s, ui.threads).map(n => n.text + " " + n.by) : []).join(" ").toLowerCase();
        if (!txt.includes(ui.q.toLowerCase())) return false;
      }
      return true;
    }

    function summary(){
      const live = R.steps.filter(s => s.status !== "geparkeerd"), done = live.filter(s => s.status === "klaar").length;
      const cur = currentPhase(R), disc = R.steps.filter(s => s.discuss).length;
      const notes = ui.threads ? R.steps.reduce((a, s) => a + notesFor(s, ui.threads).length, 0) : 0;
      const parts = [`<span><b>${done}</b> van ${live.length} stappen klaar</span>`];
      if (cur) parts.push(`<span>nu: fase ${esc(cur.num)}, ${esc(cur.short || cur.name)}</span>`);
      if (disc) parts.push(`<span><b>${disc}</b> 📌 te bespreken</span>`);
      parts.push(ui.notesStatus === "ok" ? `<span><b>${notes}</b> ${notes === 1 ? "notitie" : "notities"} van de tafel</span>`
        : ui.notesStatus === "laden" ? `<span>notities laden…</span>` : `<span class="rv-warn" title="${esc(ui.notesStatus)}">notities niet geladen</span>`);
      parts.push(`<span>bijgewerkt ${esc(fmtDay(R.updated))}</span>`);
      if (opts.fullLink) parts.push(`<a class="rv-full" href="${esc(opts.fullLink)}" target="_blank">Volledig scherm ↗</a>`);
      return parts.join("");
    }

    function drawRoad(){
      const box = el.querySelector(".rv-road"), svg = box && box.querySelector("svg");
      if (!svg) return;
      const W = box.clientWidth, H = box.clientHeight, n = phases.length;
      if (!W || !n){ svg.innerHTML = ""; return; }
      const narrow = W < 560, padX = narrow ? 30 : 56, R0 = narrow ? 20 : 27;
      const pts = phases.map((p, i) => ({ p, x: padX + (n === 1 ? 0 : i * (W - 2 * padX) / (n - 1)), y: H * (i % 2 ? 0.34 : 0.58) }));
      let d = `M -10 ${H * 0.66}`;
      pts.forEach((pt, i) => { const prev = i ? pts[i - 1] : { x: -10, y: H * 0.66 }; const mx = (prev.x + pt.x) / 2; d += ` C ${mx} ${prev.y}, ${mx} ${pt.y}, ${pt.x} ${pt.y}`; });
      d += ` C ${W - 10} ${pts[n - 1].y}, ${W - 10} ${H * 0.5}, ${W + 10} ${H * 0.5}`;
      const cur = currentPhase(R);
      let o = `<defs><radialGradient id="rv-sh" cx="35%" cy="30%"><stop offset="0" stop-color="#fff" stop-opacity=".35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>`;
      o += `<path d="${d}" fill="none" stroke="#4a3522" stroke-width="${narrow ? 12 : 18}" stroke-linecap="round"/>`;
      o += `<path d="${d}" fill="none" stroke="#14201b" stroke-width="2" stroke-dasharray="2 12" stroke-linecap="round"/>`;
      pts.forEach(({ p, x, y }) => {
        const st = phaseStats(R, p.id), full = st.full, isCur = cur && cur.id === p.id;
        const C = 2 * Math.PI * (R0 + 6), dash = (st.frac * C).toFixed(1);
        o += `<g data-ph="${esc(p.id)}" role="button" tabindex="0" aria-label="Fase ${esc(p.num)}: ${esc(p.name)}, ${st.done} van ${st.total} klaar. Ga naar de fase.">`;
        o += `<title>Fase ${esc(p.num)} — ${esc(p.name)} (${st.done}/${st.total})</title>`;
        o += `<circle cx="${x}" cy="${y}" r="${R0 + 20}" fill="transparent"/>`;
        if (isCur) o += `<circle cx="${x}" cy="${y}" r="${R0 + 13}" fill="#c9a24b" opacity=".18"><animate attributeName="r" values="${R0 + 9};${R0 + 15};${R0 + 9}" dur="3s" repeatCount="indefinite"/></circle>`;
        o += `<ellipse cx="${x}" cy="${y + R0 + 4}" rx="${R0 * 0.9}" ry="5" fill="#000" opacity=".25"/>`;
        o += `<circle cx="${x}" cy="${y}" r="${R0 + 6}" fill="none" stroke="#4f3a25" stroke-width="4"/>`;
        o += `<circle cx="${x}" cy="${y}" r="${R0 + 6}" fill="none" stroke="#7cc48a" stroke-width="4" stroke-dasharray="${dash} ${C}" transform="rotate(-90 ${x} ${y})" stroke-linecap="round"/>`;
        o += `<circle class="face" cx="${x}" cy="${y}" r="${R0}" fill="${full ? "#c9a24b" : isCur ? "#4a3522" : "#2e2016"}" stroke="${isCur ? "#f0d591" : "#4f3a25"}" stroke-width="${isCur ? 3 : 2}"/>`;
        o += `<circle cx="${x}" cy="${y}" r="${R0}" fill="url(#rv-sh)" pointer-events="none"/>`;
        o += `<text x="${x}" y="${y + (narrow ? 7 : 8)}" text-anchor="middle" font-size="${narrow ? 18 : 23}" font-weight="700" fill="${full ? "#1b140b" : isCur ? "#f0d591" : "#ebe1cb"}">${esc(p.num)}</text>`;
        const below = y > H * 0.5, ty = below ? y + R0 + 24 : y - R0 - 14;
        if (!narrow) o += `<text x="${x}" y="${ty}" text-anchor="middle" font-size="14" fill="#f0d591">${esc(p.short || p.name)}</text>`;
        o += `<text x="${x}" y="${narrow ? (below ? y + R0 + 20 : y - R0 - 10) : ty + (below ? 16 : -16)}" text-anchor="middle" font-size="12" fill="#bdb192" font-family="system-ui,sans-serif">${st.total ? st.done + "/" + st.total : "—"}${st.parked ? " · " + st.parked + " 💤" : ""}</text>`;
        o += `</g>`;
      });
      svg.innerHTML = o;
    }

    function noteHtml(n){
      const meta = [`<b>${esc(n.by)}</b>`, esc(fmtWhen(n.at)), n.meeting ? `vergadering van ${esc(fmtDay(n.meeting))}` : "", n.num ? `toen ${esc(n.num)}` : ""].filter(Boolean).join(" · ")
        + (n.editedAt ? ` · bewerkt door ${esc(n.editedBy || "?")}` : "");
      return `<div class="rv-note"><div class="m">${meta}</div><div class="t">${esc(n.text)}</div></div>`;
    }
    function stepHtml(s){
      const open = ui.open.has(s.id), st = STATUS[s.status] || STATUS.gepland, n = nNotes(s);
      let h = `<div class="rv-step ${esc(s.status)}${open ? " open" : ""}" data-step="${esc(s.id)}" id="rv-step-${esc(s.id)}">
        <div class="rv-row" role="button" tabindex="0" aria-expanded="${open}" data-toggle="${esc(s.id)}">
          <span class="rv-dot ${esc(s.status)}" style="background:${st.color}" title="${esc(st.label)}"></span>
          <span class="rv-num">${esc(s.num)}</span>
          <span class="rv-title">${esc(s.title)}</span>
          <span class="rv-meta">${s.discuss ? `<span class="rv-pin" title="Te bespreken">📌</span>` : ""}${n ? `<span class="rv-notes-n" title="${n} ${n === 1 ? "notitie" : "notities"} van de tafel">💬 ${n}</span>` : ""}${s.who ? `<span class="rv-who">${esc(s.who)}</span>` : ""}<span class="rv-st" style="background:${st.color}">${esc(st.label)}</span></span>
        </div>`;
      if (open){
        const ph = phases.find(p => p.id === s.phase) || {};
        h += `<div class="rv-more">${md(s.detail)}`;
        if (s.outcome) h += `<div class="rv-out"><span class="rv-lbl" style="margin-top:0">${esc(ph.outcomeLabel || "Klaar wanneer")}</span>${inline(s.outcome)}</div>`;
        if (s.log && s.log.length) h += `<span class="rv-lbl">Stand</span>` + s.log.map(l => `<div class="rv-log"><div class="d">${esc(fmtDay(l.date))}${l.label ? " · " + esc(l.label) : ""}</div>${md(l.text)}</div>`).join("");
        const notes = ui.threads ? notesFor(s, ui.threads) : [];
        h += `<span class="rv-lbl">Notities van de tafel</span>`;
        if (ui.notesStatus === "laden") h += `<p class="rv-hint">Laden…</p>`;
        else if (ui.notesStatus !== "ok") h += `<p class="rv-warn">${esc(ui.notesStatus)}</p>`;
        else h += notes.length ? notes.map(noteHtml).join("") : `<p class="rv-hint">Nog geen notities. Leg deze stap op de vergadertafel om erover te schrijven.</p>`;
        if (s.remarks && s.remarks.length) h += `<span class="rv-lbl">Uit de vroegere roadmap op claude.ai</span>` + s.remarks.map(c => `<div class="rv-note old"><div class="m"><b>${esc(c.by)}</b> · ${esc(fmtDay(String(c.at).slice(0, 10)))}</div><div class="t">${esc(c.text)}</div></div>`).join("");
        const acts = typeof opts.actions === "function" ? (opts.actions(s) || []) : [];
        if (acts.length) h += `<div class="rv-acts">${acts.map((a, i) => `<button type="button" class="rv-act" data-act="${i}" data-for="${esc(s.id)}"${a.title ? ` title="${esc(a.title)}"` : ""}>${esc(a.label)}</button>`).join("")}</div>`;
        h += `</div>`;
      }
      return h + `</div>`;
    }

    function renderList(){
      const cur = currentPhase(R), filtering = ui.f !== "all" || !!ui.q;
      const html = phases.map(p => {
        const st = phaseStats(R, p.id), all = stepsOf(R, p.id), vis = all.filter(visible);
        if (filtering && !vis.length) return "";
        const log = p.log || [];
        return `<section class="rv-phase${cur && cur.id === p.id ? " cur" : ""}${st.full ? " full" : ""}" id="rv-fase-${esc(p.id)}">
          <div class="rv-ph-head"><div class="rv-seal">${esc(p.num)}</div><h3>${esc(p.name)}</h3><span class="rv-count">${st.done}/${st.total} klaar${st.parked ? ` · ${st.parked} geparkeerd` : ""}</span>
            ${p.goal ? `<div class="rv-goal">${inline(p.goal)}</div>` : ""}<div class="rv-meter"><i style="width:${(st.frac * 100).toFixed(0)}%"></i></div></div>
          <div class="rv-steps">${vis.map(stepHtml).join("") || `<div class="rv-empty">Nog geen stappen in deze fase.</div>`}</div>
          ${log.length && !filtering ? `<details class="rv-stand"><summary>Stand van zaken (${log.length})</summary>${log.map(l => `<div class="rv-log"><div class="d">${esc(fmtDay(l.date))}${l.label ? " · " + esc(l.label) : ""}</div>${md(l.text)}</div>`).join("")}</details>` : ""}
        </section>`;
      }).join("");
      el.querySelector(".rv-list").innerHTML = html || `<div class="rv-empty">Geen stappen voor deze filter.</div>`;
      el.querySelector(".rv-sum").innerHTML = summary();
      if (typeof opts.onSummary === "function") opts.onSummary(el.querySelector(".rv-sum").textContent);
    }

    function render(){
      el.innerHTML = `<div class="rv-sum"></div>
        ${R.goal ? `<p class="rv-intro"><b>Doel:</b> ${inline(R.goal)}</p>` : ""}
        <div class="rv-road" aria-label="Het pad van fase ${esc(phases[0].num)} tot fase ${esc(phases[phases.length - 1].num)}; klik op een zegel om naar die fase te gaan"><svg></svg></div>
        <div class="rv-bar" role="toolbar" aria-label="Filters">
          ${[["all", "Alles"], ["open", "Nog te doen"], ["discuss", "📌 Te bespreken"], ["notes", "💬 Met notities"]].map(([k, l]) => `<button type="button" class="rv-chip" data-f="${k}" aria-pressed="${ui.f === k}">${l}</button>`).join("")}
          <input class="rv-q" type="search" placeholder="Zoek in stappen en notities" aria-label="Zoeken in de roadmap" value="${esc(ui.q)}">
        </div>
        <div class="rv-list"></div>`;
      drawRoad(); renderList();
    }

    function goPhase(id){ const sec = el.querySelector("#rv-fase-" + CSS.escape(id)); if (sec) sec.scrollIntoView({ behavior: "smooth", block: "start" }); }
    function openStep(id){
      const s = stepById(id); if (!s) return;
      if (ui.f !== "all" || ui.q){ ui.f = "all"; ui.q = ""; render(); }
      ui.open.add(id); renderList();
      const row = el.querySelector("#rv-step-" + CSS.escape(id)); if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });
    }

    el.addEventListener("click", e => {
      const chip = e.target.closest(".rv-chip");
      if (chip){ ui.f = chip.dataset.f; el.querySelectorAll(".rv-chip").forEach(c => c.setAttribute("aria-pressed", String(c === chip))); renderList(); return; }
      const act = e.target.closest(".rv-act");
      if (act){ const s = stepById(act.dataset.for), list = s && typeof opts.actions === "function" ? opts.actions(s) : []; const a = list[Number(act.dataset.act)]; if (a && a.run) a.run(); return; }
      const tg = e.target.closest("[data-toggle]");
      if (tg){ const id = tg.dataset.toggle; if (ui.open.has(id)) ui.open.delete(id); else ui.open.add(id); renderList(); const r = el.querySelector(`[data-toggle="${CSS.escape(id)}"]`); if (r) r.focus({ preventScroll: true }); return; }
      const seal = e.target.closest("g[data-ph]");
      if (seal) goPhase(seal.dataset.ph);
    });
    el.addEventListener("keydown", e => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const t = e.target.closest("[data-toggle], g[data-ph]");
      if (!t) return;
      e.preventDefault(); t.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    el.addEventListener("input", e => {
      if (!e.target.classList.contains("rv-q")) return;
      ui.q = e.target.value; renderList();
    });
    if (typeof ResizeObserver === "function"){ let w = 0; new ResizeObserver(() => { const nw = el.clientWidth; if (nw !== w){ w = nw; drawRoad(); } }).observe(el); }

    render();
    return {
      setThreads(threads, status){ ui.threads = threads || null; ui.notesStatus = status || (threads ? "ok" : "laden"); renderList(); },
      refresh(){ render(); },
      openStep
    };
  }

  global.RoadmapView = { mount, slug, md, notesFor, phaseStats, currentPhase, STATUS };
})(typeof window !== "undefined" ? window : this);
