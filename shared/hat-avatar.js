/* =========================================================================
   hat-avatar.js — de hoed van elke speler: config, opslag, medaillon en editor. De hoed zelf tekent hat-model.js (3D, three.js).

   - Een config per gebruiker: Drive (hats in wizards-council.json) -> lokale draft -> afgeleid uit de naam.
   - Het medaillon met de naam eronder (drive-bar), en renderCircle voor elk ander canvas (arena, council).
   - De editor (openCustomizer): sleep om te draaien, toverwoord, voorbeelden, kleuren en schuivers.

   Gebruik:
     <script src="shared/three.min.js"></script><script src="shared/hat-model.js"></script><script src="shared/hat-avatar.js"></script>
     HatAvatar.setHats(data.hats);                     // na een fetch/sync
     HatAvatar.renderBubble(el, username, {password});
     HatAvatar.openCustomizer({ username, password, onSave });

   Config (versie 2, 2026-12-15): { v: 2, seed, primary, band, accent, en de 13 maten uit RANGES }.
   Opslag: het Apps Script (hatSave) bewaart per hoed zeven gehele getallen (seed, hue, hatHeight, brimWidth, bend, folds, raggedness). packConfig
   legt een v2-config daarin vast, unpack haalt ze terug; zo hoeft het script niet opnieuw uitgerold te worden. Een oude hoed (versie 1, dezelfde
   zeven velden met hun echte betekenis) wordt bij het lezen vertaald (fromLegacy). clampConfig neemt elk van de drie vormen aan.
   ========================================================================= */

const HatAvatar = (function () {
  "use strict";

  const LOCAL_DRAFT_PREFIX = "wizards_hat_draft_v1_";
  const HATS_CACHE_KEY = "wizards_hats_cache_v1"; // fallback cache, beste-poging tussen modules/tabs

  // [min, max, stap] van elke maat, zoals in de generator.
  const RANGES = {
    height: [1.6, 4.8, 0.05], crownRadius: [0.65, 1.35, 0.02], taperCurve: [0.55, 1.65, 0.02], tipBend: [0, 2.35, 0.02], tipTwist: [-3.5, 3.5, 0.05], crumple: [0, 1, 0.02],
    brimWidth: [0.35, 2.1, 0.02], brimWave: [0, 0.55, 0.01], brimTilt: [-0.35, 0.45, 0.01], bandHeight: [0.06, 0.42, 0.01],
    patternDensity: [0, 1, 0.02], fabricSheen: [0.15, 0.98, 0.02], sparkles: [0, 120, 1]
  };
  const NUM_KEYS = Object.keys(RANGES), COLOR_KEYS = ["primary", "band", "accent"];
  const DEFAULT_CONFIG = { v: 2, seed: 0, primary: "#241744", band: "#581c87", accent: "#fbbf24", height: 3.15, crownRadius: 0.96, taperCurve: 0.92, tipBend: 0.85, tipTwist: 0.95,
    crumple: 0.36, brimWidth: 1.18, brimWave: 0.16, brimTilt: 0.06, bandHeight: 0.18, patternDensity: 0.65, fabricSheen: 0.68, sparkles: 55 };

  // ---------- Config ----------

  const unit = (k) => k === "sparkles" ? 1 : 0.01; // zo fijn wordt een maat bewaard
  const isLegacy = (c) => !!c && c.v !== 2 && ("hue" in c || "hatHeight" in c || "bend" in c);

  function clampConfig(cfg) {
    let c = cfg || {};
    if (isLegacy(c)) c = Number(c.hue) >= PACK_MARK ? unpackConfig(c) : fromLegacy(c);
    const out = { v: 2, seed: Number.isFinite(Number(c.seed)) ? Number(c.seed) >>> 0 : 0 };
    COLOR_KEYS.forEach((k) => { out[k] = /^#[0-9a-f]{6}$/i.test(c[k]) ? c[k].toLowerCase() : DEFAULT_CONFIG[k]; });
    NUM_KEYS.forEach((k) => {
      const [min, max] = RANGES[k], v = c[k] === undefined || c[k] === null ? NaN : Number(c[k]);
      out[k] = +(Math.round(Math.min(max, Math.max(min, isFinite(v) ? v : DEFAULT_CONFIG[k])) / unit(k)) * unit(k)).toFixed(2);
    });
    return out;
  }

  // Zeven gehele getallen, elk onder 2^53: hue = merkteken + stof + band, hatHeight = accent + fonkels, de rest telkens vier maten van 10 bits.
  const PACK_MARK = Math.pow(2, 49), PACK_FIELDS = ["brimWidth", "bend", "folds"];
  const colorInt = (hex) => parseInt(hex.slice(1), 16), colorHex = (n) => "#" + n.toString(16).padStart(6, "0");
  function packConfig(config) {
    const c = clampConfig(config), q = (k) => Math.round((c[k] - RANGES[k][0]) / unit(k));
    const out = { seed: c.seed, hue: PACK_MARK + colorInt(c.primary) * 16777216 + colorInt(c.band), hatHeight: colorInt(c.accent) * 1024 + q("sparkles"), raggedness: 2 };
    PACK_FIELDS.forEach((f, i) => { out[f] = NUM_KEYS.slice(i * 4, i * 4 + 4).reduce((n, k) => n * 1024 + q(k), 0); });
    return out;
  }
  function unpackConfig(p) {
    const colors = Number(p.hue) - PACK_MARK, rest = Number(p.hatHeight), put = (k, n) => { out[k] = RANGES[k][0] + n * unit(k); };
    const out = { v: 2, seed: Number(p.seed), primary: colorHex(Math.floor(colors / 16777216)), band: colorHex(colors % 16777216), accent: colorHex(Math.floor(rest / 1024)) };
    put("sparkles", rest % 1024);
    PACK_FIELDS.forEach((f, i) => { let n = Number(p[f]); NUM_KEYS.slice(i * 4, i * 4 + 4).reverse().forEach((k) => { put(k, n % 1024); n = Math.floor(n / 1024); }); });
    return out;
  }

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function seededRandom(seed) { // mulberry32
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hslToHex(h, s, l) {
    s /= 100; l /= 100;
    const a = s * Math.min(l, 1 - l), k = (n) => (n + h / 30) % 12;
    const f = (n) => Math.round((l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))) * 255).toString(16).padStart(2, "0");
    return "#" + f(0) + f(8) + f(4);
  }

  // Een volledige hoed uit een getal: dezelfde trekkingen, in dezelfde volgorde, als de generator (applySeededParameters).
  function configFromSeed(seed) {
    const rng = seededRandom(seed), c = { v: 2, seed: seed >>> 0 };
    c.height = 2 + rng() * 2.3; c.crownRadius = 0.82 + rng() * 0.34; c.taperCurve = 0.68 + rng() * 0.72; c.tipBend = 0.25 + rng() * 1.75; c.tipTwist = -2.4 + rng() * 4.8;
    c.crumple = 0.12 + rng() * 0.74; c.brimWidth = 0.72 + rng() * 1.15; c.brimWave = 0.04 + rng() * 0.38; c.brimTilt = -0.18 + rng() * 0.42; c.bandHeight = 0.11 + rng() * 0.22;
    c.patternDensity = rng() > 0.15 ? 0.25 + rng() * 0.75 : 0; c.fabricSheen = 0.32 + rng() * 0.6; c.sparkles = Math.floor(20 + rng() * 90);
    const hue = Math.floor(rng() * 360), sat = 38 + Math.floor(rng() * 42), light = 13 + Math.floor(rng() * 15);
    c.primary = hslToHex(hue, sat, light);
    c.band = hslToHex((hue + (rng() > 0.5 ? 35 : -35) + 360) % 360, Math.min(85, sat + 15), light + 12);
    const gold = [42, 48, 195, 145, 285, 35][Math.floor(rng() * 6)] + Math.floor((rng() - 0.5) * 16);
    c.accent = hslToHex((gold + 360) % 360, 82 + Math.floor(rng() * 15), 60 + Math.floor(rng() * 14));
    return clampConfig(c);
  }
  // Een toverwoord geeft altijd dezelfde hoed; enkel cijfers = het getal zelf.
  function configFromWord(word) {
    const w = String(word || "").trim();
    return configFromSeed(/^\d{1,10}$/.test(w) ? Number(w) >>> 0 : hashString(w || "ARCANE-0001"));
  }
  function randomConfig() { return configFromSeed(Math.floor(Math.random() * 4294967296)); }
  // Wie nog nooit een hoed koos, krijgt er een uit zijn naam.
  function configFromUsername(username) { return configFromWord("hoed van " + ((username || "").trim().toLowerCase() || "wizard")); }

  // Een oude hoed (versie 1) in het nieuwe model: zelfde kleuren, hoogte, rand en buigrichting.
  function fromLegacy(old) {
    const n = (k, d, min, max) => { const v = Number(old[k]); return Math.min(max, Math.max(min, isFinite(v) ? v : d)); };
    const seed = n("seed", 1, 1, 99999), hue = n("hue", 280, 0, 360), bend = n("bend", 100, -250, 250), rag = n("raggedness", 30, 0, 80) / 80, folds = n("folds", 4, 0, 8) / 8;
    return Object.assign(configFromSeed(seed), {
      height: 2 + (n("hatHeight", 380, 200, 500) - 200) / 300 * 2.3, brimWidth: 0.72 + (n("brimWidth", 350, 250, 500) - 250) / 250 * 1.15,
      tipBend: 0.2 + Math.abs(bend) / 250 * 1.6, tipTwist: bend < 0 ? 2.8 : 0.35, crumple: 0.1 + folds * 0.35 + rag * 0.4, brimWave: 0.04 + rag * 0.32,
      primary: hslToHex(hue % 360, 45, 26), band: hslToHex((hue + 160) % 360, 50, 27), accent: "#e0b64a"
    });
  }

  // ---------- Lokale opslag ----------

  function getLocalDraft(username) {
    try {
      const raw = localStorage.getItem(LOCAL_DRAFT_PREFIX + (username || "").trim().toLowerCase());
      if (!raw) return null;
      return clampConfig(JSON.parse(raw));
    } catch (e) {
      return null;
    }
  }

  function setLocalDraft(username, config) {
    try {
      localStorage.setItem(
        LOCAL_DRAFT_PREFIX + (username || "").trim().toLowerCase(),
        JSON.stringify(clampConfig(config))
      );
    } catch (e) {
      /* opslag onbeschikbaar — negeren */
    }
  }

  // Speciale "pending" draft voor het login-scherm: nog geen (bevestigde)
  // gebruikersnaam bekend op het moment dat er gecustomised wordt.
  const PENDING_KEY = "wizards_hat_draft_pending_v1";

  function getPendingDraft() {
    try {
      const raw = localStorage.getItem(PENDING_KEY);
      return raw ? clampConfig(JSON.parse(raw)) : null;
    } catch (e) {
      return null;
    }
  }

  function setPendingDraft(config) {
    try {
      localStorage.setItem(PENDING_KEY, JSON.stringify(clampConfig(config)));
    } catch (e) {
      /* ignore */
    }
  }

  function clearPendingDraft() {
    try {
      localStorage.removeItem(PENDING_KEY);
    } catch (e) {
      /* ignore */
    }
  }

  // ---------- Hats-cache (van de laatst opgehaalde volledige Drive-sync) ----------

  let hatsCache = {};
  try {
    const raw = localStorage.getItem(HATS_CACHE_KEY);
    if (raw) hatsCache = JSON.parse(raw) || {};
  } catch (e) {
    hatsCache = {};
  }

  function persistHatsCache() {
    try {
      localStorage.setItem(HATS_CACHE_KEY, JSON.stringify(hatsCache));
    } catch (e) {
      /* ignore */
    }
  }

  function setHats(hatsObj) {
    hatsCache = Object.assign({}, hatsCache, hatsObj || {});
    persistHatsCache();
  }

  function getHats() {
    return hatsCache;
  }

  function setHatInCache(username, config) {
    const key = (username || "").trim();
    if (!key) return;
    hatsCache = Object.assign({}, hatsCache, { [key]: clampConfig(config) });
    persistHatsCache();
  }

  // Bepaalt de te tonen hoed voor een gebruiker: Drive-cache > lokale draft
  // > deterministische default uit de naam.
  function getConfig(username) {
    const key = (username || "").trim();
    if (key && hatsCache && hatsCache[key]) return clampConfig(hatsCache[key]);
    const draft = getLocalDraft(key);
    if (draft) return draft;
    return configFromUsername(key);
  }

  // ---------- Tekenen ----------

  // Zonder WebGL: een platte hoed in dezelfde kleuren, met dezelfde hoogte en buigrichting.
  function drawFlatHat(ctx, cfg, size) {
    const s = size / 100, side = Math.cos(cfg.tipTwist) < 0 ? -1 : 1, tipX = 50 + side * cfg.tipBend * 12, tipY = 58 - cfg.height * 9, b = 24 + cfg.brimWidth * 9;
    ctx.save(); ctx.scale(s, s); ctx.fillStyle = cfg.primary;
    ctx.beginPath(); ctx.ellipse(50, 72, b, 9, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(29, 71); ctx.quadraticCurveTo(44, 46, tipX, tipY); ctx.quadraticCurveTo(58, 46, 71, 71); ctx.quadraticCurveTo(50, 79, 29, 71); ctx.fill();
    ctx.strokeStyle = cfg.band; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(31, 67); ctx.quadraticCurveTo(50, 75, 69, 67); ctx.stroke();
    ctx.strokeStyle = cfg.accent; ctx.lineWidth = 1.8; ctx.strokeRect(46, 67.5, 8, 7); ctx.restore();
  }

  function backdrop(ctx, size) {
    const g = ctx.createRadialGradient(size * 0.5, size * 0.42, size * 0.05, size * 0.5, size * 0.5, size * 0.56);
    g.addColorStop(0, "#b98f4a"); g.addColorStop(0.55, "#6d4a22"); g.addColorStop(1, "#2a1a0d");
    ctx.fillStyle = g; ctx.fillRect(0, 0, size, size);
  }

  // Het medaillon: vult elk vierkant canvas, hoe klein ook. opts.circleBg === false: zonder achtergrond.
  function renderCircle(canvasEl, config, opts) {
    const cfg = clampConfig(config), size = canvasEl.width, ctx = canvasEl.getContext("2d");
    ctx.clearRect(0, 0, size, size); ctx.save();
    ctx.beginPath(); ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2); ctx.clip();
    if (!opts || opts.circleBg !== false) backdrop(ctx, size);
    const img = window.HatModel ? HatModel.portrait(cfg) : null;
    ctx.imageSmoothingQuality = "high";
    if (img) ctx.drawImage(img, 0, 0, size, size); else drawFlatHat(ctx, cfg, size);
    ctx.restore();
  }

  // ---------- Drive-sync ----------
  // Haalt de volledige, actuele dataset op, past enkel het "hats"-veld aan
  // en schrijft alles terug — zo blijft de rest (collectie, decks, ...)
  // ongemoeid, ook als die intussen door iemand anders gewijzigd werd.
  async function saveToDrive(password, username, config) {
    if (!window.DriveAuth) throw new Error("DriveAuth niet beschikbaar");
    const cfg = clampConfig(config);
    // Sinds council fase C (2026-12-06): de hoeden staan in wizards-council.json. hatSave schrijft enkel je eigen hoed,
    // onder de lock, en kan dus niets van iemand anders overschrijven. Kent het Apps Script hatSave nog niet (oude
    // versie), dan de oude weg hieronder.
    if (DriveAuth.councilCall) {
      try {
        const r = await DriveAuth.councilCall(password, "hatSave", { config: packConfig(cfg) });
        if (r && r.hats) { setHats(r.hats); return r.hats; }
      } catch (e) {
        if (!/onbekende actie/.test(String(e && (e.driveError || e.message)))) throw e;
      }
    }
    const fresh = await DriveAuth.fetchFullSync(password);
    const hats = Object.assign({}, fresh.hats || {}, { [username]: packConfig(cfg) });
    const payload = Object.assign({}, fresh, { hats });
    const res = await DriveAuth.postSave(password, payload);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error((data && data.error) || "Wegschrijven mislukt");
    }
    setHats(hats);
    return hats;
  }

  // ---------- Bubbel (hoed + naam), vervangt "Ingelogd als X" ----------

  function escapeHtml(str) {
    return String(str == null ? "" : str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function renderBubble(containerEl, username, opts) {
    if (!containerEl) return;
    opts = opts || {};
    const size = opts.size || 34;
    containerEl.innerHTML = "";
    if (!username) return;

    const wrap = document.createElement(opts.clickable === false ? "div" : "button");
    wrap.className = "hat-avatar-wrap";
    if (opts.clickable === false) {
      wrap.style.cursor = "default";
    } else {
      wrap.type = "button";
      wrap.title = "Klik om je hoed aan te passen";
    }

    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size * Math.min(3, Math.ceil(window.devicePixelRatio || 1));
    canvas.className = "hat-avatar-circle";
    canvas.style.width = size + "px";
    canvas.style.height = size + "px";

    const nameEl = document.createElement("span");
    nameEl.className = "hat-avatar-name";
    nameEl.innerHTML = escapeHtml(username);

    wrap.appendChild(canvas);
    wrap.appendChild(nameEl);
    containerEl.appendChild(wrap);

    try {
      renderCircle(canvas, getConfig(username));
    } catch (e) {
      /* canvas-fout mag de rest van de UI niet blokkeren */
    }

    if (opts.clickable !== false && opts.password) {
      wrap.addEventListener("click", function () {
        openCustomizer({
          username: username,
          password: opts.password,
          config: getConfig(username),
          onSave: function (newConfig) {
            setHatInCache(username, newConfig);
            renderBubble(containerEl, username, opts);
            if (opts.onSaved) opts.onSaved(newConfig);
          }
        });
      });
    }

    return wrap;
  }

  // ---------- Customizer overlay ----------

  let customizerEl = null, customizerFrame = 0;

  function closeCustomizer() {
    cancelAnimationFrame(customizerFrame);
    if (customizerEl && customizerEl.parentNode) customizerEl.parentNode.removeChild(customizerEl);
    customizerEl = null;
  }

  const GROUPS = [
    ["Kegel", { height: "Hoogte", crownRadius: "Breedte", taperCurve: "Bolling", tipBend: "Doorhangen", tipTwist: "Draaiing van de punt", crumple: "Kreukels" }],
    ["Rand en band", { brimWidth: "Breedte van de rand", brimWave: "Golving", brimTilt: "Helling", bandHeight: "Hoogte van de band" }],
    ["Stof en magie", { patternDensity: "Sterren en zegels", fabricSheen: "Dofheid", sparkles: "Fonkels" }]
  ];
  const COLORS = { primary: "Stof", band: "Band", accent: "Versiering" };
  const PRESETS = {
    "Aartsmagiër": { word: "ARCHMAGE-IX", height: 3.45, crownRadius: 0.98, taperCurve: 0.88, tipBend: 0.72, tipTwist: 0.65, crumple: 0.25, brimWidth: 1.32, brimWave: 0.14, brimTilt: 0.08, bandHeight: 0.22,
      patternDensity: 0.85, fabricSheen: 0.52, sparkles: 85, primary: "#1e1b4b", band: "#7e22ce", accent: "#fbbf24" },
    "Moerasheks": { word: "BOG-ROOT-13", height: 2.85, crownRadius: 1.04, taperCurve: 1.15, tipBend: 1.65, tipTwist: -1.45, crumple: 0.82, brimWidth: 1.48, brimWave: 0.42, brimTilt: -0.14, bandHeight: 0.14,
      patternDensity: 0.2, fabricSheen: 0.92, sparkles: 24, primary: "#1f2d24", band: "#3f2e21", accent: "#84cc16" },
    "Sterrenkijker": { word: "NEBULA-STAR-01", height: 3.85, crownRadius: 0.92, taperCurve: 0.78, tipBend: 1.15, tipTwist: 2.15, crumple: 0.18, brimWidth: 1.25, brimWave: 0.18, brimTilt: 0.12, bandHeight: 0.2,
      patternDensity: 1, fabricSheen: 0.42, sparkles: 115, primary: "#0f172a", band: "#1d4ed8", accent: "#38bdf8" },
    "Haagtovenaar": { word: "THISTLE-404", height: 2.25, crownRadius: 1.02, taperCurve: 1.28, tipBend: 1.35, tipTwist: 0.85, crumple: 0.74, brimWidth: 0.86, brimWave: 0.32, brimTilt: -0.06, bandHeight: 0.16,
      patternDensity: 0.35, fabricSheen: 0.88, sparkles: 35, primary: "#3b2316", band: "#7c2d12", accent: "#f59e0b" }
  };

  function openCustomizer(options) {
    options = options || {};
    closeCustomizer();

    let working = clampConfig(options.config || getPendingDraft() || configFromUsername(options.username));

    const overlay = document.createElement("div");
    overlay.className = "hat-modal-overlay";
    const card = document.createElement("div");
    card.className = "hat-modal-card";
    card.setAttribute("role", "dialog"); card.setAttribute("aria-modal", "true"); card.setAttribute("aria-label", "Je hoed");
    card.innerHTML =
      '<div class="hat-modal-body">' +
      '<div class="hat-modal-stage"><canvas class="hat-modal-canvas" width="560" height="560" role="img" aria-label="Voorbeeld van je hoed"></canvas>' +
      '<canvas class="hat-modal-mini" width="112" height="112" aria-hidden="true"></canvas><p class="hat-modal-hint">Sleep om te draaien</p></div>' +
      '<div class="hat-modal-side"><h2>Je hoed</h2>' +
      '<form class="hat-modal-word"><label>Toverwoord<input type="text" maxlength="40" spellcheck="false" autocomplete="off" placeholder="Typ een woord"></label>' +
      '<button type="submit" class="btn">Tover</button><button type="button" class="btn hat-modal-random">Verras me</button></form>' +
      '<div class="hat-modal-presets">' + Object.keys(PRESETS).map((n) => '<button type="button" class="btn" data-preset="' + n + '">' + n + "</button>").join("") + "</div>" +
      '<div class="hat-modal-colors">' + Object.keys(COLORS).map((k) => '<label><input type="color" data-color="' + k + '">' + COLORS[k] + "</label>").join("") + "</div>" +
      '<div class="hat-modal-controls">' + GROUPS.map((g, i) => "<details" + (i ? "" : " open") + "><summary>" + g[0] + "</summary>" +
        Object.keys(g[1]).map((k) => "<label>" + g[1][k] + '<input type="range" data-num="' + k + '" min="' + RANGES[k][0] + '" max="' + RANGES[k][1] + '" step="' + RANGES[k][2] + '"></label>').join("") + "</details>").join("") + "</div>" +
      '<div class="hat-modal-footer"><button type="button" class="btn hat-modal-cancel">Annuleren</button>' +
      '<button type="button" class="btn primary hat-modal-save">Opslaan</button></div></div></div>';
    overlay.appendChild(card);
    document.body.appendChild(overlay);
    customizerEl = overlay;

    const $ = (q) => card.querySelector(q), stage = $(".hat-modal-canvas"), word = $(".hat-modal-word input");
    let miniTimer = 0;
    function changed(fromInput) {
      working = clampConfig(working);
      if (!fromInput) {
        card.querySelectorAll("[data-num]").forEach((el) => { el.value = working[el.dataset.num]; });
        card.querySelectorAll("[data-color]").forEach((el) => { el.value = working[el.dataset.color]; });
      }
      clearTimeout(miniTimer); miniTimer = setTimeout(() => { if (customizerEl === overlay) renderCircle($(".hat-modal-mini"), working); }, 120);
    }
    card.addEventListener("input", (e) => {
      const d = e.target.dataset; if (!d.num && !d.color) return;
      working = Object.assign({}, working, d.num ? { [d.num]: Number(e.target.value) } : { [d.color]: e.target.value }); changed(true);
    });
    $(".hat-modal-word").addEventListener("submit", (e) => { e.preventDefault(); if (word.value.trim()) { working = configFromWord(word.value); changed(); } });
    $(".hat-modal-random").addEventListener("click", () => { working = randomConfig(); word.value = String(working.seed); changed(); });
    card.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => {
      const p = PRESETS[b.dataset.preset]; working = Object.assign({ v: 2, seed: hashString(p.word) }, p); word.value = ""; changed();
    }));

    // Het grote voorbeeld: draait traag, tot je het zelf vastneemt.
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches, t0 = performance.now();
    let turn = 0, tilt = 0, hold = null, spin = !still, last = t0;
    const sctx = stage.getContext("2d");
    function frame(now) {
      if (customizerEl !== overlay) return;
      if (spin && !hold) turn += (now - last) * 0.0004;
      last = now;
      const img = window.HatModel && HatModel.live(working, { turn, tilt, time: still ? 0 : (now - t0) / 1000, size: stage.width });
      backdrop(sctx, stage.width);
      if (img) sctx.drawImage(img, 0, 0); else drawFlatHat(sctx, working, stage.width);
      customizerFrame = requestAnimationFrame(frame);
    }
    stage.addEventListener("pointerdown", (e) => { hold = { x: e.clientX, y: e.clientY, turn, tilt }; spin = false; stage.setPointerCapture(e.pointerId); });
    stage.addEventListener("pointermove", (e) => { if (hold) { turn = hold.turn + (e.clientX - hold.x) * 0.01; tilt = Math.max(-0.3, Math.min(0.9, hold.tilt + (e.clientY - hold.y) * 0.006)); } });
    ["pointerup", "pointercancel"].forEach((t) => stage.addEventListener(t, () => { hold = null; }));
    changed();
    customizerFrame = requestAnimationFrame(frame);

    function close() {
      closeCustomizer();
      if (options.onClose) options.onClose();
    }
    $(".hat-modal-cancel").addEventListener("click", close);
    overlay.addEventListener("pointerdown", (e) => { if (e.target === overlay) close(); });
    overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } });
    word.focus({ preventScroll: true });

    $(".hat-modal-save").addEventListener("click", async () => {
      const saveBtn = $(".hat-modal-save");

      // Nog geen bevestigde gebruikersnaam (login-scherm): enkel lokaal
      // bewaren als "pending" draft, wordt na inloggen automatisch
      // gesynchroniseerd (zie index.html).
      if (!options.username) {
        setPendingDraft(working);
        closeCustomizer();
        if (options.onSave) options.onSave(working);
        return;
      }

      setLocalDraft(options.username, working);

      if (options.password) {
        saveBtn.disabled = true;
        saveBtn.textContent = "Opslaan…";
        try {
          await saveToDrive(options.password, options.username, working);
        } catch (e) {
          alert("Kon de hoed niet naar Drive wegschrijven: " + (e && e.message ? e.message : e));
        }
      }

      closeCustomizer();
      if (options.onSave) options.onSave(working);

      // Andere modules (iframes) op de hoogte brengen zodat hun eigen
      // bubbel/avatars meteen mee-updaten.
      try {
        const msg = { type: "wizards:hat-updated", username: options.username, config: working };
        window.postMessage(msg, "*");
        if (window.top && window.top !== window) window.top.postMessage(msg, "*");
        if (window.parent && window.parent !== window) window.parent.postMessage(msg, "*");
      } catch (e) {
        /* cross-origin of geen iframe-context — negeren */
      }
    });
  }

  return {
    DEFAULT_CONFIG,
    RANGES,
    clampConfig,
    randomConfig,
    configFromWord,
    configFromUsername,
    packConfig,
    getLocalDraft,
    setLocalDraft,
    getPendingDraft,
    setPendingDraft,
    clearPendingDraft,
    setHats,
    getHats,
    setHatInCache,
    getConfig,
    renderCircle,
    saveToDrive,
    renderBubble,
    openCustomizer,
    closeCustomizer
  };
})();

window.HatAvatar = HatAvatar;
