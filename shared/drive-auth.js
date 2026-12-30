/* =========================================================================
   drive-auth.js — gedeelde login + Drive-sync module.

   Gedrag (bewust gekozen): het inloggen gedraagt zich zoals in de Arena-app
   deed — bij een geslaagde login wordt in ÉÉN GET-call de volledige dataset
   opgehaald (collectie, decks, council-leden, notulen, ... net wat er in de
   Drive-versie staat). Dit bestand rendert echter ZELF NIETS: het geeft de
   opgehaalde data door aan de host via een callback, en de host beslist wat
   en wanneer er iets op het scherm komt. Zo kan de shell tabs/iframes pas
   laden (en dus pas "renderen") op het moment dat de gebruiker ze effectief
   opent, terwijl de sync-data al klaarstaat.

   Vereiste HTML in de host-pagina (identiek aan wat cardbuilder.html en
   arena.html al hadden):

     <div id="login-overlay">
       <div class="login-card">
         <div class="login-sigil">⟡</div>
         <h2>Wizards</h2>
         <p class="login-sub">Log in om verder te gaan.</p>
         <div id="login-form-fields">
           <label for="login-username">Naam</label>
           <input type="text" id="login-username" placeholder="Je accountnaam" autocomplete="username">
           <label for="login-password">Wachtwoord</label>
           <input type="password" id="login-password" placeholder="Je wachtwoord" autocomplete="current-password">
           <button class="btn primary" id="btn-login">Inloggen</button>
         </div>
         <div id="login-status"></div>
         <div id="login-lastedit" style="display:none;">
           <p id="login-lastedit-text"></p>
           <button class="btn primary" id="btn-login-continue">Verdergaan</button>
         </div>
       </div>
     </div>

   En ergens in de pagina (optioneel, voor de statusbalk):
     <div id="drive-bar">
       <span id="drive-user-label"></span>
       <span id="drive-status"></span>
     </div>

   Gebruik in een module die STANDALONE moet blijven werken (bv. cardbuilder.html):

     DriveAuth.initLoginOverlay({
       appTitle: "Wizards — Kaartbuilder",
       onSuccess: function(data, session){
         collection = Array.isArray(data.collection) ? data.collection.map(normalizeCard) : [];
         ...
         renderAll();
       }
     });

   Gebruik in de SHELL (index.html), die de tabs/iframes lazy laadt:

     DriveAuth.initLoginOverlay({
       appTitle: "Wizards",
       onSuccess: function(data, session){
         DriveAuth.wireLazyTabs({
           tabBarSelector: "#tab-bar",
           panes: {
             builder:   { view: "#view-builder",   iframe: "#frame-builder",   src: "cardbuilder.html" },
             collection:{ view: "#view-collection",iframe: "#frame-collection",src: "collectie.html" },
             decks:     { view: "#view-decks",     iframe: "#frame-decks",     src: "decks.html" },
             council:   { view: "#view-council",   iframe: "#frame-council",   src: "council.html" },
             arena:     { view: "#view-arena",     iframe: "#frame-arena",     src: "arena.html" }
           },
           defaultTab: "builder"
         });
       }
     });

   Elke module-iframe roept op zijn beurt zelf ook DriveAuth.initLoginOverlay()
   aan. Omdat er dan al een geldige sessie in sessionStorage staat, slaat die
   het eigen loginscherm automatisch over en krijgt hij de reeds opgehaalde
   data meteen via onSuccess — geen tweede login, geen tweede netwerk-call.
   Wordt een module toch rechtstreeks geopend (niet via de shell), dan is er
   geen sessie en toont hij gewoon zijn eigen, normale loginscherm — elke
   module blijft dus 100% standalone bruikbaar.
   ========================================================================= */

const DriveAuth = (function(){

  const DRIVE_BASE_URL = "https://script.google.com/macros/s/AKfycbz3_l8mNJq1swh5xhGFHs0JjyxEi7xb4G5MorAuICCKZmlZcKSWhSxPEgtt_YFhK3fC4A/exec";
  const DRIVE_USERNAME_KEY = "wizards_card_builder_drive_username_v1";
  // Onthouden login (opt-out via de checkbox), in localStorage zodat het een
  // browserherstart overleeft. Sinds login v2 (2026-12-04) staat hier enkel
  // nog het SESSIETOKEN (30 dagen geldig, server kan het intrekken), nooit
  // het wachtwoord. De oude v1-sleutel met het leesbare wachtwoord wordt bij
  // het laden van deze module verwijderd.
  const REMEMBER_KEY = "wizards_card_builder_drive_remember_v2";
  try { localStorage.removeItem("wizards_card_builder_drive_remember_v1"); } catch (e) { /* ignore */ }
  // Gedeelde sessie tussen shell en lazy-geladen module-iframes (zelfde
  // origin vereist — dus via een lokale server draaien, niet file://).
  const SESSION_KEY = "wizards_shared_drive_session_v1";
  // Kleine sleutel met enkel naam+wachtwoord (zonder de grote dataset), zodat een
  // iframe ook kan inloggen als de volledige sessie niet in sessionStorage past.
  const CREDS_KEY = "wizards_shared_drive_creds_v1";
  // Geheugenkopie van de sessie: werkt ook als sessionStorage vol/geblokkeerd is
  // (de shell geeft ze via window.parent door aan de iframes).
  let memSession = null;

  // ---------- API (login v2, 2026-12-04) ----------
  // Alles gaat als POST met { action, ... } in de body; nooit nog iets in de URL.
  // text/plain houdt het een "simple request" (geen CORS-preflight, die Apps
  // Script niet ondersteunt). Overal waar hieronder "token" staat, bewaren de
  // modules dat (om historische redenen) in hun variabele drivePassword en in
  // session.password: dat is dus het sessietoken, NIET het wachtwoord.
  function apiCall(action, fields){
    return fetch(DRIVE_BASE_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({ action: action }, fields || {}))
    });
  }

  // Naam + wachtwoord -> { token, name }. Gooit een fout met .driveError
  // ("unauthorized", "locked", ...) als het niet lukt.
  async function login(name, password){
    const res = await apiCall("login", { user: name, password: password });
    const data = await res.json();
    if (data.error || !data.token){
      const err = new Error(data.error || "login mislukt");
      err.driveError = data.error || "login mislukt";
      throw err;
    }
    return { token: data.token, name: data.name || name };
  }

  // Schrijft de volledige dataset weg. Geeft de fetch-Response terug, zodat de
  // bestaande aanroepers (res.ok, res.json()) ongewijzigd blijven werken.
  function postSave(token, payload){
    return apiCall("save", { token: token, data: payload });
  }

  // Council (ROADMAP 3.7 fase B): één actie op het council-bestand (councilGet, noteAdd, noteEdit, noteDelete).
  // Geeft de JSON terug; gooit een fout met .driveError als de server weigert.
  async function councilCall(token, action, fields){
    const res = await apiCall(action, Object.assign({ token: token }, fields || {}));
    const data = await res.json();
    if (data.error){ const err = new Error(data.error); err.driveError = data.error; throw err; }
    return data;
  }

  // ---------- Toegangsbewijs voor de relay-server (2026-12-30) ----------
  // De relay (arena, council) controleert wie je bent met een kort geldig, door het Apps Script ondertekend bewijs. Het
  // sessietoken zelf gaat nooit naar de relay. Geeft de tekst van het bewijs, of null als het (nog) niet kan: een ouder
  // Apps Script, geen verbinding of niet ingelogd. De relay beslist dan zelf of ze je zonder bewijs binnenlaat.
  const TICKET_KEY = "wizards_relay_ticket_v1";
  let ticketRequest = null;
  function cachedTicket(username){
    try {
      const t = JSON.parse(sessionStorage.getItem(TICKET_KEY) || "null");
      if (t && t.ticket && t.user === username && t.exp - Date.now() > 60000) return t.ticket;
    } catch (e) { /* ignore */ }
    return null;
  }
  function dropRelayTicket(){ try { sessionStorage.removeItem(TICKET_KEY); } catch (e) { /* ignore */ } }
  async function relayTicket(){
    const creds = loadSessionCreds() || loadRemembered();
    if (!creds || !creds.password) return null;
    const have = cachedTicket(creds.username);
    if (have) return have;
    if (!ticketRequest){
      ticketRequest = (async () => {
        const stop = new AbortController(), timer = setTimeout(() => stop.abort(), 15000);
        try {
          const res = await fetch(DRIVE_BASE_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, signal: stop.signal,
            body: JSON.stringify({ action: "relayTicket", token: creds.password }) });
          const data = await res.json();
          if (!data || !data.ticket) return null;
          // Geldigheid volgens de klok van dit toestel, een kwartier vroeger vernieuwd dan nodig.
          try { sessionStorage.setItem(TICKET_KEY, JSON.stringify({ user: creds.username, ticket: data.ticket, exp: Math.min(data.exp || 0, Date.now() + 45 * 60000) })); } catch (e) { /* ignore */ }
          return data.ticket;
        } catch (e) { return null; }
        finally { clearTimeout(timer); ticketRequest = null; }
      })();
    }
    return ticketRequest;
  }

  function logout(token){
    clearRemembered();
    clearSession();
    if (token) apiCall("logout", { token: token }).catch(function(){ /* best effort */ });
  }

  function formatLastEdit(by, at){
    if (!by && !at) return "Nog niemand heeft hier via deze koppeling iets opgeslagen.";
    const when = at ? new Date(at).toLocaleString("nl-BE") : "onbekend moment";
    return "Laatst weggeschreven door " + (by || "iemand zonder naam") + " op " + when + ".";
  }

  // Eén GET-call die de volledige dataset ophaalt en meteen als login dient
  // (zelfde gedrag als de bestaande Arena-app).
  async function fetchFullSync(token){
    const res = await apiCall("get", { token: token });
    const data = await res.json();
    if (data.error){
      const err = new Error(data.error);
      err.driveError = data.error;
      throw err;
    }
    return data;
  }

  function saveSession(username, password, data){
    memSession = { username, password, data, savedAt: Date.now() };
    try {
      sessionStorage.setItem(CREDS_KEY, JSON.stringify({ username, password }));
    } catch (e) { /* ignore */ }
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(memSession));
    } catch (e) { /* te groot of geblokkeerd: geheugenkopie volstaat */ }
    try {
      localStorage.setItem(DRIVE_USERNAME_KEY, username);
    } catch (e) { /* ignore */ }
  }

  function loadSession(){
    if (memSession && memSession.password && memSession.data) return memSession;
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (raw){
        const parsed = JSON.parse(raw);
        if (parsed && parsed.password && parsed.data) return parsed;
      }
    } catch (e) { /* ignore */ }
    // Ingebed in de shell? Vraag de sessie rechtstreeks aan de shell (zelfde origin).
    try {
      if (window.parent && window.parent !== window && window.parent.DriveAuth){
        const s = window.parent.DriveAuth.loadSession();
        if (s && s.password && s.data) return s;
      }
    } catch (e) { /* cross-origin: negeren */ }
    return null;
  }

  // Enkel naam + wachtwoord van deze tabsessie (ook zonder dataset).
  function loadSessionCreds(){
    const s = loadSession();
    if (s) return { username: s.username, password: s.password };
    try {
      const raw = sessionStorage.getItem(CREDS_KEY);
      if (raw){
        const p = JSON.parse(raw);
        if (p && p.password) return p;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function clearSession(){
    memSession = null;
    dropRelayTicket();
    try { sessionStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
    try { sessionStorage.removeItem(CREDS_KEY); } catch (e) { /* ignore */ }
  }

  function saveRemembered(username, token){
    try {
      localStorage.setItem(REMEMBER_KEY, JSON.stringify({ username, token }));
    } catch (e) { /* ignore */ }
  }

  function loadRemembered(){
    try {
      const raw = localStorage.getItem(REMEMBER_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      return { username: parsed.username, password: parsed.token }; // password = token, zie apiCall
    } catch (e) {
      return null;
    }
  }

  function clearRemembered(){
    try { localStorage.removeItem(REMEMBER_KEY); } catch (e) { /* ignore */ }
  }

  function setDriveStatus(text, kind){
    const el = document.getElementById("drive-status");
    if (!el) return;
    el.textContent = text;
    el.className = kind || "";
  }

  // username: weergavenaam. data: de (deels) opgehaalde syncdata — enkel
  // data.hats wordt hier gebruikt (indien aanwezig) om de hoed-cache te
  // vullen. password: nodig om de bubbel klikbaar te maken (opent de
  // hoed-customizer, die op zijn beurt naar Drive kan wegschrijven).
  function updateDriveUserLabel(username, data, password){
    const el = document.getElementById("drive-user-label");
    if (!el) return;
    if (window.HatAvatar){
      if (data && data.hats) HatAvatar.setHats(data.hats);
      HatAvatar.renderBubble(el, username, { password: password });
      return;
    }
    // Terugvalgedrag als hat-avatar.js (nog) niet geladen is.
    el.innerHTML = username ? "Ingelogd als <b>" + escapeHtmlLocal(username) + "</b>" : "";
  }

  function escapeHtmlLocal(str){
    return String(str).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  }

  // ---------- Login ----------
  // options: { appTitle, subtitle, onSuccess(data, {username, password}), skipIfSessionExists, requireClick, onLoginClick }
  // requireClick (shell, 2026-12-15): nooit vanzelf inloggen, ook niet met een onthouden login; dan volstaat wel een klik op "Inloggen",
  // zonder wachtwoord. onLoginClick wordt in die klik zelf aangeroepen (voor volledig scherm is een handeling van de gebruiker nodig).
  function initLoginOverlay(options){
    options = options || {};
    const onSuccess = options.onSuccess || function(){};
    const requireClick = !!options.requireClick;
    const skipIfSessionExists = options.skipIfSessionExists !== false && !requireClick;
    let busy = false;     // een poging is bezig (dubbel klikken of Enter)
    let readyCreds = null; // requireClick: de onthouden login die op een klik wacht

    if (options.appTitle){
      const h2 = document.querySelector("#login-overlay h2");
      if (h2) h2.textContent = options.appTitle;
    }
    if (options.subtitle){
      const sub = document.querySelector("#login-overlay .login-sub");
      if (sub) sub.textContent = options.subtitle;
    }

    // Al een geldige gedeelde sessie? Dan meteen doorgaan, geen login-UI tonen.
    if (skipIfSessionExists){
      const session = loadSession();
      if (session){
        const overlay = document.getElementById("login-overlay");
        if (overlay) overlay.classList.add("hidden");
        updateDriveUserLabel(session.username, session.data, session.password);
        setDriveStatus("✓ " + formatLastEdit(session.data.lastEditedBy, session.data.lastEditedAt), "ok");
        onSuccess(session.data, { username: session.username, password: session.password });
        return;
      }
    }

    try {
      const savedName = localStorage.getItem(DRIVE_USERNAME_KEY);
      const nameInput0 = document.getElementById("login-username");
      if (savedName && nameInput0) nameInput0.value = savedName;
    } catch (e) { /* ignore */ }

    const btnLogin = document.getElementById("btn-login");
    const passInput = document.getElementById("login-password");
    const nameInput = document.getElementById("login-username");
    const btnContinue = document.getElementById("btn-login-continue");
    const rememberBox = document.getElementById("login-remember");
    const btnForget = document.getElementById("btn-login-forget");

    function refreshForgetLink(){
      if (!btnForget) return;
      btnForget.style.display = loadRemembered() ? "inline" : "none";
    }

    if (btnForget){
      btnForget.addEventListener("click", function(e){
        e.preventDefault();
        // Token ook op de server ongeldig maken (best effort), niet enkel lokaal vergeten.
        const remembered = loadRemembered();
        clearRemembered();
        if (remembered && remembered.password) apiCall("logout", { token: remembered.password }).catch(function(){});
        if (passInput) passInput.value = "";
        if (rememberBox) rememberBox.checked = false;
        dropReadyCreds();
        refreshForgetLink();
        const statusEl = document.getElementById("login-status");
        if (statusEl){ statusEl.textContent = "Onthouden login op dit apparaat vergeten."; statusEl.className = ""; }
      });
    }

    // Zonder onthouden login (meer): het gewone formulier, met wachtwoord.
    function dropReadyCreds(){
      if (readyCreds) clearSession();
      readyCreds = null;
      if (passInput) passInput.placeholder = "Je wachtwoord";
    }

    // storedToken: een token uit deze tabsessie of "onthouden" (stil inloggen);
    // zonder storedToken wordt eerst met naam + wachtwoord een token gevraagd.
    async function attemptLogin(silent, storedToken){
      const statusEl = document.getElementById("login-status");
      let name = (nameInput && nameInput.value.trim()) || "";
      const typed = (passInput && passInput.value) || "";

      if (!storedToken && (!name || !typed)){
        if (statusEl){ statusEl.textContent = "Vul je naam en wachtwoord in."; statusEl.className = "err"; }
        return;
      }

      if (statusEl){ statusEl.textContent = silent ? "Automatisch inloggen…" : "Bezig met inloggen…"; statusEl.className = ""; }
      if (btnLogin) btnLogin.disabled = true;

      try {
        let pass = storedToken; // vanaf hier: het sessietoken (zie apiCall)
        if (!pass){
          const acc = await login(name, typed);
          pass = acc.token;
          name = acc.name;
          if (nameInput) nameInput.value = name;
        }
        if (passInput) passInput.value = "";
        const data = await fetchFullSync(pass);

        saveSession(name, pass, data);
        if (rememberBox && rememberBox.checked){
          saveRemembered(name, pass);
        } else {
          clearRemembered();
        }
        refreshForgetLink();
        updateDriveUserLabel(name, data, pass);
        setDriveStatus("✓ " + formatLastEdit(data.lastEditedBy, data.lastEditedAt), "ok");

        // Werd er op het login-scherm al een hoed ontworpen vóór het
        // inloggen ("pending" draft)? Dan nu, met de bevestigde naam +
        // wachtwoord, automatisch naar Drive synchroniseren — maar enkel
        // als er nog geen hoed voor deze naam bestaat, zodat een bestaande
        // hoed nooit ongevraagd overschreven wordt.
        if (window.HatAvatar){
          const pendingHat = HatAvatar.getPendingDraft();
          if (pendingHat && !(data.hats && data.hats[name])){
            HatAvatar.clearPendingDraft();
            HatAvatar.saveToDrive(pass, name, pendingHat)
              .then(function(hats){ updateDriveUserLabel(name, { hats: hats }, pass); })
              .catch(function(){ /* stil falen — de speler kan de hoed later alsnog via het bolletje instellen */ });
          }
        }

        if (statusEl) statusEl.textContent = "";
        // Geen extra "Verdergaan"-stap meer: de laatste-wijziging-info staat al in
        // de statusbalk, dus meteen doorgaan.
        const overlay = document.getElementById("login-overlay");
        if (overlay) overlay.classList.add("hidden");
        // Fout in de host (render/normalize) mag het login-scherm niet terugbrengen:
        // de login zelf is geslaagd. Toon de fout in de statusbalk en in de console.
        try {
          onSuccess(data, { username: name, password: pass });
        } catch (hostErr){
          console.error("onSuccess faalde na geslaagde login:", hostErr);
          setDriveStatus("⚠ Ingelogd, maar de data kon niet getoond worden: " + (hostErr && hostErr.message || hostErr), "err");
        }
      } catch (err){
        const statusEl2 = document.getElementById("login-status");
        if (err && err.driveError){
          if (statusEl2){
            const MSG = {
              unauthorized: storedToken && requireClick ? "Je onthouden login is verlopen. Log opnieuw in met je wachtwoord." : "Naam of wachtwoord onjuist. Probeer opnieuw.",
              locked: "Te veel foute pogingen voor deze naam. Probeer het binnen 10 minuten opnieuw.",
              expired: "Je sessie is verlopen. Log opnieuw in."
            };
            statusEl2.textContent = MSG[err.driveError] || ("Inloggen mislukt: " + err.driveError);
            statusEl2.className = "err";
          }
          // Onthouden token bleek niet (meer) geldig — niet blijven
          // proberen, gewoon terugvallen op het normale, lege formulier.
          if (silent || storedToken){
            dropReadyCreds();
            clearRemembered();
            if (passInput) passInput.value = "";
            if (rememberBox) rememberBox.checked = requireClick; // shell: opnieuw onthouden zodra het wachtwoord getypt is
            refreshForgetLink();
          }
        } else if (statusEl2){
          statusEl2.textContent = "Kon geen verbinding maken met Drive. Controleer je internetverbinding.";
          statusEl2.className = "err";
        }
        if (btnLogin) btnLogin.disabled = false;
        // Een stille poging (iframe) mislukte: toon het formulier alsnog.
        const ov = document.getElementById("login-overlay");
        if (ov) ov.classList.remove("hidden");
      }
    }

    // Klik op "Inloggen" of Enter: met een getypt wachtwoord gewoon inloggen; leeg en een onthouden login voor deze naam: die gebruiken.
    function submitLogin(){
      if (busy) return;
      const name = (nameInput && nameInput.value.trim()) || "", typed = (passInput && passInput.value) || "";
      const token = !typed && readyCreds && name.toLowerCase() === String(readyCreds.username || "").toLowerCase() ? readyCreds.password : undefined;
      if (options.onLoginClick && name && (typed || token)) options.onLoginClick();
      busy = true;
      attemptLogin(false, token).finally(() => { busy = false; });
    }
    if (btnLogin) btnLogin.addEventListener("click", submitLogin);
    if (passInput) passInput.addEventListener("keydown", (e) => { if (e.key === "Enter") submitLogin(); });
    if (nameInput) nameInput.addEventListener("keydown", (e) => { if (e.key === "Enter") submitLogin(); });

    // Onthouden wachtwoord van dit apparaat? Vul in en meteen automatisch
    // inloggen — de gebruiker hoeft dan helemaal niets meer te doen.
    refreshForgetLink();
    // Standaard onthouden (opt-out): de checkbox staat standaard aan.
    if (rememberBox && !loadRemembered()) rememberBox.checked = true;

    // Voorkeur: token van deze tabsessie (shell), anders het onthouden token.
    // Het token komt nooit in het wachtwoordveld.
    const creds = loadSessionCreds() || loadRemembered();
    if (creds){
      if (nameInput && creds.username) nameInput.value = creds.username;
      if (rememberBox && loadRemembered()) rememberBox.checked = true;
      if (requireClick){
        readyCreds = creds;
        if (passInput) passInput.placeholder = "Niet nodig, je bent onthouden";
        if (btnLogin) btnLogin.focus();
        return;
      }
      // In een iframe: formulier niet eens tonen terwijl we stil inloggen.
      if (window.self !== window.top){
        const ov = document.getElementById("login-overlay");
        if (ov) ov.classList.add("hidden");
      }
      attemptLogin(true, creds.password);
    }
  }

  // ---------- Lazy tabs (voor de shell) ----------
  // config: {
  //   tabBarSelector: "#tab-bar",
  //   panes: { tabKey: { view: "#view-x", iframe: "#frame-x", src: "module.html" }, ... },
  //   defaultTab: "builder"
  // }
  function wireLazyTabs(config){
    const bar = document.querySelector(config.tabBarSelector);
    if (!bar) return;

    function activate(tabKey){
      Object.keys(config.panes).forEach(key => {
        const pane = config.panes[key];
        const viewEl = document.querySelector(pane.view);
        const isActive = key === tabKey;
        if (viewEl) viewEl.classList.toggle("active", isActive);
        if (isActive){
          const iframeEl = document.querySelector(pane.iframe);
          // Lazy: pas nu, bij het eerste bezoek aan deze tab, de iframe laden.
          if (iframeEl && !iframeEl.getAttribute("src")){
            iframeEl.setAttribute("src", pane.src);
            // Zet dataset.loaded zodra de iframe echt klaar is — onafhankelijk
            // van kruis-module boodschappen (zie window.addEventListener("message")
            // in index.html). Zonder dit blijft dataset.loaded voor de standaard-
            // tab (die al bij het opstarten laadt, dus zijn load-event allang
            // voorbij is tegen de tijd dat iemand bv. het potlood-icoon in
            // Collectie aanklikt) voor altijd leeg, en komt zo'n boodschap nooit aan.
            iframeEl.addEventListener("load", () => { iframeEl.dataset.loaded = "1"; }, { once: true });
          }
        }
      });
      bar.querySelectorAll(".tab-btn").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.tab === tabKey);
      });
    }

    bar.querySelectorAll(".tab-btn").forEach(btn => {
      btn.addEventListener("click", () => activate(btn.dataset.tab));
    });

    // index.html#council opent meteen die tab (bv. vanuit roadmap.html "Bespreek in de council").
    const fromHash = (location.hash || "").slice(1);
    activate(Object.prototype.hasOwnProperty.call(config.panes, fromHash) ? fromHash : config.defaultTab);
  }

  // Andere modules/tabs kunnen na een hoedwijziging een
  // "wizards:hat-updated"-boodschap sturen (zie hat-avatar.js) — hier
  // luisteren we daarnaar zodat de eigen drive-bar-bubbel meteen mee-update
  // als de wijziging over de eigen ingelogde gebruiker gaat.
  window.addEventListener("message", function(e){
    if (!e.data || e.data.type !== "wizards:hat-updated" || !window.HatAvatar) return;
    HatAvatar.setHatInCache(e.data.username, e.data.config);
    const session = loadSession();
    const el = document.getElementById("drive-user-label");
    if (el && session && session.username === e.data.username){
      updateDriveUserLabel(session.username, session.data, session.password);
    }
  });

  // ---------- Volledig scherm en vensters van de browser ----------
  // confirm(), alert() en het kiezen van een bestand halen Chrome uit volledig scherm. Een module in de shell meldt dat; bij de eerstvolgende
  // klik vraagt ze de shell om terug te gaan (zie "Volledig scherm" in index.html).
  (function announceDialogs(){
    if (window.self === window.top) return;
    const tell = (type) => { try { window.parent.postMessage({ type: type }, "*"); } catch (e) { /* ignore */ } };
    const lost = () => { tell("wizards:fullscreen-lost"); setTimeout(() => document.addEventListener("click", () => tell("wizards:fullscreen-back"), { once: true, capture: true }), 0); };
    ["confirm", "alert", "prompt"].forEach(k => { const orig = window[k].bind(window); window[k] = function(){ tell("wizards:fullscreen-lost"); const r = orig.apply(null, arguments); lost(); return r; }; });
    document.addEventListener("click", (e) => { if (e.target && e.target.matches && e.target.matches("input[type=file]")) lost(); }, true);
  })();

  return {
    DRIVE_BASE_URL,
    login,
    logout,
    postSave,
    councilCall,
    relayTicket,
    dropRelayTicket,
    formatLastEdit,
    fetchFullSync,
    saveSession,
    loadSession,
    loadSessionCreds,
    clearSession,
    saveRemembered,
    loadRemembered,
    clearRemembered,
    initLoginOverlay,
    wireLazyTabs
  };
})();

// Expliciet op window zetten: een top-level `const` in een gewoon script-tag
// creëert GEEN property op window (enkel var/function declarations doen dat),
// terwijl andere modules (bv. hat-avatar.js in saveToDrive()) bewust via
// `window.DriveAuth` checken of deze module geladen is. Zonder deze regel
// slaat die check altijd aan, ook als DriveAuth prima geladen en bruikbaar is
// (via de gewone scope-lookup werkt `DriveAuth.iets()` toch al overal).
window.DriveAuth = DriveAuth;
