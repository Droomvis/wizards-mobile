/* =========================================================================
   sw-mobile.js — service worker, enkel voor Wizards_Mobile.html.
   Cachet de "app shell" (dit bestand + de gedeelde shared/*-bestanden) zodat
   de app ook zonder netwerk opent (bv. in een tunnel op de trein). Kaarten
   zelf blijven altijd in localStorage staan (zie autosave() in de app) —
   dit bestand cachet enkel de code/stijlen, geen data.

   Drive-sync (opslaan/laden/samenvoegen) heeft uiteraard wél internet nodig;
   die acties falen dan gewoon met de bestaande "Kon niet verbinden"-melding
   in de app, zonder de rest van de app te breken.

   Cache-versie ophogen (CACHE_NAME) na een wijziging aan één van de
   gecachete bestanden, anders blijft een oude versie hangen bij offline gebruik.
   ========================================================================= */

const CACHE_NAME = "wizards-mobile-shell-v27"; // v27 (2026-12-06): publicatie via publiceer.ps1. // v26 (2026-12-06): publicatie via publiceer.ps1. // v25 (2026-12-05): publicatie via publiceer.ps1. // v24 (2026-12-05): publicatie via publiceer.ps1. // v23 (2026-12-05): publicatie via publiceer.ps1. // v22 (2026-12-05): big bang hiaten 6/4/3/7/2 (card-data.js, game-mechanics.js, game-engine.js). // v21 (2026-12-05): Newt verliest effecten, Manifestation-doelwit bij casten, vette stats (game-mechanics.js, game-engine.js). // v20 (2026-12-05): Hiaat 8d tijdelijk wijzigen (card-data.js, game-mechanics.js, game-engine.js). // v19 (2026-12-05): kostverlaging: spell = elke speelbare kaart, vervalt einde beurt (game-mechanics.js, game-engine.js). // v18 (2026-12-05): Hiaat 8c kostverlaging ReduceCost (card-data.js, game-mechanics.js, game-engine.js). // v17 (2026-12-05): Consult "Wie kiest" + triggeringPlayer (card-data.js, game-engine.js). // v16 (2026-12-05): PreventDamage op kaarten, preventType/preventAll, als ability (card-data.js, game-mechanics.js, game-engine.js). // v15 (2026-12-05): Hiaat 8b eenmalig, PreventDamage (card-data.js, game-engine.js). // v14 (2026-12-05): Hiaat 8a duur, LoseSpite, BecomeStatus (card-data.js, game-engine.js). // v13 (2026-12-05): Hiaat 3 speler-gebeurtenissen (card-data.js, game-mechanics.js, game-engine.js). // v12 (2026-12-05): Stap 7b OnCardPlayed + playedBy (card-data.js, game-engine.js). // v11 (2026-12-05): Stap 7a doelwit-filters (card-data.js EXPR_SUPPORT.targetFilter, game-mechanics.js, game-engine.js). // v10 (2026-12-05): schild vangt Wizard-schade op (game-mechanics.js, game-engine.js). // v9 (2026-12-04): prepareCardImage in card-render.js (uploads verkleinen); afbeeldingen als images/<id>.jpg. // v8 (2026-12-04): EXPR_SUPPORT.whenExpr = true in card-data.js (voorwaarden worden toegepast, Stap 6). // v7 (2026-12-04): EXPR_SUPPORT in card-data.js (valueExpr wordt toegepast, Stap 5). // v6 (2026-12-04): card-data.js met de expressietaal (EXPR_*, exprIssues, describeExpr, valueExpr/whenExpr/targetFilter). // v5 (2026-12-02): card-data.js laat onbekende effect-velden door (normalizeEffect). // v4 (2026-11-30): network-first, zodat oude gecachete shared/*.js de andere pagina's (arena) niet meer kapotmaken
// (v3-oud:) // v3 (2026-11-24): effecten-editor met schildtype/tellerkleur/Burden en ⚠; card-data.js (EFFECT_SUPPORT) gewijzigd
const SHELL_FILES = [
  "./Wizards_Mobile.html",
  "./manifest.webmanifest",
  "./icons/icon.svg",
  "./shared/card-data.js",
  "./shared/card-render.js",
  "./shared/card-filters.js",
  "./shared/hat-avatar.js",
  "./shared/drive-auth.js",
  "./shared/card-render.css",
  "./shared/hat-avatar.css",
  "./shared/login-overlay.css"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_FILES))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Cache-first voor de app-shell bestanden zelf; voor alles anders (bv. de
// Drive Apps Script-call) gewoon naar het netwerk, zonder te cachen — dat is
// live data en hoort niet offline "oud" geserveerd te worden.
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const isShellFile = SHELL_FILES.some((f) => req.url.endsWith(f.replace("./", "")));
  if (!isShellFile) return;

  // Network-first: altijd de verse versie als er netwerk is (de cache is enkel
  // een offline-vangnet). Cache-first liet oude shared/*.js hangen, ook voor
  // pagina's die dezelfde bestanden uit dezelfde origin gebruiken (arena, index).
  event.respondWith(
    fetch(req).then((res) => {
      if (res && res.ok){
        const clone = res.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
