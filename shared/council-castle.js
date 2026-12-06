/* =========================================================================
   council-castle.js — de plattegrond van het Huis der Wizards (ROADMAP 3.7 fase D, eerste poging, 2026-12-06).
   Geïnspireerd op Castles of Mad King Ludwig: kamers in allerlei vormen, rijk aangekleed en een beetje krankzinnig.
   Dit bestand tekent enkel de VASTE kunst (vloeren, muren, meubels, tierlantijntjes) als één SVG-string en geeft de
   coördinaten van alles wat de council er dynamisch bovenop legt (stoelen, tafelmidden, portretten, spiegel, raaf).
   Geen toestand, geen DOM: council.html beslist wat er gebeurt.

   Klikbare voorwerpen dragen class "prop" en data-act: bookshelf (bibliotheek), lectern (ledenzaal), guestbook (wie is
   waar), raven (de raaf), mirror (hoed-editor). Enkel de kamerlabels zijn tekst ("show, don't tell"). De boekenstapel is een <a> naar de gedeelde Drive-map.
   ========================================================================= */
const CASTLE = (function () {
  "use strict";
  const W = 2400, H = 1560;
  const DRIVE_URL = "https://drive.google.com/drive/folders/14FnbhHbL9L1AjpOSwn9rqIxyLI7ESlGQ?usp=sharing";

  // Kamers: kader om naartoe te zoomen (x, y, w, h).
  const ROOMS = {
    hal:         { box: [900, 980, 620, 480],  name: "Grote Hal" },
    tafel:       { box: [740, 300, 940, 680],  name: "Vergaderzaal" },
    bibliotheek: { box: [80, 300, 680, 680],   name: "Bibliotheek" },
    ledenzaal:   { box: [280, 1050, 640, 320], name: "Portrettengalerij" },
    vestiaire:   { box: [1540, 1000, 460, 450], name: "Vestiaire" },
    patio:       { box: [1700, 280, 640, 680], name: "Patio" }
  };

  const TABLE = { cx: 1210, cy: 640, rx: 270, ry: 150 };
  const ellipse = (cx, cy, rx, ry, n, off) => Array.from({ length: n }, (_, i) => {
    const a = (off || 0) + i * 2 * Math.PI / n; return [Math.round(cx + rx * Math.cos(a)), Math.round(cy + ry * Math.sin(a))];
  });
  const SEATS = {
    tafel: ellipse(TABLE.cx, TABLE.cy, 345, 228, 8, 0),
    bibliotheek: [[330, 555], [510, 555], [510, 725], [330, 725]],
    patio: [[2170, 620], [2020, 770], [1870, 620], [2020, 470]]
  };
  // Portretten in de galerij: bovenste rij, dan onderste rij.
  const PORTRAITS = Array.from({ length: 14 }, (_, i) => i < 7 ? [345 + i * 82, 1092] : [345 + (i - 7) * 82, 1262]);
  const MIRROR = { cx: 1770, cy: 1112, rx: 46, ry: 60 };
  const RAVEN = { x: 1440, y: 1060 };

  // ---- kleine helpers ----
  let seed = 7;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const pick = arr => arr[Math.floor(rnd() * arr.length)];
  const f1 = v => Math.round(v * 10) / 10;
  const SPINES = ["#6b2a2a", "#2f4f6b", "#b8933a", "#3f6b4a", "#5b4b8a", "#9c3b4f", "#6b5636", "#2a2338", "#7a5a2a", "#8c2f2f"];
  const txt = (x, y, s, size, cls, extra) => `<text x="${x}" y="${y}" class="${cls || "lbl"}" font-size="${size}"${extra || ""}>${s}</text>`;

  // Boeken langs een muursegment, naar binnen gericht (centrum c).
  function shelf(ax, ay, bx, by, cx, cy, depth) {
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L;
    let nx = -uy, ny = ux;
    if ((cx - (ax + bx) / 2) * nx + (cy - (ay + by) / 2) * ny < 0) { nx = -nx; ny = -ny; }
    let out = `<path d="M${f1(ax)} ${f1(ay)} L${f1(bx)} ${f1(by)} L${f1(bx + nx * (depth + 6))} ${f1(by + ny * (depth + 6))} L${f1(ax + nx * (depth + 6))} ${f1(ay + ny * (depth + 6))}Z" fill="#3d2814" stroke="#20130a" stroke-width="3"/>`;
    let t = 14;
    while (t < L - 18) {
      const w = 7 + rnd() * 8, d = depth * (0.72 + rnd() * 0.28);
      const p = (s, k) => `${f1(ax + ux * s + nx * k)} ${f1(ay + uy * s + ny * k)}`;
      out += `<path d="M${p(t, 3)} L${p(t + w, 3)} L${p(t + w, d)} L${p(t, d)}Z" fill="${pick(SPINES)}"/>`;
      if (rnd() < 0.18) out += `<path d="M${p(t + 1, d * 0.45)} L${p(t + w - 1, d * 0.45)}" stroke="#e2c583" stroke-width="1.2" opacity=".8"/>`;
      t += w + 1.5 + (rnd() < 0.06 ? 14 : 0);
    }
    return out;
  }
  const octagon = (cx, cy, r) => Array.from({ length: 8 }, (_, i) => { const a = Math.PI / 8 + i * Math.PI / 4; return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  const poly = pts => pts.map(p => f1(p[0]) + " " + f1(p[1])).join(" ");
  function wallRect(x, y, w, h, fill) {
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${fill}" stroke="#2b1d12" stroke-width="18"/>` +
      `<rect x="${x + 12}" y="${y + 12}" width="${w - 24}" height="${h - 24}" rx="3" fill="none" stroke="#c9a24b" stroke-width="2" opacity=".45"/>`;
  }
  const door = (x, y, w, h, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
  const candle = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s || 1})"><circle r="9" fill="url(#gGlow)"/><rect x="-2.5" y="-2" width="5" height="9" fill="#efe6d1"/><path d="M0 -10 Q3 -5 0 -2 Q-3 -5 0 -10Z" fill="#f3b545"/></g>`;
  const chandelier = (x, y, r) => `<g transform="translate(${x} ${y})"><circle r="${r * 1.7}" fill="url(#gGlow)" opacity=".55"/><circle r="${r}" fill="none" stroke="#c9a24b" stroke-width="4"/><circle r="${r * 0.55}" fill="none" stroke="#e2c583" stroke-width="2.5"/>` +
    Array.from({ length: 8 }, (_, i) => { const a = i * Math.PI / 4; return candle(f1(r * Math.cos(a)), f1(r * Math.sin(a)), 0.8); }).join("") + `<circle r="6" fill="#e2c583"/></g>`;
  const banner = (x, y, w, s) => `<g transform="translate(${x} ${y})"><path d="M${-w / 2 - 22} 6 L${-w / 2} -14 L${w / 2} -14 L${w / 2 + 22} 6 L${w / 2} 26 L${-w / 2} 26Z" fill="#efe6d1" stroke="#8f7d4f" stroke-width="2.5"/>` +
    `<path d="M${-w / 2} -14 L${-w / 2 + 10} 6 L${-w / 2} 26 M${w / 2} -14 L${w / 2 - 10} 6 L${w / 2} 26" fill="none" stroke="#8f7d4f" stroke-width="1.5"/>${txt(0, 13, s, 22, "ttl")}</g>`;
  const plaque = (x, y, s) => { const w = s.length * 7.4 + 22; return `<g><rect x="${f1(x - w / 2)}" y="${y - 15}" width="${f1(w)}" height="22" rx="4" fill="#efe6d1" stroke="#8f7d4f" stroke-width="1.5"/><text x="${x}" y="${y}" class="note dark" font-size="14">${s}</text></g>`; };
  const note = (x, y, s, rot) => `<text x="${x}" y="${y}" class="note" font-size="15"${rot ? ` transform="rotate(${rot} ${x} ${y})"` : ""}>${s}</text>`;
  const hatCone = (x, y, s, hue) => `<g transform="translate(${x} ${y}) scale(${s})"><ellipse cx="0" cy="10" rx="20" ry="7" fill="hsl(${hue} 45% 28%)" stroke="#15121c" stroke-width="2"/><path d="M-12 9 Q-3 -10 4 -34 Q6 -12 12 9Z" fill="hsl(${hue} 50% 38%)" stroke="#15121c" stroke-width="2"/><circle cx="4" cy="-34" r="2.5" fill="#e2c583"/></g>`;
  const tree = (x, y, r) => `<g transform="translate(${x} ${y})"><circle r="${r + 5}" fill="#0f1a11" opacity=".55" transform="translate(6 8)"/><circle r="${r}" fill="#2f4a33" stroke="#1d2e20" stroke-width="3"/><circle r="${r * 0.55}" cx="${-r * 0.25}" cy="${-r * 0.25}" fill="#4f7a52"/></g>`;
  const throne = (x, y, ang) => `<g transform="translate(${x} ${y}) rotate(${ang})"><rect x="-26" y="-24" width="40" height="48" rx="9" fill="url(#gVelvet)" stroke="#1c0a0f" stroke-width="3"/><path d="M14 -30 Q34 -20 30 0 Q34 20 14 30Z" fill="#c9a24b" stroke="#6b4a12" stroke-width="2.5"/><circle cx="31" cy="0" r="5" fill="#e2c583"/></g>`;

  function build() {
    seed = 7;
    let s = "";
    // ---- defs ----
    s += `<defs>
      <pattern id="pLawn" width="46" height="46" patternUnits="userSpaceOnUse"><rect width="46" height="46" fill="#18241a"/><path d="M8 12 l3 -6 l3 6 M30 34 l3 -6 l3 6" stroke="#22341f" stroke-width="2" fill="none"/></pattern>
      <pattern id="pMarble" width="80" height="80" patternUnits="userSpaceOnUse"><rect width="80" height="80" fill="#e9e1cf"/><rect width="40" height="40" fill="#2a2433"/><rect x="40" y="40" width="40" height="40" fill="#2a2433"/><path d="M4 70 Q20 60 34 66 M46 10 Q60 22 76 14" stroke="#b8ac95" stroke-width="1" fill="none" opacity=".6"/></pattern>
      <pattern id="pHerring" width="56" height="56" patternUnits="userSpaceOnUse"><rect width="56" height="56" fill="#6b4423"/><path d="M0 14 L14 0 M0 42 L42 0 M14 56 L56 14 M42 56 L56 42 M14 0 L56 42 M0 14 L42 56" stroke="#4e3017" stroke-width="2.5"/></pattern>
      <pattern id="pGreen" width="60" height="60" patternUnits="userSpaceOnUse"><rect width="60" height="60" fill="#1f3a2c"/><path d="M30 18 L33 27 L42 27 L35 33 L38 42 L30 36 L22 42 L25 33 L18 27 L27 27Z" fill="#2c4f3c"/></pattern>
      <pattern id="pParquet" width="48" height="48" patternUnits="userSpaceOnUse"><rect width="48" height="48" fill="#5c3a20"/><rect width="24" height="24" fill="#6b4728"/><rect x="24" y="24" width="24" height="24" fill="#6b4728"/></pattern>
      <pattern id="pTiles" width="50" height="50" patternUnits="userSpaceOnUse"><rect width="50" height="50" fill="#3a2a4a"/><path d="M25 3 L47 25 L25 47 L3 25Z" fill="#46335a" stroke="#2a1d37" stroke-width="2"/></pattern>
      <pattern id="pGravel" width="22" height="22" patternUnits="userSpaceOnUse"><rect width="22" height="22" fill="#8a7f6b"/><circle cx="5" cy="6" r="2" fill="#a39a85"/><circle cx="15" cy="15" r="2.5" fill="#766b58"/></pattern>
      <pattern id="pGrass" width="40" height="40" patternUnits="userSpaceOnUse"><rect width="40" height="40" fill="#2e4a2c"/><path d="M6 30 l2 -6 l2 6 M24 14 l2 -6 l2 6" stroke="#3d5f3a" stroke-width="2" fill="none"/></pattern>
      <pattern id="pStone" width="70" height="40" patternUnits="userSpaceOnUse"><rect width="70" height="40" fill="#4a4250"/><path d="M0 20 H70 M35 0 V20 M0 20 V40 M70 20 V40" stroke="#38313e" stroke-width="2"/></pattern>
      <linearGradient id="gWood" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8a5a34"/><stop offset=".55" stop-color="#6b4423"/><stop offset="1" stop-color="#482c17"/></linearGradient>
      <linearGradient id="gGold" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3dc9a"/><stop offset=".5" stop-color="#c9a24b"/><stop offset="1" stop-color="#7a5a1a"/></linearGradient>
      <linearGradient id="gVelvet" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8a2f42"/><stop offset="1" stop-color="#43141f"/></linearGradient>
      <radialGradient id="gGlow"><stop offset="0" stop-color="#ffd27a" stop-opacity=".75"/><stop offset="1" stop-color="#ffd27a" stop-opacity="0"/></radialGradient>
      <radialGradient id="gWater" cx=".4" cy=".35"><stop offset="0" stop-color="#7fb7d6"/><stop offset="1" stop-color="#2f5f7f"/></radialGradient>
      <radialGradient id="gMirror" cx=".4" cy=".3"><stop offset="0" stop-color="#4a4062"/><stop offset="1" stop-color="#15121c"/></radialGradient>
      <radialGradient id="gRug" cx=".5" cy=".5"><stop offset="0" stop-color="#7a2a3a"/><stop offset="1" stop-color="#4a1420"/></radialGradient>
      <filter id="fShadow" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="10" flood-color="#000" flood-opacity=".55"/></filter>
    </defs>`;

    // ---- tuin ----
    s += `<rect width="${W}" height="${H}" fill="url(#pLawn)"/>`;
    s += `<path d="M1210 1560 L1210 1440" stroke="url(#pGravel)" stroke-width="120"/><rect x="1150" y="1440" width="120" height="120" fill="url(#pGravel)"/>`;
    [[60, 1080, 40], [120, 1420, 52], [600, 1460, 44], [760, 1420, 30], [1640, 1500, 46], [2340, 1430, 38], [2350, 160, 50], [1580, 120, 34], [80, 120, 30], [700, 120, 42], [2360, 1000, 36]]
      .forEach(([x, y, r]) => { s += tree(x, y, r); });
    // windroos
    s += `<g transform="translate(2230 1450)"><circle r="62" fill="#efe6d1" stroke="#8f7d4f" stroke-width="3" opacity=".92"/><path d="M0 -54 L10 0 L0 54 L-10 0Z" fill="#9c3b4f"/><path d="M-54 0 L0 -10 L54 0 L0 10Z" fill="#2c2318"/></g>`;

    // ---- gangen (onder de kamers) ----
    s += door(1160, 930, 100, 100, "url(#pHerring)");     // banketzaal ↔ hal
    s += door(880, 1170, 70, 90, "url(#pParquet)");       // galerij ↔ hal
    s += door(1500, 1185, 80, 80, "url(#pMarble)");       // hal ↔ vestiaire
    s += door(700, 600, 80, 80, "url(#pHerring)");        // bibliotheek ↔ banketzaal
    s += door(370, 930, 90, 150, "url(#pParquet)");       // bibliotheek ↔ galerij
    s += door(1650, 590, 80, 90, "url(#pHerring)");       // banketzaal ↔ patio
    s += door(1960, 1190, 60, 70, "url(#pTiles)");        // vestiaire ↔ uitgestelde beslissingen

    // ---- Vergaderzaal (vergadertafel) ----
    s += `<g filter="url(#fShadow)">${wallRect(760, 330, 900, 620, "url(#pHerring)")}</g>`;
    s += `<rect x="830" y="455" width="760" height="370" rx="30" fill="url(#gRug)" stroke="#c9a24b" stroke-width="5"/><rect x="852" y="477" width="716" height="326" rx="22" fill="none" stroke="#e2c583" stroke-width="2" stroke-dasharray="3 9"/>`;
    // haard met vlammen + spiegel-in-spiegel portret
    s += `<g transform="translate(1210 352)"><rect x="-90" y="-8" width="180" height="46" fill="#4a4250" stroke="#20130a" stroke-width="4"/><rect x="-60" y="4" width="120" height="30" fill="#15121c"/><path d="M-40 34 Q-30 8 -18 30 Q-8 2 4 30 Q16 0 26 30 Q36 10 42 34Z" fill="#f08a3a"/><path d="M-22 34 Q-10 16 0 32 Q12 14 22 34Z" fill="#ffd27a"/></g>`;
    s += `<g transform="translate(940 360)"><rect x="-38" y="-14" width="76" height="40" fill="url(#gGold)" stroke="#6b4a12" stroke-width="2"/><rect x="-30" y="-8" width="60" height="28" fill="#2a2338"/><rect x="-18" y="-3" width="36" height="20" fill="url(#gGold)"/><rect x="-12" y="0" width="24" height="14" fill="#2a2338"/><rect x="-6" y="3" width="12" height="8" fill="url(#gGold)"/></g>`;
    s += `<g transform="translate(1480 360)"><rect x="-26" y="-14" width="52" height="34" rx="4" fill="#2f4f6b" stroke="#c9a24b" stroke-width="3"/>${hatCone(0, 4, 0.55, 280)}</g>`;
    // tafel
    s += `<ellipse cx="${TABLE.cx}" cy="${TABLE.cy + 14}" rx="${TABLE.rx + 8}" ry="${TABLE.ry + 8}" fill="#000" opacity=".35"/>`;
    SEATS.tafel.forEach(([x, y]) => { s += throne(x, y, Math.round(Math.atan2(y - TABLE.cy, x - TABLE.cx) * 180 / Math.PI)); });
    s += `<ellipse cx="${TABLE.cx}" cy="${TABLE.cy}" rx="${TABLE.rx}" ry="${TABLE.ry}" fill="url(#gWood)" stroke="#c9a24b" stroke-width="7"/><ellipse cx="${TABLE.cx}" cy="${TABLE.cy}" rx="${TABLE.rx - 22}" ry="${TABLE.ry - 18}" fill="none" stroke="#2e1c0d" stroke-width="2" opacity=".5"/>`;
    s += candle(TABLE.cx - 215, TABLE.cy, 1.5) + candle(TABLE.cx + 215, TABLE.cy, 1.5) + candle(TABLE.cx - 140, TABLE.cy - 95, 1.1) + candle(TABLE.cx + 140, TABLE.cy + 95, 1.1);
    s += chandelier(TABLE.cx, TABLE.cy, 30);
    s += banner(1210, 318, 210, "Vergaderzaal");

    // ---- Patio ----
    s += `<g filter="url(#fShadow)">${wallRect(1720, 300, 600, 640, "url(#pGrass)")}</g>`;
    s += `<path d="M1740 620 H2300 M2020 320 V920" stroke="url(#pGravel)" stroke-width="70"/>`;
    s += `<circle cx="2020" cy="620" r="150" fill="url(#pGravel)"/>`;
    // hagen
    [[1760, 340, 200, 26], [2080, 340, 200, 26], [1760, 874, 200, 26], [2080, 874, 200, 26], [1760, 340, 26, 200], [2254, 340, 26, 200], [1760, 700, 26, 200], [2254, 700, 26, 200]]
      .forEach(([x, y, w, h]) => { s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="#264227" stroke="#16281a" stroke-width="3"/>`; });
    // rozen, vijver met kikker-fontein, zonnewijzer, lantaarns
    [[1820, 420], [1860, 400], [2200, 830], [2170, 860], [1830, 820]].forEach(([x, y]) => { s += `<circle cx="${x}" cy="${y}" r="13" fill="#2e4a2c"/><circle cx="${x}" cy="${y}" r="6" fill="#b8344a"/>`; });
    s += `<g transform="translate(2180 430)"><circle r="58" fill="url(#gWater)" stroke="#6d665a" stroke-width="9"/><ellipse cx="-20" cy="18" rx="12" ry="7" fill="#4f7a52"/><ellipse cx="24" cy="-16" rx="10" ry="6" fill="#4f7a52"/><circle r="14" fill="#5b8a3a" stroke="#2e4a1c" stroke-width="2"/><circle cx="-5" cy="-6" r="3.5" fill="#e2c583"/><circle cx="5" cy="-6" r="3.5" fill="#e2c583"/><path d="M0 -14 Q-10 -40 -24 -30 M0 -14 Q10 -42 24 -30" stroke="#9fd0ea" stroke-width="3" fill="none"/></g>`;
    s += `<g transform="translate(1860 790)"><circle r="24" fill="#a39a8a" stroke="#4a443b" stroke-width="3"/><path d="M0 0 L0 -20 M0 0 L14 8" stroke="#2c2318" stroke-width="3"/></g>`;
    s += `<circle cx="2020" cy="620" r="72" fill="#a39a8a" stroke="#4a443b" stroke-width="6"/><circle cx="2020" cy="620" r="28" fill="none" stroke="#4a443b" stroke-width="2" opacity=".6"/>`;
    SEATS.patio.forEach(([x, y]) => { s += `<g transform="translate(${x} ${y}) rotate(${Math.round(Math.atan2(y - 620, x - 2020) * 180 / Math.PI)})"><rect x="-22" y="-20" width="34" height="40" rx="6" fill="#6d665a" stroke="#2c2318" stroke-width="3"/><rect x="10" y="-24" width="12" height="48" rx="4" fill="#4a443b"/></g>`; });
    s += candle(1760, 610, 1.4) + candle(2280, 630, 1.4);
    s += banner(2020, 288, 120, "Patio");

    // ---- Bibliotheek (achthoek) ----
    const oc = octagon(420, 640, 330), oi = octagon(420, 640, 312);
    s += `<g filter="url(#fShadow)"><polygon points="${poly(oc)}" fill="url(#pGreen)" stroke="#2b1d12" stroke-width="18"/></g>`;
    let shelves = "";
    // muren 0..7 (0 = rechtsonder → onder); deur naar de banketzaal (muur 7, rechts) en naar de galerij (muur 1, onder) blijven vrij
    [2, 3, 4, 5, 6].forEach(i => { const a = oi[i], b = oi[(i + 1) % 8]; shelves += shelf(a[0], a[1], b[0], b[1], 420, 640, 44); });
    s += `<g class="prop" data-act="bookshelf" role="button" tabindex="0" aria-label="Boekenrek: spelregels, roadmap en archief"><title>Het boekenrek — spelregels, roadmap en het archief van de tafel</title>${shelves}</g>`;
    s += `<circle cx="420" cy="640" r="150" fill="url(#gRug)" stroke="#b8933a" stroke-width="4" stroke-dasharray="2 10"/>`;
    SEATS.bibliotheek.forEach(([x, y]) => { s += `<g transform="translate(${x} ${y}) rotate(${Math.round(Math.atan2(y - 640, x - 420) * 180 / Math.PI)})"><rect x="-30" y="-28" width="48" height="56" rx="13" fill="url(#gVelvet)" stroke="#1c0a0f" stroke-width="3"/><rect x="12" y="-32" width="18" height="64" rx="8" fill="#5a1d2a" stroke="#1c0a0f" stroke-width="3"/></g>`; });
    s += `<circle cx="420" cy="640" r="62" fill="url(#gWood)" stroke="#20130a" stroke-width="5"/><rect x="398" y="626" width="40" height="26" rx="2" fill="#efe6d1" transform="rotate(-12 418 639)"/>` + candle(448, 618, 1.2);
    // ladder en wereldbol
    s += `<g transform="translate(205 520) rotate(-35)"><path d="M0 0 V110 M22 0 V110" stroke="#8a5a34" stroke-width="5"/>${[14, 36, 58, 80, 102].map(y => `<path d="M0 ${y} H22" stroke="#8a5a34" stroke-width="4"/>`).join("")}</g>`;
    s += `<g transform="translate(600 820)"><circle r="30" fill="#2f6f8f" stroke="url(#gGold)" stroke-width="5"/><path d="M-14 -16 Q-2 -6 -12 6 Q2 12 4 24 M8 -24 Q20 -10 12 2" stroke="#3f6b4a" stroke-width="7" fill="none"/></g>`;
    // boekenstapel = de gedeelde Drive-map
    s += `<a href="${DRIVE_URL}" target="_blank" rel="noopener noreferrer" class="prop" data-act="grimoires" aria-label="Gedeelde Grimoires: de gedeelde Drive-map, opent in een nieuw tabblad"><title>Gedeelde Grimoires — de gedeelde Drive-map (opent in een nieuw tabblad)</title>
      <g transform="translate(250 840) rotate(-8)"><rect x="-44" y="10" width="88" height="20" rx="3" fill="#3d2c10" stroke="#c9a24b" stroke-width="2"/><rect x="-38" y="-10" width="80" height="20" rx="3" fill="#442038" stroke="#c9a24b" stroke-width="2" transform="rotate(6)"/><rect x="-40" y="-30" width="76" height="20" rx="3" fill="#2a2338" stroke="#8f7fae" stroke-width="2" transform="rotate(-5)"/><rect x="-30" y="-50" width="64" height="20" rx="3" fill="#2f4f6b" stroke="#c9a24b" stroke-width="2" transform="rotate(9)"/>
      <circle cx="2" cy="-64" r="14" fill="#191423" stroke="#c9a24b" stroke-width="2"/><path d="M-7 -64 Q2 -71 11 -64 Q2 -57 -7 -64Z" fill="none" stroke="#e2c583" stroke-width="1.6"/><circle cx="2" cy="-64" r="3" fill="#e2c583"/></g>
      </a>`;
    s += banner(420, 318, 150, "Bibliotheek");

    // ---- Portrettengalerij (ledenzaal) ----
    s += `<g filter="url(#fShadow)">${wallRect(300, 1080, 600, 270, "url(#pParquet)")}</g>`;
    s += `<rect x="330" y="1186" width="540" height="58" fill="#4a1420" stroke="#c9a24b" stroke-width="3"/><path d="M340 1215 H860" stroke="#e2c583" stroke-width="1.5" stroke-dasharray="6 8"/>`;
    // borstbeelden
    [[330, 1215], [870, 1215]].forEach(([x, y]) => { s += `<g transform="translate(${x} ${y})"><rect x="-16" y="-10" width="32" height="26" fill="#a39a8a" stroke="#4a443b" stroke-width="2"/><circle cy="-20" r="13" fill="#d8d0c0" stroke="#4a443b" stroke-width="2"/>${hatCone(0, -34, 0.5, 40)}</g>`; });
    // lessenaar met het ledenregister
    s += `<g class="prop" data-act="lectern" role="button" tabindex="0" aria-label="Het ledenregister: de ledenzaal"><title>Het ledenregister — leden, rollen en beheer</title>
      <g transform="translate(600 1215)"><rect x="-10" y="6" width="20" height="30" fill="#5c3a20"/><path d="M-46 -24 L46 -24 L38 10 L-38 10Z" fill="url(#gWood)" stroke="#20130a" stroke-width="3"/><path d="M-36 -20 Q-18 -28 0 -20 Q18 -28 36 -20 L32 4 Q16 -2 0 4 Q-16 -2 -32 4Z" fill="#efe6d1" stroke="#8f7d4f" stroke-width="2"/><path d="M0 -20 V4" stroke="#8f7d4f" stroke-width="1.5"/><path d="M-26 -12 H-8 M-26 -6 H-10 M8 -12 H26 M8 -6 H24" stroke="#6b5a3c" stroke-width="1.5"/><path d="M24 -26 Q40 -54 52 -60" stroke="#efe6d1" stroke-width="3" fill="none"/></g></g>`;
    s += banner(600, 1060, 230, "Portrettengalerij");

    // ---- Grote Hal ----
    s += `<g filter="url(#fShadow)">${wallRect(930, 1010, 560, 420, "url(#pMarble)")}</g>`;
    s += `<rect x="1170" y="1020" width="80" height="400" fill="#7a1f2e" stroke="#c9a24b" stroke-width="3"/>`;
    s += chandelier(1210, 1220, 40);
    // standbeeld van de stichter
    s += `<g transform="translate(1010 1095)"><rect x="-36" y="-10" width="72" height="56" fill="#a39a8a" stroke="#4a443b" stroke-width="3"/><circle cy="-30" r="24" fill="#d8d0c0" stroke="#4a443b" stroke-width="3"/>${hatCone(0, -52, 0.95, 40)}</g>` ;
    // de raaf op zijn stok
    s += `<g class="prop" data-act="raven" role="button" tabindex="0" aria-label="De raaf: wat er laatst live ging"><title>De raaf — de laatste vijf berichten van GitHub</title>
      <g transform="translate(${RAVEN.x} ${RAVEN.y})"><path d="M-40 34 H40" stroke="#6b4423" stroke-width="7" stroke-linecap="round"/><path d="M0 34 V80" stroke="#6b4423" stroke-width="7"/><ellipse cy="80" rx="22" ry="6" fill="#4a3018"/>
      <path d="M-24 30 Q-30 4 -8 -6 Q4 -24 18 -16 L30 -16 L20 -8 Q26 10 8 26 L14 34 L-4 34 Z" fill="#15121c" stroke="#3a3150" stroke-width="2"/><circle cx="16" cy="-12" r="3" fill="#e2c583"/><path d="M-22 26 L-40 40 L-18 32Z" fill="#15121c"/></g></g>`;
    // gastenboek
    s += `<g class="prop" data-act="guestbook" role="button" tabindex="0" aria-label="Het gastenboek: wie is waar"><title>Het gastenboek — wie is er in het huis, en waar</title>
      <g transform="translate(1020 1350)"><rect x="-8" y="4" width="16" height="24" fill="#5c3a20"/><rect x="-36" y="-22" width="72" height="28" rx="3" fill="url(#gWood)" stroke="#20130a" stroke-width="3"/><path d="M-30 -18 Q-15 -24 0 -18 Q15 -24 30 -18 L28 2 Q14 -3 0 2 Q-14 -3 -28 2Z" fill="#efe6d1" stroke="#8f7d4f" stroke-width="2"/><path d="M14 -10 L34 -36" stroke="#2c2318" stroke-width="2.5"/><path d="M34 -36 Q40 -44 46 -40 Q40 -34 34 -36Z" fill="#efe6d1"/></g></g>`;
    s += banner(1210, 1455, 170, "Grote Hal");

    // ---- Vestiaire (ronde toren) ----
    s += `<g filter="url(#fShadow)"><circle cx="1770" cy="1225" r="200" fill="url(#pTiles)" stroke="#2b1d12" stroke-width="18"/><circle cx="1770" cy="1225" r="186" fill="none" stroke="#c9a24b" stroke-width="2" opacity=".45"/></g>`;
    // kapstokken met hoeden
    [[1650, 1250, 200], [1660, 1330, 20], [1890, 1260, 330], [1870, 1340, 120], [1770, 1370, 60]].forEach(([x, y, h]) => { s += `<circle cx="${x}" cy="${y + 12}" r="16" fill="#3d2814" stroke="#20130a" stroke-width="2"/>${hatCone(x, y, 0.85, h)}`; });
    s += `<rect x="1905" y="1150" width="40" height="80" rx="4" fill="url(#gWood)" stroke="#20130a" stroke-width="3"/><circle cx="1915" cy="1190" r="3" fill="#e2c583"/>`;
    // de spiegel (dynamisch: je eigen hoed verschijnt erin)
    s += `<g class="prop" data-act="mirror" role="button" tabindex="0" aria-label="De spiegel: pas je hoed aan"><title>De spiegel — pas je hoed aan</title>
      <ellipse cx="${MIRROR.cx}" cy="${MIRROR.cy}" rx="${MIRROR.rx + 12}" ry="${MIRROR.ry + 12}" fill="url(#gGold)" stroke="#6b4a12" stroke-width="3"/>
      <ellipse cx="${MIRROR.cx}" cy="${MIRROR.cy}" rx="${MIRROR.rx}" ry="${MIRROR.ry}" fill="url(#gMirror)"/>
      <circle cx="${MIRROR.cx}" cy="${MIRROR.cy - MIRROR.ry - 14}" r="9" fill="url(#gGold)"/></g>`;
    s += banner(1770, 1015, 140, "Vestiaire");

    // ---- Kamer der Uitgestelde Beslissingen (versiering) ----
    s += `<g filter="url(#fShadow)">${wallRect(2000, 1110, 300, 230, "url(#pStone)")}</g>`;
    s += `<g><circle cx="2150" cy="1190" r="38" fill="#efe6d1" stroke="url(#gGold)" stroke-width="6"/>${Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6; return `<circle cx="${f1(2150 + 29 * Math.cos(a))}" cy="${f1(1190 + 29 * Math.sin(a))}" r="2.5" fill="#2c2318"/>`; }).join("")}</g>`;
    s += `<rect x="2060" y="1250" width="180" height="50" rx="4" fill="url(#gWood)" stroke="#20130a" stroke-width="3"/>${[0, 1, 2, 3].map(i => `<rect x="${2075 + i * 6}" y="${1236 - i * 7}" width="60" height="40" fill="#efe6d1" stroke="#b8ac95" transform="rotate(${-4 + i * 3} 2105 1250)"/>`).join("")}`;

    // ---- Wenteltrap naar nergens (versiering) ----
    s += `<g transform="translate(1720 170)" filter="url(#fShadow)"><circle r="78" fill="url(#pStone)" stroke="#2b1d12" stroke-width="14"/>${Array.from({ length: 12 }, (_, i) => `<path d="M0 0 L${f1(66 * Math.cos(i * Math.PI / 6))} ${f1(66 * Math.sin(i * Math.PI / 6))}" stroke="#2b2430" stroke-width="3"/>`).join("")}<circle r="14" fill="#2b2430"/></g>`;

    return s;
  }

  return { W, H, ROOMS, SEATS, TABLE, PORTRAITS, MIRROR, RAVEN, DRIVE_URL, build };
})();
window.CASTLE = CASTLE; // een top-level const komt niet vanzelf op window
