// @ts-nocheck
// Mascotes do site do Turno (turno-v4.js), a mesma geometria do app: usados só na tela de instalação.
// Turno 2D v3. Geometria portada de app/src/components/agents (bot-turno-face.tsx, turno-face-art.ts,
// bot-face-art.ts): 6 cabeças, 6 expressões, 7 detalhes, 8 cores, viewBox -4 -4 72 72. Nada de família paralela.
// Novidade desta rodada: dois olhos (3 opções de layout) e o logotipo cujo ponto quica sobre as letras.
const NS = "http://www.w3.org/2000/svg";
export const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const el = (n, a = {}, p) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); p && p.appendChild(e); return e; };
const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const OUT = "cubic-bezier(.22,1,.36,1)", POP = "cubic-bezier(.34,1.45,.64,1)", INOUT = "cubic-bezier(.45,.05,.25,1)";

export const COLOR_IDS = ["mint", "coral", "pink", "blue", "amber", "violet", "teal", "orange"];
export const COLORS = { mint: "#7fd6a3", coral: "#ec6f5d", pink: "#df6cc6", blue: "#6fb0ee", amber: "#f2b84b", violet: "#9a8cf0", teal: "#4fc7c0", orange: "#f08a5a" };
export const BRAND_DISC = { light: "#93c1f1", dark: "#4a78b8" };
const INK = "#14111f";
const lum = (h) => { const c = (i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * c(1) + 0.7152 * c(3) + 0.0722 * c(5); };
const contrast = (a, b) => { const [h, l] = [lum(a), lum(b)].sort((x, y) => y - x); return (h + 0.05) / (l + 0.05); };
export const onDisc = (d) => (contrast(d, "#ffffff") >= contrast(d, INK) ? "#ffffff" : INK);

export const FOOT = {
  smile: "C19.5 42 24 46.5 31 46.5 C37.5 46.5 42 43.5 45.5 38.5",
  big: "C19.5 43 24 48 32 48 C40 48 45 43 47.5 35",
  flat: "C19.5 42 23 46.5 29 46.5 H42",
  smirk: "C19.5 42 24 46.5 31 46.5 C37 46.5 40.5 44.5 43.5 41",
  o: "C19.5 42 23 46.5 28 46.5 H31",
  wavy: "C19.5 42 22 46 26 46 C29 46 29 43.5 32 43.5 C35 43.5 35 46 38.5 46 C41 46 43 45 45 43",
};
const nums = (s) => s.match(/-?\d*\.?\d+/g).map(Number);
const SM = nums(FOOT.smile), BG = nums(FOOT.big);
const footMix = (k) => { const n = SM.map((v, i) => lerp(v, BG[i], k)); return `C${n[0]} ${n[1]} ${n[2]} ${n[3]} ${n[4]} ${n[5]} C${n[6]} ${n[7]} ${n[8]} ${n[9]} ${n[10]} ${n[11]}`; };
// sobrancelhas, relativas ao centro do olho (41,26) do app
const BROW = { none: null, flat: "M-4.5 -7.5 H4.5", up: "M-4.5 -6 Q0 -11 5 -7", focus: "M-4.5 -5.5 L4.5 -9", worry: "M-4.5 -9 L4.5 -5.5", half: "M-4 -6.5 Q.5 -11.5 4.5 -8" };
export const EXPRESSIONS = {
  calm: { eye: "dot", brow: "none", foot: "smile" }, bright: { eye: "wide", brow: "up", foot: "big" }, focus: { eye: "dot", brow: "focus", foot: "flat" },
  smirk: { eye: "wink", brow: "up", foot: "smirk" }, curious: { eye: "wide", brow: "half", foot: "o" }, chill: { eye: "chill", brow: "none", foot: "smile" },
};
export const STATE_EXPR = { working: { eye: "dot", brow: "focus", foot: "flat" }, waiting: { eye: "wide", brow: "up", foot: "o" }, done: { eye: "happy", brow: "up", foot: "big" }, error: { eye: "dazed", brow: "worry", foot: "wavy" } };
const BLUSH = new Set(["bright", "smirk", "chill"]);
export const HEADS = ["circle", "squircle", "egg", "hexagon", "bean", "cloud"];

function head(p, shape, fill) {
  switch (shape) {
    case "circle": return el("circle", { cx: 32, cy: 32, r: 32, fill }, p);
    case "squircle": return el("rect", { x: 1, y: 2, width: 62, height: 60, rx: 23, fill }, p);
    case "egg": return el("path", { d: "M32 0C49 0 62 15 62 34c0 16-13 30-30 30S2 50 2 34C2 15 15 0 32 0z", fill }, p);
    case "hexagon": return el("path", { d: "M32 4l24.5 14v28L32 60 7.5 46V18z", fill, stroke: fill, "stroke-linejoin": "round", "stroke-width": 9 }, p);
    case "bean": return el("path", { d: "M20 10c9-5 24-5 32 4 7 8 5 22-3 30-6 6-13 12-23 12C14 56 7 47 8 36c1-9 3-20 12-26z", fill, stroke: fill, "stroke-linejoin": "round", "stroke-width": 7, transform: "translate(-1 0)" }, p);
    default: return el("path", { d: "M20 50c-7 0-12-5-12-11 0-4 2-7 5-9-1-8 5-14 13-14 3 0 6 1 8 3 2-2 5-3 8-3 8 0 14 6 13 14 3 2 5 5 5 9 0 6-5 11-12 11z", fill, stroke: fill, "stroke-linejoin": "round", "stroke-width": 5, transform: "translate(-6.4 -4) scale(1.2)" }, p);
  }
}
// olho centrado em (0,0); k = raio / 4.4
function eyeShape(g, kind, ink, paper, k, shine) {
  const s = (v) => +(v * k).toFixed(2), st = { fill: "none", stroke: ink, "stroke-linecap": "round" };
  if (kind === "dot" || kind === "wide") { el("circle", { r: s(kind === "wide" ? 5.4 : 4.4), fill: ink }, g); if (kind === "wide" || shine) el("circle", { cx: s(1.7), cy: s(-1.7), r: s(1.4), fill: paper }, g); }
  else if (kind === "happy") el("path", { ...st, d: `M${s(-4.5)} ${s(2.5)} Q0 ${s(-5)} ${s(4.5)} ${s(2.5)}`, "stroke-width": 3.4 }, g);
  else if (kind === "wink") el("path", { ...st, d: `M${s(-4.5)} 0 H${s(4.5)}`, "stroke-width": 3.6 }, g);
  else if (kind === "chill") el("path", { ...st, d: `M${s(-4.5)} ${s(-1.5)} Q0 ${s(4)} ${s(4.5)} ${s(-1.5)}`, "stroke-width": 3.4 }, g);
  else el("path", { ...st, d: `M${s(-4.5)} ${s(2)} L${s(4.5)} ${s(-2)}`, "stroke-width": 3.6 }, g);
}
// Três opções de segundo olho. Coordenadas na geometria original do app (haste x=19.5; barra y=25; olho do app em 41,26).
export const OPTIONS = {
  A: { name: "Olho no cruzamento", why: "Mantém o “t” exatamente como o do app; o segundo olho fica onde a barra cruza a haste.", dx: 3, dy: 3, top: 17, barY: 25, bar: [12, 27], eyes: [[19.5, 25.2], [41, 25.2]], r: 4.3, cross: true },
  B: { name: "Olhos acima da barra", why: "Haste curta e os dois olhos em fileira acima dela; é o rosto mais legível.", dx: 7, dy: 8, top: 25, barY: 27.5, bar: [12, 27], eyes: [[13, 15], [26, 15]], r: 3.9 },
  C: { name: "Dois olhos à direita", why: "O “t” fica intacto e os dois olhos ficam à direita dele, olhando de lado.", dx: 1.5, dy: 3, top: 17, barY: 25, bar: [12, 27], eyes: [[36.5, 26], [48, 26]], r: 3.7 },
};
const cos = (a) => Math.cos(a);
function accessory(p, kind, ink, edge, paper, eyes, r) {
  const g = el("g", {}, p);
  if (kind === "glasses") { const rr = el("g", { fill: "none", stroke: ink, "stroke-linecap": "round", "stroke-width": 2.4 }, g); for (const [x, y] of eyes) el("circle", { cx: x, cy: y, r: r + 4.2 }, rr); }
  else if (kind === "headset") { el("path", { d: "M9 31 C9 14 19 6 32 6 C45 6 55 14 55 31", fill: "none", stroke: ink, "stroke-linecap": "round", "stroke-width": 3.6 }, g); el("rect", { x: 4, y: 27, width: 8, height: 13, rx: 4, fill: edge }, g); el("rect", { x: 52, y: 27, width: 8, height: 13, rx: 4, fill: edge }, g); el("path", { d: "M56 39 C56 47 50 50 44 50", fill: "none", stroke: edge, "stroke-linecap": "round", "stroke-width": 3 }, g); el("circle", { cx: 42.5, cy: 50, r: 2.8, fill: edge }, g); }
  else if (kind === "pencil") { const t = el("g", { transform: "translate(9 9) rotate(-40)" }, g); el("rect", { x: -3.4, y: -12, width: 6.8, height: 20, rx: 1.6, fill: paper, stroke: edge, "stroke-width": 2.2 }, t); el("path", { d: "M-3.4 8 L0 15 L3.4 8z", fill: edge }, t); el("rect", { x: -3.4, y: -12, width: 6.8, height: 5, rx: 1.6, fill: edge }, t); }
  else if (kind === "clipboard") { el("rect", { x: 47, y: 42, width: 14.5, height: 18, rx: 3, fill: paper, stroke: edge, "stroke-width": 2.2 }, g); el("rect", { x: 51, y: 39.5, width: 6.5, height: 5, rx: 1.6, fill: edge }, g); el("path", { d: "M50.5 50 H58 M50.5 54.5 H58", stroke: edge, "stroke-linecap": "round", "stroke-width": 1.8 }, g); }
  else if (kind === "envelope") { el("rect", { x: 44.5, y: 45, width: 19, height: 14, rx: 3.2, fill: paper, stroke: edge, "stroke-width": 2.2 }, g); el("path", { d: "M45.8 47 L54 53.7 L62.2 47", fill: "none", stroke: edge, "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-width": 2 }, g); }
  else if (kind === "grid") { el("rect", { x: 46, y: 43, width: 16, height: 16, rx: 3, fill: paper, stroke: edge, "stroke-width": 2.2 }, g); el("path", { d: "M46 51 H62 M54 43 V59", stroke: edge, "stroke-width": 1.6 }, g); }
  return g;
}

// ---- cabelos e acessórios de cabeça: SÓ para marketing. O app continua com os rostos simples.
export const HAIR_COLORS = { carvao: "#2b2140", castanho: "#6b4430", ruivo: "#c2503f", loiro: "#e0a33a", azulado: "#3b4a7a", rosa: "#e0608f", branco: "#eceef4" };
export const HAIR = { franja: "Franja", topete: "Topete", coque: "Coque", cacheado: "Cacheado", laco: "Laço", bone: "Boné", chiquinhas: "Maria-chiquinha", mexas: "Mechas" };
const HAIR_DY = { circle: 0, squircle: 2, egg: 0, hexagon: 5, bean: 6, cloud: 8 };
function hairLayer(g, kind, color, headId, front) {
  const t = el("g", { transform: `translate(0 ${HAIR_DY[headId] ?? 0})` }, g), f = { fill: color, stroke: color, "stroke-linejoin": "round", "stroke-width": 1.2 };
  if (!front) {
    if (kind === "chiquinhas") { for (const x of [4, 60]) { el("circle", { cx: x, cy: 22, r: 7.2, ...f }, t); } for (const x of [8, 56]) el("path", { d: `M${x} 14 L${x} 18`, stroke: "#fff", "stroke-width": 2.2, "stroke-linecap": "round", opacity: 0.9 }, t); }
    if (kind === "coque") { el("circle", { cx: 32, cy: -5, r: 8.5, ...f }, t); }
    return;
  }
  if (kind === "franja") el("path", { d: "M4 20 C1 4 16 -6 32 -6 C48 -6 63 4 60 20 C58 14 55 12 51 11 C45 16 37 14 33 9 C29 15 19 17 14 11 C9 13 6 16 4 20Z", ...f }, t);
  else if (kind === "topete") el("path", { d: "M6 16 C5 3 15 -2 27 -3 C33 -14 52 -11 56 -2 C60 4 60 11 58 16 C52 9 42 7 32 7 C22 7 13 9 6 16Z", ...f }, t);
  else if (kind === "coque") el("path", { d: "M6 18 C7 5 17 -1 32 -1 C47 -1 57 5 58 18 C51 10 42 7 32 7 C22 7 13 10 6 18Z", ...f }, t);
  else if (kind === "cacheado") for (const [x, y, r] of [[10, 12, 7], [17, 3, 8.5], [28, -3, 9], [40, -3, 9], [50, 3, 8.5], [56, 12, 7], [7, 20, 5], [59, 20, 5]]) el("circle", { cx: x, cy: y, r, ...f }, t);
  else if (kind === "chiquinhas") el("path", { d: "M5 19 C4 5 16 -2 32 -2 C48 -2 60 5 59 19 C52 10 43 7 32 7 C21 7 12 10 5 19Z", ...f }, t);
  else if (kind === "mexas") { el("path", { d: "M6 18 C5 5 16 -1 32 -1 C48 -1 59 5 58 18 C52 10 43 7 32 7 C21 7 12 10 6 18Z", ...f }, t); el("path", { d: "M38 -1 C42 3 44 7 43 11 M46 1 C49 4 51 8 50 12", fill: "none", stroke: "#fff", "stroke-width": 2.4, "stroke-linecap": "round", opacity: 0.55 }, t); }
  else if (kind === "laco") { const w = { fill: color, stroke: color, "stroke-linejoin": "round", "stroke-width": 1.4 }; el("path", { d: "M48 6 L37 -1 Q34 6 37 13 Z", ...w }, t); el("path", { d: "M48 6 L59 -1 Q62 6 59 13 Z", ...w }, t); el("circle", { cx: 48, cy: 6, r: 3.6, fill: "#fff", opacity: 0.35 }, t); }
  else if (kind === "bone") { el("path", { d: "M6 14 C6 1 18 -6 32 -6 C46 -6 58 1 58 14Z", ...f }, t); el("path", { d: "M40 12 C48 9 58 10 64 15 C58 17 48 17 40 15Z", ...f }, t); el("circle", { cx: 32, cy: -6, r: 2, fill: "#fff", opacity: 0.55 }, t); }
}

const fx = (n) => { n.style.transformBox = "fill-box"; n.style.transformOrigin = "center"; return n; };

// cfg: head, expression, accessory, disc, color, ink, paper, edge, opt, stroke, gloss, intro, follow
export function mountFace(host, o = {}) {
  host.textContent = "";
  const cfg = { head: "circle", expression: "calm", accessory: "none", opt: "B", eyeWhite: true, brows: true, stroke: 4.4, gloss: 0.07, paper: "#fff", edge: "#1c1f2b", intro: false, follow: true, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) };
  const disc = cfg.disc || COLORS[cfg.color || "blue"], ink = cfg.ink || onDisc(disc), L = OPTIONS[cfg.opt];
  const svg = el("svg", { viewBox: "-4 -4 72 72", width: "100%", height: "100%", role: "img", "aria-label": "Turno", overflow: "visible" }, host);
  const gid = "q" + Math.random().toString(36).slice(2, 7), defs = el("defs", {}, svg), rg = el("radialGradient", { id: gid, cx: ".3", cy: ".22", r: ".9" }, defs);
  el("stop", { offset: "0", "stop-color": "#fff", "stop-opacity": cfg.gloss }, rg); el("stop", { offset: ".6", "stop-color": "#fff", "stop-opacity": "0" }, rg);
  const body = el("g", {}, svg), S = { st: "idle", expr: EXPRESSIONS[cfg.expression], k: 0, tk: 0, x: 0, y: 0, tx: 0, ty: 0, cx: null, cy: null, ox: 0, oy: 0, off: false, live: false, bl: 0, ey: 1, tey: 1, t: 0 };
  if (cfg.hair) hairLayer(body, cfg.hair, cfg.hairColor || HAIR_COLORS.carvao, cfg.head, false);
  if (cfg.accessory === "pencil") accessory(body, "pencil", ink, cfg.edge, cfg.paper, L.eyes, L.r);
  const discG = el("g", {}, body); head(discG, cfg.head, disc); const hl = head(discG, cfg.head, `url(#${gid})`); hl.removeAttribute("stroke");
  if (cfg.hair) hairLayer(body, cfg.hair, cfg.hairColor || HAIR_COLORS.carvao, cfg.head, true);
  const dyn = el("g", {}, body);       // brilho/blush/olhos/sobrancelhas: refeito a cada estado
  const glyph = el("g", { transform: `translate(${L.dx} ${L.dy})` }, body);
  const stem = el("path", {}, glyph), bar = el("path", { d: `M${L.bar[0]} ${L.barY} H${L.bar[1]}` }, glyph);
  for (const n of [stem, bar]) { n.setAttribute("fill", "none"); n.setAttribute("stroke", ink); n.setAttribute("stroke-linecap", "round"); n.setAttribute("stroke-linejoin", "round"); n.setAttribute("stroke-width", cfg.stroke); n.setAttribute("pathLength", 1); }
  const mouthExtra = el("g", {}, glyph);
  const eyesG = el("g", {}, body); let eyeNodes = [], pupils = [], browNodes = [];
  if (cfg.accessory !== "none" && cfg.accessory !== "pencil") accessory(body, cfg.accessory, ink, cfg.edge, cfg.paper, L.eyes.map(([x, y]) => [x + L.dx, y + L.dy]), L.r);
  for (const n of [discG, glyph, eyesG, stem, bar]) fx(n);
  const build = () => {
    const e = S.expr; dyn.textContent = ""; eyesG.textContent = ""; mouthExtra.textContent = ""; eyeNodes = [];
    stem.setAttribute("d", `M19.5 ${L.top} V35 ${e.foot === "smile" ? footMix(S.k) : FOOT[e.foot]}`);
    if (e.foot === "o") el("circle", { cx: 36.5, cy: 46.5, r: 3.4, fill: "none", stroke: ink, "stroke-width": 3 }, mouthExtra);
    const blush = (!S.override && BLUSH.has(cfg.expression) && S.st === "idle") || S.st === "done";
    pupils = []; browNodes = [];
    L.eyes.forEach(([x, y], i) => {
      const gx = x + L.dx, gy = y + L.dy, g = el("g", { transform: `translate(${gx} ${gy})` }, eyesG); if (L.cross && i === 0) el("circle", { r: L.r + 2.6, fill: disc }, g); const inner = fx(el("g", {}, g));
      const kind = e.eye === "wink" ? (i === 1 ? "wink" : "dot") : e.eye, k = L.r / 4.4;
      if (cfg.eyeWhite && (kind === "dot" || kind === "wide")) { el("ellipse", { rx: 5.7 * k, ry: 6.5 * k, fill: "#ffffff" }, inner); const pg = el("g", {}, inner); eyeShape(pg, "dot", ink, "#ffffff", k * (kind === "wide" ? 1.0 : 0.86), true); pupils.push(pg); }
      else eyeShape(inner, kind, ink, cfg.paper, k, !!(L.cross && i === 0));
      eyeNodes.push(inner);
      const b = BROW[e.brow] || (cfg.brows ? "M-4.2 -6.8 Q0 -8.5 4.2 -6.8" : null);
      if (b) { const bg = el("g", {}, dyn); el("path", { d: b, fill: "none", stroke: ink, "stroke-linecap": "round", "stroke-width": 2.4, transform: `scale(${k})` }, bg); browNodes.push({ node: bg, gx, gy, mirror: i === 0 }); }
      if (blush) el("ellipse", { cx: gx + (i === 0 ? -1 : 1) * 1.5, cy: gy + 8.6, rx: 3.1, ry: 1.9, fill: "#fff", opacity: 0.34 }, dyn);
    });
    glyph.setAttribute("data-st", S.st);
  };
  const draw = () => {
    stem.setAttribute("d", `M19.5 ${L.top} V35 ${S.expr.foot === "smile" ? footMix(S.k) : FOOT[S.expr.foot]}`);
    const lx = S.x + S.ox, ly = S.y + S.oy, k = L.r / 4.4;
    eyesG.setAttribute("transform", `translate(${(lx * 0.35).toFixed(2)} ${(ly * 0.35).toFixed(2)})`);
    glyph.setAttribute("transform", `translate(${(L.dx + lx * 0.25).toFixed(2)} ${(L.dy + ly * 0.25).toFixed(2)})`);
    const px = clamp(lx * 0.8, -1.7, 1.7) * k, py = clamp(ly * 0.8, -1.5, 1.5) * k;
    for (const p of pupils) p.setAttribute("transform", `translate(${px.toFixed(2)} ${py.toFixed(2)})`);
    const rot = clamp(lx * 2.4, -9, 9), up = ly * 0.7 - (S.st === "waiting" ? 0.8 : 0);
    for (const b of browNodes) b.node.setAttribute("transform", `translate(${(b.gx + lx * 0.55).toFixed(2)} ${(b.gy + up).toFixed(2)}) rotate(${rot.toFixed(2)}) ${b.mirror ? "scale(-1 1)" : ""}`);
    const bob = reduced() ? 0 : Math.sin(S.t * 1.8) * 0.45, tilt = clamp(lx * 0.9, -3, 3);
    body.setAttribute("transform", `translate(0 ${bob.toFixed(2)}) rotate(${tilt.toFixed(2)} 32 32)`);
    const sy = (1 - S.bl * 0.92) * S.ey; for (const n of eyeNodes) n.style.transform = `scaleY(${sy.toFixed(3)})`;
  };
  build(); draw();
  const timers = new Set(), later = (f, ms) => { const t = setTimeout(() => { timers.delete(t); f(); }, ms); timers.add(t); };
  const blink = (dbl) => { const t0 = performance.now(); const step = (t) => { const u = (t - t0) / 160; S.bl = u >= 1 ? 0 : Math.sin(u * Math.PI) ** 0.9; draw(); if (u < 1 && !S.off) requestAnimationFrame(step); }; requestAnimationFrame(step); if (dbl) later(() => blink(false), 250); };
  const move = (e) => {
    if (!cfg.follow || !S.live) return;
    const r = host.getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), d = Math.hypot(dx, dy), reach = r.width * 2.4 + 140;
    if (d < reach) { const f = clamp(d / (r.width * 0.9), 0.3, 1); S.cx = (dx / (d || 1)) * 4.2 * f; S.cy = (dy / (d || 1)) * 3.4 * f; } else S.cx = S.cy = null;
  };
  let raf = 0; const loop = () => { S.t = performance.now() / 1000; S.k = lerp(S.k, S.tk, 0.07); S.x = lerp(S.x, S.cx ?? S.tx, 0.11); S.y = lerp(S.y, S.cy ?? S.ty, 0.11); S.ey = lerp(S.ey, S.tey, 0.2); draw(); if (!S.off) raf = requestAnimationFrame(loop); };
  const api = { blink, look(x, y = 0) { S.tx = x; S.ty = y; }, smile(k) { S.tk = k; }, destroy() { S.off = true; timers.forEach(clearTimeout); removeEventListener("pointermove", move); cancelAnimationFrame(raf); },
    setState(n) { S.st = n; S.expr = n === "idle" ? EXPRESSIONS[cfg.expression] : STATE_EXPR[n]; S.override = n !== "idle"; S.tk = 0; S.ox = n === "working" ? -1.2 : n === "waiting" ? 1.4 : 0; S.oy = n === "waiting" ? -1.4 : n === "error" ? 1.2 : 0; build(); draw();
      eyesG.getAnimations().forEach((a) => a.cancel()); if (n === "working" && !reduced()) eyesG.animate([{ opacity: 1 }, { opacity: 0.72 }, { opacity: 1 }], { duration: 1300, iterations: Infinity, easing: "ease-in-out" }); },
    discNode: discG };
  const idle = () => {
    S.live = true; addEventListener("pointermove", move); raf = requestAnimationFrame(loop);
    const bl = () => { blink(Math.random() < 0.2); later(bl, 3000 + Math.random() * 2800); };
    const gl = () => { if (S.st === "idle" && S.cx === null) { const d = Math.random() < 0.5 ? -1 : 1; S.tx = d * 3.4; later(() => { S.tx = -d * 2.4; later(() => (S.tx = 0), 800); }, 1100); } later(gl, 5800 + Math.random() * 3500); };
    const sm = () => { if (S.st === "idle" && cfg.expression === "calm") { S.tk = 0.55; later(() => (S.tk = 0), 1700); } later(sm, 7500 + Math.random() * 3500); };
    later(bl, 1700); later(gl, 3400); later(sm, 5600);
  };
  if (reduced() || !cfg.intro) { if (!reduced() && cfg.live !== false) idle(); return api; }
  const A = (n, kf, d, delay, e = OUT) => n.animate(kf, { duration: d, delay, easing: e, fill: "both" });
  A(discG, [{ transform: "scale(.7)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], 480, 0);
  A(stem, [{ strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDasharray: 1, strokeDashoffset: 0 }], 620, 420, INOUT);
  A(bar, [{ strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDasharray: 1, strokeDashoffset: 0 }], 280, 960, INOUT);
  eyeNodes.forEach((n, i) => A(n, [{ transform: "scale(0)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }], 380, 1230 + i * 90, POP));
  S.ey = 1; later(() => blink(false), 1900);
  later(() => { S.tx = 3.4; later(() => { S.tx = -2.6; later(() => { S.tx = 0; idle(); }, 650); }, 700); }, 2300);
  return api;
}

