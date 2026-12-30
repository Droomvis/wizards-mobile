// shared/ws-sync.js
//
// Gedeelde WebSocket-sync-helper: het generieke connect/reconnect/backoff/
// send-mechaniek dat vroeger met de hand in arena.html stond (mpConnect/
// mpOpenSocket/mpDisconnect/mpBroadcastState), losgetrokken van de
// speldomeinkennis (wat er precies verzonden/toegepast wordt bij een
// "arena-state"-bericht, seat-claiming, enz.) — zie Road to
// sustainability.txt, Fase 3b.
//
// Bewust NIET gebruikt door council.html's relay-verbinding (dat protocol
// is fundamenteel anders: presence/webrtc-signalering met veel
// berichttypes i.p.v. één simpele state-blob die je bij open meteen
// aanbiedt) — maar wel zo generiek opgezet dat het onderliggende connect/
// reconnect/backoff-stuk daar later voor hergebruikt zou kunnen worden,
// mocht dat de moeite lonen.
//
// Gebruik (zie arena.html voor het volledige voorbeeld):
//   const sync = createWsSync({
//     onStatus(text, cls){ ... },        // UI-statusregel bijwerken
//     onOpen(send){ send({ type: "join", ... }); },  // socket net open
//     onMessage(msg){ ... },             // geparste JSON van de server
//     onClose(){ ... },                  // socket dicht (vóór een evt. reconnect)
//   });
//   sync.connect(url);
//   sync.send({ type: "arena-state", arena });
//   sync.disconnect();
//   sync.isConnected();
//
// Login (2026-12-30): de relay-server kan een toegangsbewijs vragen. De helper haalt dat vóór elke verbinding op bij
// DriveAuth.relayTicket() en stuurt het als allereerste bericht, vóór onOpen. Weigert de server (sluitcode 4401), dan
// wordt het bewaarde bewijs weggegooid en later met een vers bewijs opnieuw geprobeerd.
//
// Reconnect: bij een onbedoelde disconnect (dus niet na een expliciete
// sync.disconnect()) probeert de helper zelf, na reconnectDelayMs (default
// 2000ms), opnieuw te verbinden met dezelfde URL — exact het gedrag dat
// arena.html al had. sync.disconnect() annuleert een eventueel lopende
// reconnect-poging. sync.send() geeft gewoon true/false terug (verstuurd of
// niet) en gooit nooit een fout — de aanroeper hoeft dus niet zelf op
// readyState/verbonden-status te controleren vóór het versturen.

function createWsSync({ onStatus, onOpen, onMessage, onClose, reconnectDelayMs = 2000 } = {}){
  let socket = null;
  let connected = false;
  let intentionalDisconnect = false;
  let reconnectTimer = null;
  let lastUrl = null;
  let attempt = 0; // telt op bij elke (her)verbinding of disconnect: een oudere poging die nog op haar bewijs wacht, vervalt

  function status(text, cls){
    if (onStatus) onStatus(text, cls);
  }

  function send(payload){
    if (!connected || !socket || socket.readyState !== WebSocket.OPEN) return false;
    try { socket.send(JSON.stringify(payload)); return true; }
    catch (e){ return false; }
  }

  function drop(s){ s.droppedByUs = true; try { s.close(); } catch (e){ /* ignore */ } }

  async function openSocket(url){
    lastUrl = url;
    const mine = ++attempt;
    status("Verbinden…", "busy");
    const auth = window.DriveAuth;
    const ticket = auth && auth.relayTicket ? await auth.relayTicket() : null;
    if (mine !== attempt) return;
    let s;
    try { s = new WebSocket(url); }
    catch (e){ status("Ongeldig server-adres.", "err"); return; }
    if (socket) drop(socket); // nooit twee verbindingen naast elkaar
    socket = s;

    s.addEventListener("open", () => {
      if (s !== socket) return;
      connected = true;
      if (ticket) send({ type: "auth", ticket });
      if (onOpen) onOpen(send);
    });

    s.addEventListener("message", (ev) => {
      if (s !== socket) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e){ return; }
      if (onMessage) onMessage(msg);
    });

    s.addEventListener("close", (ev) => {
      if (s !== socket && socket) return; // er loopt al een nieuwere verbinding
      connected = false;
      if (onClose) onClose();
      if (s.droppedByUs) return;
      if (!intentionalDisconnect && ev.code === 4401){
        if (auth && auth.dropRelayTicket) auth.dropRelayTicket();
        status("De server kon je login niet bevestigen — we proberen het opnieuw. Blijft dit staan, log dan opnieuw in.", "err");
        reconnectTimer = setTimeout(() => openSocket(lastUrl), Math.max(reconnectDelayMs, 10000));
      } else if (!intentionalDisconnect){
        status("Verbinding verbroken — opnieuw proberen…", "err");
        reconnectTimer = setTimeout(() => openSocket(lastUrl), reconnectDelayMs);
      }
    });

    s.addEventListener("error", () => {
      if (s !== socket) return;
      status("Verbindingsfout — controleer het server-adres.", "err");
    });
  }

  function connect(url){
    intentionalDisconnect = false;
    if (reconnectTimer){ clearTimeout(reconnectTimer); reconnectTimer = null; }
    openSocket(url);
  }

  function disconnect(){
    intentionalDisconnect = true;
    attempt++;
    if (reconnectTimer){ clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (socket) drop(socket);
    socket = null;
    connected = false;
  }

  function isConnected(){ return connected; }

  return { connect, disconnect, send, isConnected };
}

// ---------- Wat van een andere speler komt, eerst opschonen (2026-12-30) ----------
// Een spelstand, setup-keuze of commando van de ander belandt op tientallen plaatsen in HTML. Zonder controle kon een
// tegenstander met een aangepaste client daar code in smokkelen en zo iemands login stelen. Deze functie maakt een
// schone kopie: tekst blijft tekst (enkel "<" vóór een letter krijgt er een spatie achter, zodat het nooit een HTML-tag
// wordt), tellers zijn altijd getallen, een avatar is altijd een ingebedde afbeelding, en al de rest (id's, zones,
// soorten ...) verliest de tekens die HTML kunnen openbreken. Nieuw veld met vrije tekst? Laat de naam eindigen op Label,
// Name of Text, of zet hem in REMOTE_TEXT.
const REMOTE_TEXT = /^(text|name|label|reason|title|note|sender|decks|condition|op|suppressed|chosenMode)$|(Label|Name|Text|Expr)$/;
const REMOTE_AVATAR = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
function cleanRemoteState(value, key, inCounters, depth){
  depth = depth || 0;
  if (value === null || typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "string"){
    if (key === "avatar") return REMOTE_AVATAR.test(value) ? value : null;
    if (key && REMOTE_TEXT.test(key)) return value.replace(/<(?=[a-z\/!?])/gi, "< ");
    if (inCounters) return Number(value) || 0;
    return value.replace(/[<>"'&`]/g, "");
  }
  if (typeof value !== "object" || depth > 60) return null;
  if (Array.isArray(value)) return value.map(v => cleanRemoteState(v, key, inCounters, depth + 1));
  const out = {};
  Object.keys(value).forEach(k => {
    const safe = k.replace(/[<>"'&`]/g, "");
    if (safe === "__proto__" || safe === "constructor" || safe === "prototype") return;
    out[safe] = cleanRemoteState(value[k], safe, inCounters || k === "counters", depth + 1);
  });
  return out;
}

if (typeof window !== "undefined"){
  window.createWsSync = createWsSync;
  window.cleanRemoteState = cleanRemoteState;
}
