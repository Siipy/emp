/* The stage that both halves of this page share: Britain's power stations, side by side.
   Width is how much each one makes, height is what it is paid, so area is money. */
window.PriceStage = (() => {
  "use strict";
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  // Cheapest to run first, as the auction sorts them.
  const PLANTS = [
    { id: "solar", label: "Solar", clean: true },
    { id: "wind", label: "Wind", clean: true },
    { id: "nuclear", label: "Nuclear", clean: true },
    { id: "other", label: "Imports etc" },
    { id: "gas", label: "Gas" }
  ];

  /* ---------- Small tools ---------- */
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.append(n);
    return n;
  };
  const put = (n, attrs) => { for (const k in attrs) { const v = String(attrs[k]); if (n["_" + k] !== v) { n["_" + k] = v; n.setAttribute(k, v); } } };
  const words = (n, t) => { if (n.textContent !== t) n.textContent = t; };
  const clamp = (a, x, b) => Math.max(a, Math.min(b, x));
  const blend = (a, b, t) => a + (b - a) * t;
  const f1 = n => Math.round(n * 10) / 10;
  const f2 = n => Math.round(n * 100) / 100;

  // A value on a spring: smooth, interruptible, and instant when the visitor prefers less motion.
  class Spring {
    constructor(v, stiff = 150, damp = 20) { this.v = this.t = v; this.s = 0; this.k = stiff; this.c = damp; this.wait = 0; }
    to(t, wait = 0) { this.t = t; this.wait = wait; if (calm.matches) { this.v = t; this.s = this.wait = 0; } return this; }
    set(v) { this.v = this.t = v; this.s = this.wait = 0; return this; }
    step(dt) { if (this.wait > 0) { this.wait -= dt; return; } this.s += (-this.k * (this.v - this.t) - this.c * this.s) * dt; this.v += this.s * dt; }
    get busy() { return this.wait > 0 || Math.abs(this.v - this.t) > .002 || Math.abs(this.s) > .01; }
  }

  /* ---------- Scenery: flat shapes, standing on y = 0, about 60 units tall ---------- */
  const dot = (x, y, r) => `M${x - r} ${y}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0z`;
  const box = (x, y, w, h) => `M${x} ${y}h${w}v${h}h${-w}z`;
  const BLADE = "M0 0L-2.4 -4.4L-.7 -23L.9 -23L2 -3.6z", HUB = -42;
  const ART = {
    turbine: { ink: "M-1.1 -41H1.1L2.5 0H-2.5z" + dot(0, HUB, 2.4), spin: true },
    sun: { ink: dot(0, -40, 5.6) + "M-9.6 -6.5L-5.4 -22H9.6L5.4 -6.5z", wire: "M-6 0L-2 -9M5 0L1 -9", thin: "M-7.6 -14.2H7.6M2.2 -22L-2 -6.5" },
    reactor: { ink: "M-15 0V-19A11 11 0 0 1 7 -19V0z" + box(8.2, -14, 13, 14) + box(-20.4, -33, 3, 33), seam: "M-15 -18.5H7" },
    pylon: { wire: "M-9 0L-2 -50L0 -55L2 -50L9 0M-7.6 -10L5.4 -24M7.6 -10L-5.4 -24M-5.6 -24L3.4 -38M5.6 -24L-3.4 -38M-13 -38H13M-10 -47H10M-13 -38v4M13 -38v4M-10 -47v4M10 -47v4" },
    station: { ink: "M-34 0V-17L-14 -22V-17L6 -22V-17H20V0zM-26 -19L-24.8 -52H-19.2L-18 -19zM-6 -19L-4.8 -52H.8L2 -19zM23 0V-10A7 7 0 0 1 37 -10V0z", seam: "M-24.9 -46H-19.1M-4.9 -46H.9", stacks: [-22, -2] }
  };
  const LAYERS = ["ink", "wire", "seam", "thin"];

  function sculpt(kind, parent) {
    const art = ART[kind], g = make("g", { class: "bit " + kind }, parent), out = { g };
    LAYERS.forEach(l => { if (art[l]) make("path", { d: art[l], class: l }, g); });
    if (art.spin) {
      out.blades = make("g", { class: "blades" }, make("g", { transform: `translate(0 ${HUB})` }, g));
      [0, 120, 240].forEach(a => make("path", { d: BLADE, class: "ink", transform: `rotate(${a})` }, out.blades));
    }
    if (art.stacks) {
      out.puffs = [];
      art.stacks.forEach(x => { for (let i = 0; i < 5; i++) out.puffs.push({ x, i, n: make("circle", { class: "puff" }, g) }); });
    }
    return out;
  }
  // The same shapes on a canvas, for the picture people share.
  function paint(ctx, kind, x, y, k, { ink, paper, puff, turn = 0 }) {
    const art = ART[kind], line = { wire: [ink, 1.7], seam: [paper, 1.3], thin: [paper, 1] };
    ctx.save(); ctx.translate(x, y); ctx.scale(k, k); ctx.lineJoin = "round";
    if (art.stacks) { ctx.fillStyle = puff; art.stacks.forEach((s, n) => [.1, .32, .55, .78].forEach(t => { const q = t + n * .06; ctx.globalAlpha = (1 - q) * .6; ctx.beginPath(); ctx.arc(s + q * q * 16, -54 - q * 26, 1.8 + q * 6, 0, 7); ctx.fill(); })); ctx.globalAlpha = 1; }
    LAYERS.forEach(l => {
      if (!art[l]) return;
      const p = new Path2D(art[l]);
      if (l === "ink") { ctx.fillStyle = ink; ctx.fill(p); } else { [ctx.strokeStyle, ctx.lineWidth] = line[l]; ctx.stroke(p); }
    });
    if (art.spin) { ctx.translate(0, HUB); ctx.rotate(turn * Math.PI / 180); ctx.fillStyle = ink; for (let i = 0; i < 3; i++) { ctx.fill(new Path2D(BLADE)); ctx.rotate(Math.PI * 2 / 3); } }
    ctx.restore();
  }

  /* ---------- The stage ---------- */
  class Stage {
    /* span: GW across. top: £ at full height. every: £ between grid lines. costs: £ to run, by plant.
       set: the scenery, as [shape, (width, goal) => [where, size, on show?]] by plant.
       real: a real day, where the price has already reached everyone. */
    constructor(svg, { span, top, every = 50, costs = {}, set, real = false }) {
      Object.assign(this, { svg, span, top, every, costs, set, real });
      this.width = {}; this.rise = {}; this.tag = {};
      PLANTS.forEach(p => {
        this.width[p.id] = new Spring(0, 120, 19);
        this.rise[p.id] = new Spring(real ? 1 : 0, 130, 17);  // the running-cost column growing out of the ground
        this.tag[p.id] = new Spring(real ? 1 : 0, 260, 20);
      });
      this.lift = Array.from({ length: 60 }, () => new Spring(real ? 1 : 0, 190, 22)); // each block's ride from its own cost up to the price
      this.price = new Spring(0, real ? 110 : 60, real ? 18 : 13);
      this.reach = new Spring(real ? 0 : span, 70, 16);       // left end of the price bar, in GW
      this.bar = new Spring(real ? 1 : 0, 200, 26);
      this.strike = 0; this.hold = new Spring(0, 130, 17);    // £, and how far clean power has moved on to it
      this.green = new Spring(0, 90, 18);
      this.dark = new Spring(real ? 999 : 0, 70, 15);         // GW lit so far
      this.fold = new Spring(0, 90, 18);                      // the ending: stations on top, one slab of gas below
      this.flip = Array.from({ length: 60 }, () => new Spring(0, 130, 18));
      this.slab = null; this.time = 0; this.gust = 1; this.smoke = 1;
      this.build();
      this.raf = 0; this.last = 0; this.seen = true;
      new ResizeObserver(() => { this.measure(); this.draw(); }).observe(svg);
      new IntersectionObserver(e => { this.seen = e[e.length - 1].isIntersecting; if (this.seen) this.run(); }).observe(svg);
      this.measure(); this.draw(); this.run();
    }

    build() {
      const s = this.svg, id = s.id;
      const defs = make("defs", {}, s);
      const hatch = make("pattern", { id: id + "-hatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(38)" }, defs);
      make("rect", { width: 6, height: 6, class: "hatch-bg" }, hatch);
      make("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "hatch-ink" }, hatch);
      this.hatch = `url(#${id}-hatch)`;
      const layer = c => make("g", { class: c }, s);
      this.gTicks = layer("ticks"); this.gCols = layer("cols"); this.gFx = layer("fx"); this.gScene = layer("scene");
      this.cable = make("path", { class: "wire cable" }, this.gScene);
      this.gBar = layer("pricebar"); this.gTrack = layer("track"); this.gTags = layer("tags"); this.gEnd = layer("ending"); this.gDark = layer("dark"); this.gTop = layer("fx");

      this.cols = Array.from({ length: 60 }, () => ({
        pay: make("rect", { class: "pay" }, this.gCols), run: make("rect", { class: "run" }, this.gCols),
        cell: make("rect", { class: "cell" }, this.gTrack)
      }));
      this.scene = [];
      PLANTS.forEach(p => this.set[p.id].forEach(([kind, place], i) => {
        this.scene.push({ p, kind, place, pop: new Spring(0, 190, 15), turn: i * 47 + 12, pace: 1.5 + (i * 1.7 % 1.3) * .5, ...sculpt(kind, this.gScene) });
      }));
      this.barLine = make("rect", { class: "bar-gas" }, this.gBar);
      this.barGreen = make("rect", { class: "bar-green" }, this.gBar);
      this.names = {}; this.count = {};
      PLANTS.forEach(p => {
        const n = this.names[p.id] = make("text", { class: "name", "text-anchor": "middle" }, this.gTrack);
        n.textContent = p.label;
        this.count[p.id] = make("text", { class: "count-in " + p.id, "text-anchor": "middle" }, this.gEnd);
        const t = this.tag[p.id]; t.g = make("g", { class: "tag " + p.id }, this.gTags);
        t.r = make("rect", { x: -23, y: 0, width: 46, height: 23 }, t.g);
        t.x = make("text", { x: 0, y: 18.5, "text-anchor": "middle" }, t.g);
      });
      this.why = make("g", { class: "why", visibility: "hidden" }, this.gTags);
      this.whyR = make("rect", { y: -12, height: 16 }, this.why);
      this.whyT = make("text", { "text-anchor": "middle" }, this.why);
      this.whyT.textContent = "paid above running cost";
      this.verdict = make("text", { class: "verdict", "text-anchor": "middle", visibility: "hidden" }, this.gEnd);
      this.night = make("polygon", { class: "night" }, this.gDark);
      this.gaps = make("path", { class: "gap" }, this.gDark);
      this.short = make("text", { class: "short", "text-anchor": "middle" }, this.gDark);
      this.short2 = make("text", { class: "short-unit", "text-anchor": "middle" }, this.gDark);
      this.short2.textContent = "GW short";
      this.slabG = make("g", { class: "slab", visibility: "hidden" }, this.gFx);
      this.slabP = make("polygon", { fill: this.hatch }, this.slabG);
      this.slabT = make("polygon", { class: "bar-gas" }, this.slabG);
      this.slash = make("polygon", { class: "slash", visibility: "hidden" }, this.gTop);
    }

    measure() {
      const b = this.svg.getBoundingClientRect();
      const W = this.W = Math.max(280, b.width), H = this.H = Math.max(140, b.height);
      this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      const small = this.small = W < 560;
      this.svg.classList.toggle("is-wide", !small);                    // bigger print, in run.css
      this.left = small ? 32 : 46;                                    // room for the £ axis
      this.u = (W - this.left) / this.span;
      this.foot = this.real ? (small ? 15 : 20) : small ? 34 : 46;
      this.base = H - this.foot;
      this.art = clamp(.62, Math.min(H * .24, this.u * 7) / 60, 2.1); // scenery scale
      this.k = (this.base - 66 * this.art - 6) / this.top;            // px per £
      // The ending: scenery, a band of who made it, names, a band of who priced it.
      const tall = 64 * this.art, names = small ? 26 : 44, edge = this.edge = small ? 16 : 40;
      const band = this.band = clamp(30, (H - tall - names - (small ? 26 : 70)) / 2, small ? 74 : 130);
      this.b1 = (H - tall - names - 2 * band) / 2 + tall; this.b2 = this.b1 + band + names;
      this.uEnd = (W - 2 * edge) / this.span;
      this.gTicks.replaceChildren();
      for (let v = this.every; v <= this.top; v += this.every) {
        const y = f1(this.y(v));
        make("line", { x1: this.left, x2: W, y1: y, y2: y }, this.gTicks);
        make("text", { x: this.left - 5, y: y + 3.5, "text-anchor": "end" }, this.gTicks).textContent = "£" + v;
        if (v + this.every > this.top) make("text", { x: this.left - 5, y: y + (small ? 14 : 17), "text-anchor": "end" }, this.gTicks).textContent = "/MWh";
      }
    }
    x(gw) { const f = this.fold.v; return blend(this.left, this.edge, f) + gw * blend(this.u, this.uEnd, f); }
    y(pounds) { return this.base - pounds * this.k; }

    /* Every spring on the stage, for the clock. */
    springs() {
      const out = [...this.lift, ...this.flip, this.price, this.reach, this.bar, this.hold, this.green, this.dark, this.fold];
      PLANTS.forEach(p => out.push(this.width[p.id], this.rise[p.id], this.tag[p.id]));
      this.scene.forEach(s => out.push(s.pop));
      return out;
    }
    run() { if (!this.raf) { this.last = 0; this.raf = requestAnimationFrame(t => this.tick(t)); } }
    tick(now) {
      this.raf = 0;
      const dt = this.last ? Math.min(.05, (now - this.last) / 1000) : 1 / 60;
      this.last = now;
      const list = this.all || (this.all = this.springs());
      for (let left = dt; left > 0; left -= 1 / 180) list.forEach(s => { if (s.busy) s.step(Math.min(left, 1 / 180)); });
      this.time += dt;
      this.follow(dt);
      this.draw();
      const busy = this.slab || list.some(s => s.busy) || this.scene.some(s => s.fall || s.rock > 0);
      if (this.seen && (busy || !calm.matches)) this.raf = requestAnimationFrame(t => this.tick(t));
    }

    /* Knock-on effects: blocks jump when the price bar reaches them; scenery pops up when there is ground under it. */
    follow(dt) {
      if (this.ripple) {
        const edge = this.reach.v;
        this.columns().forEach((c, i) => { if (c.p.id !== "gas" && edge <= c.at + .6) this.lift[i].to(1); });
        PLANTS.forEach(p => { const s = this.stretch(p.id); if (edge <= s[0] + s[1] / 2 && s[1] > .5) this.tag[p.id].to(1); });
      }
      for (const s of this.scene) { const w = this.width[s.p.id]; s.pop.to(s.place(w.v, w.t)[2] ? 1 : 0); }
      if (this.slab) { this.slab.t += dt; if (this.slab.t > 1.15) this.dropSlab(); }
      for (const s of this.scene) {
        if (s.rock > 0) s.rock = Math.max(0, s.rock - dt * 1.6);
        if (!s.fall) continue;
        if (!this.slab || s.x > this.slab.edge) s.fall.go = true;     // the ground has gone from under it
        if (!s.fall.go) continue;
        s.fall.v -= 2100 * dt; s.fall.h += s.fall.v * dt;
        if (s.fall.h <= 0) { s.fall.h = 0; s.fall.v *= -.3; if (!s.rock) s.rock = .9; if (s.fall.v < 60) s.fall = null; }
      }
    }
    dropSlab() { this.slab = null; put(this.slabG, { visibility: "hidden" }); put(this.slash, { visibility: "hidden" }); }

    stretch(id) { // [start, width] of a plant, in GW
      let at = 0;
      for (const q of PLANTS) { const w = Math.max(0, this.width[q.id].v); if (q.id === id) return [at, w]; at += w; }
    }
    columns() {
      const out = []; let at = 0;
      for (const p of PLANTS) {
        const w = Math.max(0, this.width[p.id].v);
        for (let j = 0; j < w - .02; j++) out.push({ p, j, at: at + j, w: Math.min(1, w - j) });
        at += w;
      }
      return out;
    }
    height(c, i) { // £ paid to this block, and the part that is its own running cost
      const r = this.rise[c.p.id].v, now = this.price.v;
      if (c.p.id === "gas") return [now * r, now * r];
      const own = (this.costs[c.p.id] || 0) * r, paid = own + this.lift[i].v * (now - own);
      return [c.p.clean ? blend(paid, this.strike, this.hold.v) : paid, own];
    }

    draw() {
      const { base, b1, b2, band } = this, cols = this.columns(), tops = {}, F = clamp(0, this.fold.v, 1), onStrike = this.hold.t === 1;
      const gap = this.u > 6 ? 1 : 0, cellH = this.real ? (this.small ? 7 : 10) : this.small ? 9 : 12;
      put(this.gTicks, { opacity: f2(1 - F) }); put(this.gBar, { opacity: f2(1 - F) });
      this.cols.forEach((n, i) => {
        const c = cols[i];
        if (!c) { [n.pay, n.run, n.cell].forEach(r => put(r, { visibility: "hidden" })); return; }
        const [h, own] = this.height(c, i), t = this.flip[i].v;
        const x0 = Math.round(this.x(c.at)), x1 = Math.round(this.x(c.at + c.w)) - gap, w = Math.max(0, x1 - x0);
        const H = Math.max(0, h * this.k), O = clamp(0, own * this.k, H);
        (tops[c.p.id] = tops[c.p.id] || []).push(h);
        const kind = t > .5 ? "gas" : c.p.clean ? (onStrike ? "fixed" : "over") : c.p.id;
        put(n.pay, { visibility: "visible", x: x0, width: w, y: f1(blend(base - H, b2, t)), height: f1(Math.max(0, blend(H, band, t))), class: "pay " + kind });
        const fill = kind === "over" ? this.hatch : "";
        if (n.pay._fill !== fill) { n.pay._fill = fill; if (fill) n.pay.setAttribute("fill", fill); else n.pay.removeAttribute("fill"); }
        put(n.run, { visibility: c.p.clean && t < .3 ? "visible" : "hidden", x: x0, width: w, y: f1(base - O), height: f1(O), class: "run " + c.p.id });
        put(n.cell, { visibility: "visible", x: x0, width: w, y: f1(blend(base + 3, b1, t)), height: f1(Math.max(0, blend(cellH, band, t))), class: "cell " + c.p.id });
      });

      // Scenery rides on whatever its plant is standing on.
      const hang = [];
      for (const s of this.scene) {
        const [at, w] = this.stretch(s.p.id), [where, size] = s.place(w, this.width[s.p.id].t), hs = tops[s.p.id];
        const h = hs ? hs[clamp(0, Math.floor(where), hs.length - 1)] : 0, pop = Math.max(0, s.pop.v), k = this.art * size;
        const x = s.x = this.x(at + where), y = blend(this.y(h + (s.fall ? s.fall.h : 0)), b1, F);
        const tilt = s.rock > .02 && !s.fall ? Math.sin(s.rock * 26) * s.rock * 6 : 0;
        put(s.g, { transform: `translate(${f1(x)} ${f1(y)}) rotate(${f1(tilt)}) scale(${f2(k)} ${Math.round(k * pop * 1000) / 1000})`, visibility: pop < .02 ? "hidden" : "visible" });
        if (s.blades) { if (!calm.matches) s.turn += this.gust * s.pace; put(s.blades, { transform: `rotate(${f1(s.turn % 360)})` }); }
        if (s.puffs) s.puffs.forEach(q => {
          const t = calm.matches ? q.i / 5 : (this.time * .32 + q.i / 5 + (q.x > -10 ? .1 : 0)) % 1;
          put(q.n, { cx: f1(q.x + t * t * 16), cy: f1(-54 - t * 26 * this.smoke), r: f1((1.8 + t * 6) * this.smoke), opacity: f2((1 - t) * .6) });
        });
        if (s.kind === "pylon") hang.push([x, y - 38 * k * pop, y - 47 * k * pop, k, pop]);
      }
      if (hang.length === 2 && hang[1][4] > .5) {
        const [a, b] = hang, sag = 7 * this.art, [la, lw] = this.stretch("other"), l = this.x(la), r = this.x(la + lw);
        const line = (x1, y1, x2, y2) => `M${f1(x1)} ${f1(y1)}Q${f1((x1 + x2) / 2)} ${f1((y1 + y2) / 2 + sag)} ${f1(x2)} ${f1(y2)}`;
        put(this.cable, { visibility: "visible", d: [[13, 1], [10, 2]].map(([o, q]) => line(a[0] + o * a[3], a[q] + 4 * a[3], b[0] - o * b[3], b[q] + 4 * b[3]) + line(l, a[q] + 9 * a[3], a[0] - o * a[3], a[q] + 4 * a[3]) + line(b[0] + o * b[3], b[q] + 4 * b[3], r, b[q] + 9 * b[3])).join("") });
      } else put(this.cable, { visibility: "hidden" });

      this.drawPrice(F, onStrike);
      this.drawDark();
      this.drawEnding(F);
    }

    // The price bar, and the tags that say what each plant is paid.
    drawPrice(F, onStrike) {
      const { base } = this, thick = this.small ? 5 : 7, py = this.y(this.price.v);
      const [gasAt, gasW] = this.stretch("gas"), [nucAt, nucW] = this.stretch("nuclear"), clean = nucAt + nucW, all = gasAt + gasW, cleanEnd = this.x(clean);
      const from = onStrike ? cleanEnd : this.x(clamp(0, this.reach.v, this.span)), end = this.x(all);
      put(this.barLine, { x: f1(from), y: f1(py - thick / 2), width: f1(Math.max(0, end - from)), height: thick, opacity: f2(clamp(0, this.bar.v, 1)) });
      put(this.barGreen, { x: f1(this.x(0)), y: f1(this.y(blend(this.price.v, this.strike, this.hold.v)) - thick / 2), width: f1(Math.max(0, (cleanEnd - this.x(0)) * clamp(0, this.green.v, 1))), height: thick, visibility: onStrike ? "visible" : "hidden" });
      const z = this.small ? .92 : 1.25;
      const now = Math.abs(this.price.v - this.price.t) < .6 ? this.price.t : this.price.v;
      PLANTS.forEach(p => {
        const t = this.tag[p.id], [at, w] = this.stretch(p.id), v = Math.max(0, t.v) * (1 - F), fixed = p.clean && onStrike, pays = fixed ? this.strike : now;
        let mid = this.x(at + w / 2), show = w * this.u >= 38, y = this.y(pays) + thick / 2 + 5;
        if (this.real) { // one tag for the contracts, and one for the market: a flag on the end of the bar if there's room
          if (p.id === "gas") {
            show = true;
            if (end + 46 * z <= this.W) { mid = end + 23 * z; y = clamp(2, py - 11.5 * z, base - 23 * z + thick / 2); } else { mid = end - 26 * z; y = Math.min(y, base - 25 * z); }
          } else if (p.id === "wind") { show = fixed; mid = this.x(clean / 2); y = Math.min(y, base - 25 * z); }
          else show = false;
        } else mid = Math.max(mid, this.left + 24 * z);
        put(t.g, { visibility: v > .02 && show ? "visible" : "hidden", transform: `translate(${f1(mid)} ${f1(y)}) scale(${f2(z * v)})`, class: "tag " + (fixed ? "is-fixed" : "") });
        words(t.x, "£" + Math.round(pays));
        if (this.real) return;
        put(this.names[p.id], { x: f1(p.id === "solar" ? Math.max(this.x(at + w / 2), this.x(0) + (this.small ? 14 : 0)) : this.x(at + w / 2)), y: f1(blend(base + (this.small ? 25 : 34), this.b1 + this.band + (this.small ? 16 : 26), F)), opacity: w > .6 ? 1 : 0 });
      });
      if (this.real) { [this.why, ...Object.values(this.names)].forEach(n => put(n, { visibility: "hidden" })); return; }
      // What the stripes are, written on them.
      const own = this.y(this.costs.nuclear || 0), room = own - py, seen = onStrike || F > .02 ? 0 : clamp(0, (this.lift[0].v - .6) / .3, 1);
      const wide = this.small ? 146 : 190;
      put(this.why, { visibility: seen > .02 && room > (this.small ? 46 : 60) ? "visible" : "hidden", opacity: f2(seen), transform: `translate(${f1((this.x(0) + cleanEnd) / 2)} ${f1(Math.min(own - 10, py + room * .72))})` });
      put(this.whyR, { x: -wide / 2, width: wide });
      this.drawSlab(cleanEnd, thick);
    }

    drawDark() {
      const lit = this.dark.v, W = this.W, H = this.H, lean = H * .14, x = this.left + lit * this.u;
      if (x > W) { put(this.gDark, { visibility: "hidden" }); return; }
      put(this.gDark, { visibility: "visible" });
      put(this.night, { points: `${f1(x + lean)},0 ${W + 2},0 ${W + 2},${H} ${f1(x)},${H}` });
      let d = ""; const h = this.small ? 9 : 12, y = this.base + 3, at = i => Math.round(this.left + i * this.u);
      for (let i = Math.max(0, Math.ceil(lit - .02)); i < this.span; i++) d += `M${at(i) + .5} ${y + .5}h${Math.max(2, at(i + 1) - at(i) - 2)}v${h - 1}H${at(i) + .5}Z`;
      put(this.gaps, { d });
      const room = W - x - lean * .6, size = clamp(38, room * .5, this.small ? 92 : 190), cx = x + lean * .55 + room / 2, cy = this.base * .5 + size * .3;
      const n = Math.max(0, Math.round(this.span - lit));
      put(this.short, { x: f1(cx), y: f1(cy), "font-size": f1(size), opacity: room > 46 && n > 0 ? 1 : 0 });
      put(this.short2, { x: f1(cx), y: f1(cy + (this.small ? 16 : 24)), opacity: room > 60 && n > 0 ? 1 : 0 });
      words(this.short, String(n));
    }

    // The part of the price above the contract, cut off and pulled out from under everything standing on it.
    drawSlab(cleanEnd, thick) {
      if (!this.slab) return;
      const t = this.slab.t, y1 = this.y(this.slab.from), y2 = this.y(this.slab.to), lean = (y2 - y1) * .16;
      const go = t < .2 ? 0 : (t - .2) / .8, slide = go * go * (this.W * .3 + cleanEnd), x0 = this.left;
      this.slab.edge = cleanEnd - slide;
      put(this.slabG, { visibility: "visible", transform: `translate(${f1(-slide)} ${f1(go * go * 30)}) rotate(${f1(-go * 7)} 0 ${f1(y2)})`, opacity: f2(clamp(0, 1.4 - go * 1.1, 1)) });
      put(this.slabP, { points: `${x0},${f1(y1)} ${f1(cleanEnd + lean / 2)},${f1(y1)} ${f1(cleanEnd - lean / 2)},${f1(y2)} ${x0},${f1(y2)}` });
      put(this.slabT, { points: `${x0},${f1(y1 - thick / 2)} ${f1(cleanEnd + lean / 2)},${f1(y1 - thick / 2)} ${f1(cleanEnd + lean / 2)},${f1(y1 + thick / 2)} ${x0},${f1(y1 + thick / 2)}` });
      const s = clamp(0, t / .14, 1), top = y1 - 60 * this.art, bot = this.base + 8, ln = (bot - top) * .16, sx = cleanEnd + ln * .6;
      put(this.slash, { visibility: t < .42 ? "visible" : "hidden", opacity: f1(clamp(0, (.42 - t) / .2, 1)),
        points: `${f1(sx)},${f1(top)} ${f1(sx + 4)},${f1(top)} ${f1(sx - ln * s + 2)},${f1(top + (bot - top) * s)} ${f1(sx - ln * s)},${f1(top + (bot - top) * s)}` });
    }

    // Words on the two bands of the ending.
    drawEnding(F) {
      const on = clamp(0, (F - .7) / .3, 1);
      put(this.gEnd, { visibility: on > 0 ? "visible" : "hidden", opacity: f2(on) });
      if (!on) return;
      const size = Math.min(this.band * .6, this.small ? 30 : 58), y = this.b1 + this.band / 2 + size * .36;
      PLANTS.forEach(p => { const [at, w] = this.stretch(p.id); put(this.count[p.id], { x: f1(this.x(at + w / 2)), y: f1(y), "font-size": f1(size) }); words(this.count[p.id], String(Math.round(w))); });
      const big = Math.min(this.band * .62, (this.W - 2 * this.edge) / 11.2);
      put(this.verdict, { visibility: "inherit", x: f1(this.W / 2), y: f1(this.b2 + this.band / 2 + big * .36), "font-size": f1(big) });
      words(this.verdict, `Gas set the price of all ${this.span}`);
    }

    /* ---- What the page asks of it ---- */
    power(id, gw) { // switch a plant on, or off with 0. Returns the GW now on.
      this.width[id].to(gw); this.rise[id].to(gw ? 1 : 0);
      const lit = PLANTS.reduce((n, q) => n + this.width[q.id].t, 0);
      this.dark.to(lit >= this.span ? this.span * 1.35 : lit);
      this.run();
      return lit;
    }
    showGas() { this.bar.to(1); this.reach.set(this.span - this.width.gas.t); this.tag.gas.to(1); this.run(); }
    payAll() { this.ripple = true; this.reach.to(0); if (calm.matches) this.follow(0); this.run(); }
    setPrice(v) { this.price.to(v); if (!this.real) this.smoke = v > 150 ? 1.5 : 1; this.run(); }
    // Clean power on to a fixed price, or back off it with null.
    contract(strike) {
      if (strike === null) { this.hold.to(0); this.green.to(0); this.dropSlab(); this.scene.forEach(s => { s.fall = null; }); this.run(); return; }
      const from = this.price.v, already = this.hold.t === 1;
      this.strike = strike; this.ripple = false;
      if (already) { this.run(); return; }
      if (!calm.matches && from > strike + 8) {
        this.hold.set(1); this.slab = { t: 0, from, to: strike, edge: 1e4 };
        this.scene.forEach(s => { if (s.p.clean) s.fall = { h: from - strike, v: 0 }; });
      } else this.hold.to(1);
      this.green.set(0).to(1);
      this.run();
    }
    // The ending: the stations stand on what they made, and all they were paid turns into one slab of gas.
    finish() {
      this.dropSlab(); this.ripple = false;
      this.fold.to(1); this.flip.forEach((s, i) => s.to(1, i * .014));
      this.run();
    }
    reset(price) {
      this.dropSlab(); this.ripple = false; this.smoke = 1;
      this.fold.set(0); this.hold.set(0); this.green.set(0); this.bar.set(0); this.reach.set(this.span); this.price.set(price);
      this.flip.forEach(s => s.set(0)); this.lift.forEach(s => s.set(0)); this.scene.forEach(s => { s.fall = null; s.rock = 0; });
      PLANTS.forEach(p => { this.tag[p.id].set(0); this.width[p.id].set(0); this.rise[p.id].set(0); });
      this.dark.set(this.span * 1.2);
      this.run();
    }
  }

  return { Stage, PLANTS, sculpt, paint, make, put, words, clamp, f1, calm };
})();
