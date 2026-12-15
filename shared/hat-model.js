/* hat-model.js — de 3D-hoed (2026-12-15), naar kandidaten/procedural_3d_wizard_hat_generator.html van de auteur.

   Zuivere tekening: een config (zie hat-avatar.js, "Config") erin, een hoed eruit. Alles via een verborgen WebGL-canvas, zodat een pagina met
   tien hoeden maar een WebGL-context gebruikt; de aanroeper kopieert het beeld met drawImage.
     HatModel.portrait(cfg)            canvas van 512x512 met een doorzichtige achtergrond, passend in een cirkel (wordt onthouden per config)
     HatModel.live(cfg, { turn, tilt, time, size })   hetzelfde, vrij gedraaid (de hoed-editor), niet onthouden
     HatModel.available()              false zonder WebGL; dan tekent hat-avatar.js een platte hoed
   Laden na three.min.js (r128). */
const HatModel = (function(){
"use strict";
const SEG = 64, SIZE = 512;
let gl = null, failed = false, releaseTimer = 0;
const cache = new Map();

function rngOf(seed){ // mulberry32
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function foldNoise(angle, h, seed){
  const x = Math.cos(angle), z = Math.sin(angle), s = (seed % 1000) * 0.17;
  return (Math.sin(x * 3.1 + h * 7.5 + s) * Math.cos(z * 3.4 - h * 5.2 + s) + Math.sin(x * 6.7 - h * 13 + s * 2.1) * 0.5 + Math.cos(angle * 4 + h * 9 - s) * 0.35) / 1.85;
}

/* ---------- stof: geweven, met sterren, manen en zegels ---------- */
function star(c, x, y, R, r, rot){
  c.save(); c.translate(x, y); c.rotate(rot); c.beginPath();
  for (let i = 0; i < 8; i++){ const q = i % 2 ? r : R, a = i * Math.PI / 4; c[i ? "lineTo" : "moveTo"](Math.cos(a) * q, Math.sin(a) * q); }
  c.closePath(); c.fill(); c.restore();
}
function moon(c, x, y, r, rot){
  c.save(); c.translate(x, y); c.rotate(rot); c.beginPath();
  c.arc(0, 0, r, 0.25 * Math.PI, 1.75 * Math.PI, false); c.arc(r * 0.42, 0, r * 0.82, 1.68 * Math.PI, 0.32 * Math.PI, true);
  c.closePath(); c.fill(); c.restore();
}
function sigil(c, x, y, r, rng){
  c.save(); c.translate(x, y); c.rotate(rng() * Math.PI * 2); c.lineWidth = 2.2; c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.stroke();
  const n = rng() > 0.5 ? 3 : 4; c.beginPath();
  for (let i = 0; i <= n; i++){ const a = i * Math.PI * 2 / n; c[i ? "lineTo" : "moveTo"](Math.cos(a) * r * 0.85, Math.sin(a) * r * 0.85); }
  c.stroke(); c.restore();
}
function paintFabric(c, cfg){
  const w = c.canvas.width, h = c.canvas.height, rng = rngOf(cfg.seed ^ 0x9E3779B9);
  c.globalAlpha = 1; c.fillStyle = cfg.primary; c.fillRect(0, 0, w, h); c.lineWidth = 1;
  c.strokeStyle = "rgba(255,255,255,0.035)"; c.beginPath(); for (let i = -h; i < w + h; i += 6){ c.moveTo(i, 0); c.lineTo(i + h, h); } c.stroke();
  c.strokeStyle = "rgba(0,0,0,0.08)"; c.beginPath(); for (let i = 0; i < w + h; i += 6){ c.moveTo(i, 0); c.lineTo(i - h, h); } c.stroke();
  for (let i = 0; i < 140; i++){
    const x = rng() * w, y = rng() * h, r = 25 + rng() * 90, g = c.createRadialGradient(x, y, 2, x, y, r);
    g.addColorStop(0, rng() > 0.5 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.09)"); g.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  c.fillStyle = c.strokeStyle = cfg.accent;
  for (let i = 0, n = Math.floor(cfg.patternDensity * 165); i < n; i++){
    const x = rng() * w, y = rng() * h, kind = rng(); c.globalAlpha = 0.55 + rng() * 0.42;
    if (kind < 0.55){ const s = 5 + rng() * 13; star(c, x, y, s, s * 0.28, rng() * Math.PI); }
    else if (kind < 0.8) moon(c, x, y, 8 + rng() * 12, rng() * Math.PI * 2);
    else if (kind < 0.92) sigil(c, x, y, 10 + rng() * 12, rng);
    else { c.beginPath(); c.arc(x, y, 1.5 + rng() * 2.2, 0, Math.PI * 2); c.fill(); }
  }
  c.globalAlpha = 1;
}
function paintBump(c){
  const w = c.canvas.width, rng = rngOf(7); c.fillStyle = "#808080"; c.fillRect(0, 0, w, w);
  for (let y = 0; y < w; y += 3) for (let x = 0; x < w; x += 3){ const v = 112 + Math.floor(rng() * 32); c.fillStyle = `rgb(${v},${v},${v})`; c.fillRect(x, y, 2, 2); }
}
const canvas2d = (n) => { const c = document.createElement("canvas"); c.width = c.height = n; return c.getContext("2d"); };

/* ---------- vormen ---------- */
function spine(cfg, t){ // middellijn van de kegel op hoogte t (0..1)
  const b = Math.pow(t, 1.85) * cfg.tipBend, a = Math.pow(t, 1.45) * cfg.tipTwist, out = Math.sin(b) * cfg.height * 0.42 * Math.pow(t, 1.2);
  return new THREE.Vector3(Math.cos(a) * out, t * cfg.height - (1 - Math.cos(b * 0.85)) * cfg.height * 0.36, Math.sin(a) * out);
}
// Een koker rond de middellijn, van t = 0 tot tMax; lift = hoeveel hij boven de stof uitsteekt (de band).
function tube(cfg, rows, tMax, step, lift, minR, uv){
  const pos = [], uvs = [], idx = [], X = new THREE.Vector3(1, 0, 0), Z = new THREE.Vector3(0, 0, 1);
  for (let iy = 0; iy <= rows; iy++){
    const t = iy / rows * tMax, c = spine(cfg, t), tan = spine(cfg, Math.min(1, t + step)).sub(spine(cfg, Math.max(0, t - step))).normalize();
    const n = new THREE.Vector3().crossVectors(tan, Math.abs(tan.x) < 0.9 ? X : Z).normalize(), b = new THREE.Vector3().crossVectors(tan, n).normalize();
    const base = cfg.crownRadius * Math.pow(1 - t, cfg.taperCurve) * (1 + cfg.crumple * 0.14 * Math.sin(t * 22 + cfg.seed % 17)), env = Math.sin(t * Math.PI) * 0.85 + 0.15 * (1 - t);
    for (let ix = 0; ix <= SEG; ix++){
      const a = ix / SEG * Math.PI * 2, r = Math.max(minR, base + foldNoise(a, t, cfg.seed) * cfg.crumple * 0.22 * env * cfg.crownRadius + lift), x = Math.cos(a) * r, z = Math.sin(a) * r;
      pos.push(c.x + n.x * x + b.x * z, c.y + n.y * x + b.y * z, c.z + n.z * x + b.z * z); uvs.push(ix / SEG * uv[0], iy / rows * uv[1]);
    }
  }
  for (let iy = 0; iy < rows; iy++) for (let ix = 0; ix < SEG; ix++){ const a = iy * (SEG + 1) + ix, b = a + SEG + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
  return geometry(pos, uvs, idx);
}
function brim(cfg){
  const RINGS = 24, pos = [], uvs = [], idx = [], p1 = (cfg.seed % 31) * 0.2, p2 = (cfg.seed % 47) * 0.15;
  for (let side = 0; side < 2; side++) for (let ir = 0; ir <= RINGS; ir++) for (let ix = 0; ix <= SEG; ix++){
    const k = ir / RINGS, a = ix / SEG * Math.PI * 2, fold = foldNoise(a, 0, cfg.seed) * cfg.crumple;
    const r0 = Math.max(0.2, cfg.crownRadius * 0.96 + fold * 0.03 * cfg.crownRadius), r1 = r0 + cfg.brimWidth * (1 + 0.08 * Math.sin(a * 3 + cfg.seed % 19) * cfg.brimWave * 1.5), r = r0 + (r1 - r0) * k;
    const wave = Math.sin(a * 2 + p1) * 0.55 + Math.cos(a * 3 - p2) * 0.3 + Math.sin(a * 5 + p1) * 0.15, x = Math.cos(a) * r, z = Math.sin(a) * r;
    const y = cfg.brimTilt * Math.pow(k, 1.2) - 0.12 * Math.pow(k, 2.2) + wave * cfg.brimWave * Math.pow(k, 1.35) + fold * 0.04 * (1 - k);
    pos.push(x, y - (side ? 0.028 * Math.sin(k * Math.PI * 0.85 + 0.2) : 0), z); uvs.push(0.5 + x / (r1 * 2.1), 0.5 + z / (r1 * 2.1));
  }
  const per = (RINGS + 1) * (SEG + 1);
  for (let side = 0; side < 2; side++) for (let ir = 0; ir < RINGS; ir++) for (let ix = 0; ix < SEG; ix++){
    const a = side * per + ir * (SEG + 1) + ix, b = a + SEG + 1;
    if (side) idx.push(a, b, a + 1, b, b + 1, a + 1); else idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  for (let ix = 0; ix < SEG; ix++){ const t = RINGS * (SEG + 1) + ix, b = per + t; idx.push(t, t + 1, b, t + 1, b + 1, b); }
  return geometry(pos, uvs, idx);
}
function geometry(pos, uvs, idx){
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx); g.computeVertexNormals(); return g;
}
function buckle(cfg, tMax, mat){
  const g = new THREE.Group(), t = tMax / 2, c = spine(cfg, t), s = Math.max(0.11, cfg.bandHeight * 0.92), hw = s * 0.62, hh = s * 0.54;
  const rect = (p, w, h) => { p.moveTo(-w, -h); p.lineTo(w, -h); p.lineTo(w, h); p.lineTo(-w, h); p.closePath(); return p; };
  const shape = rect(new THREE.Shape(), hw, hh); shape.holes.push(rect(new THREE.Path(), hw * 0.65, hh * 0.62));
  const frame = new THREE.ExtrudeGeometry(shape, { depth: 0.022, bevelEnabled: true, bevelSegments: 2, steps: 1, bevelSize: 0.008, bevelThickness: 0.008 }); frame.center();
  const pin = new THREE.CylinderGeometry(0.007, 0.007, hw * 1.1, 8); pin.rotateZ(Math.PI / 2); pin.translate(-hw * 0.35, 0, 0.01);
  g.add(new THREE.Mesh(frame, mat), new THREE.Mesh(pin, mat));
  g.position.set(c.x, c.y, c.z + cfg.crownRadius * Math.pow(1 - t, cfg.taperCurve) + 0.025); g.rotation.x = -0.14; return g;
}

/* ---------- de scene ---------- */
function init(){
  if (gl || failed) return gl;
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1); renderer.setClearColor(0, 0); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.12;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
    scene.add(new THREE.HemisphereLight(0xf0dcc8, 0x1e1b4b, 0.72));
    const key = new THREE.DirectionalLight(0xfffbeb, 1.45); key.position.set(4.5, 7.5, 5.5); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.002; scene.add(key);
    const rim = new THREE.DirectionalLight(0xffd9a0, 0.6); rim.position.set(-5, 4, -4.5); scene.add(rim);
    const glow = new THREE.PointLight(0xf59e0b, 0.7, 9); glow.position.set(0, -0.8, 1.2); scene.add(glow);
    const fabric = canvas2d(1024), bump = canvas2d(512); paintBump(bump);
    const tex = (c, n) => { const t = new THREE.CanvasTexture(c.canvas); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(n, n); t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy()); return t; };
    const map = tex(fabric, 2), bumpMap = tex(bump, 4), D = THREE.DoubleSide;
    const glowDot = canvas2d(32), gr = glowDot.createRadialGradient(16, 16, 0, 16, 16, 16); gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.4, "rgba(255,240,180,.8)"); gr.addColorStop(1, "rgba(255,255,255,0)"); glowDot.fillStyle = gr; glowDot.fillRect(0, 0, 32, 32);
    const hat = new THREE.Group(); scene.add(hat);
    gl = { renderer, scene, camera, hat, fabric, map,
      cloth: new THREE.MeshStandardMaterial({ map, bumpMap, bumpScale: 0.018, metalness: 0.08, side: D }),
      band: new THREE.MeshStandardMaterial({ bumpMap, bumpScale: 0.01, metalness: 0.15, side: D }),
      metal: new THREE.MeshStandardMaterial({ roughness: 0.25, metalness: 0.6 }),
      spark: new THREE.PointsMaterial({ size: 0.14, map: new THREE.CanvasTexture(glowDot.canvas), transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }),
      keys: {}, sparks: null };
    renderer.domElement.addEventListener("webglcontextlost", () => { if (gl && gl.renderer === renderer) gl = null; });
  } catch (e){ failed = true; gl = null; }
  return gl;
}
const pick = (cfg, keys) => keys.map(k => cfg[k]).join();
function apply(cfg){
  const k = gl.keys, shape = pick(cfg, ["seed", "height", "crownRadius", "taperCurve", "tipBend", "tipTwist", "crumple", "brimWidth", "brimWave", "brimTilt", "bandHeight"]);
  const cloth = pick(cfg, ["seed", "primary", "accent", "patternDensity"]), dots = pick(cfg, ["seed", "sparkles", "brimWidth", "height"]);
  if (k.cloth !== cloth){ paintFabric(gl.fabric, cfg); gl.map.needsUpdate = true; k.cloth = cloth; }
  gl.cloth.roughness = cfg.fabricSheen; gl.band.roughness = Math.max(0.18, cfg.fabricSheen - 0.18); gl.band.color.set(cfg.band); gl.metal.color.set(cfg.accent); gl.spark.color.set(cfg.accent);
  if (k.shape !== shape){
    gl.hat.traverse(o => { if (o.geometry) o.geometry.dispose(); }); gl.hat.clear();
    const tMax = Math.min(0.32, cfg.bandHeight / Math.max(0.8, cfg.height)), add = (g, m) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; gl.hat.add(o); return o; };
    gl.body = [add(tube(cfg, SEG, 1, 1 / SEG, 0, 0.004, [2, 2.5]), gl.cloth), add(brim(cfg), gl.cloth)];
    add(tube(cfg, 10, tMax, 0.01, 0.016, 0.01, [1, 1]), gl.band); gl.hat.add(buckle(cfg, tMax, gl.metal)); k.shape = shape;
  }
  if (k.dots !== dots){
    if (gl.sparks){ gl.scene.remove(gl.sparks); gl.sparks.geometry.dispose(); }
    const rng = rngOf(cfg.seed ^ 0x1234567), list = []; for (let i = 0; i < Math.floor(cfg.sparkles); i++) list.push({ r: 0.7 + rng() * (cfg.brimWidth + 0.9), a: rng() * Math.PI * 2, y: -0.2 + rng() * (cfg.height + 0.8), s: 0.25 + rng() * 0.55, b: 1 + rng() * 2, p: rng() * Math.PI * 2 });
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(list.length * 3), 3));
    gl.sparks = new THREE.Points(g, gl.spark); gl.sparks.frustumCulled = false; gl.sparkList = list; gl.scene.add(gl.sparks); k.dots = dots;
  }
}
// De kleinste cirkel rond de hoed in beeld (benadering van Badoiu-Clarkson), zodat elke vorm het medaillon vult.
function enclosing(turns){
  const v = new THREE.Vector3(), pts = [];
  turns.forEach(turn => { gl.hat.rotation.y = turn; gl.hat.updateMatrixWorld(true); gl.body.forEach(m => { const p = m.geometry.attributes.position; for (let i = 0; i < p.count; i += 3){ v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld).project(gl.camera); pts.push([v.x, v.y]); } }); });
  let x = 0, y = 0, far = 0;
  for (let i = 1; i <= 60; i++){ let best = null; far = 0; pts.forEach(q => { const d = Math.hypot(q[0] - x, q[1] - y); if (d > far){ far = d; best = q; } }); x += (best[0] - x) / (i + 1); y += (best[1] - y) / (i + 1); }
  far = 0; pts.forEach(q => { far = Math.max(far, Math.hypot(q[0] - x, q[1] - y)); });
  return { x, y, r: far };
}
function draw(cfg, o){
  clearTimeout(releaseTimer); apply(cfg);
  const size = o.size, cam = gl.camera, phi = 1.22 - (o.tilt || 0), time = o.time || 0;
  cam.clearViewOffset(); cam.position.set(6.4 * Math.sin(phi) * Math.sin(0.42), 1.25 + 6.4 * Math.cos(phi), 6.4 * Math.sin(phi) * Math.cos(0.42)); cam.lookAt(0, 1.25, 0); cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
  const fitKey = gl.keys.shape + "|" + phi.toFixed(3) + "|" + !!o.spin;
  if (gl.fitKey !== fitKey){ gl.fit = enclosing(o.spin ? [0, 1.05, 2.1, 3.14, 4.2, 5.25] : [0]); gl.fitKey = fitKey; }
  const f = gl.fit, half = f.r * (o.spin ? 1.04 : 1.07) * size / 2;
  gl.renderer.setSize(size, size, false); cam.setViewOffset(size, size, (f.x + 1) / 2 * size - half, (1 - f.y) / 2 * size - half, half * 2, half * 2);
  gl.hat.rotation.y = o.turn || 0;
  const p = gl.sparks.geometry.attributes.position; gl.sparkList.forEach((d, i) => { const a = d.a + time * d.s; p.setXYZ(i, Math.cos(a) * d.r, d.y + Math.sin(time * d.b + d.p) * 0.16, Math.sin(a) * d.r); }); p.needsUpdate = true;
  gl.renderer.render(gl.scene, cam);
  // Een pagina die een halve minuut niets tekent, geeft haar WebGL-context terug (de shell houdt tot zes pagina's open).
  releaseTimer = setTimeout(release, 30000);
  return gl.renderer.domElement;
}
function release(){ if (!gl) return; const r = gl.renderer; gl = null; r.dispose(); if (r.forceContextLoss) r.forceContextLoss(); }

return {
  available(){ return typeof THREE !== "undefined" && !!init(); },
  portrait(cfg){
    const key = JSON.stringify(cfg); let c = cache.get(key); if (c) return c;
    if (!this.available()) return null;
    const g = canvas2d(SIZE); g.drawImage(draw(cfg, { size: SIZE }), 0, 0); c = g.canvas;
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    cache.set(key, c); return c;
  },
  live(cfg, o){ return this.available() ? draw(cfg, Object.assign({ size: SIZE, spin: true }, o)) : null; }
};
})();
if (typeof window !== "undefined") window.HatModel = HatModel;
