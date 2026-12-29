/* Who sets the price? The visitor runs an average hour of Britain's electricity.
   The words are in index.html. The numbers are here, and every one is sourced at the foot of the page. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  const track = (name, details) => { if (window.track) window.track(name, details); };

  /* ---------- The model ---------- */
  // gw: average output in 2025. run: what one more MWh costs to make, in £. Cheapest first, as the auction sorts them.
  const PLANTS = [
    { id: "solar", label: "Solar", gw: 2, run: 0, clean: true },
    { id: "wind", label: "Wind", gw: 10, run: 3, clean: true },
    { id: "nuclear", label: "Nuclear", gw: 4, run: 10, clean: true },
    { id: "other", label: "Imports etc", gw: 8, run: 0 },
    { id: "gas", label: "Gas", gw: 9, run: null } // gas runs at the market price, because it is the plant that sets it
  ];
  const NEED = PLANTS.reduce((n, p) => n + p.gw, 0);              // 33 GW
  const CLEAN = PLANTS.reduce((n, p) => n + (p.clean ? p.gw : 0), 0); // 16 GW
  const PRICE_2025 = 81, PRICE_NOV = 200, FIXED = 80;             // £ per MWh
  const hourCost = (price, fixed) => (fixed ? CLEAN * fixed + (NEED - CLEAN) * price : NEED * price) / 1000; // £m

  /* ---------- Small tools ---------- */
  const NS = "http://www.w3.org/2000/svg";
  const make = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.append(n);
    return n;
  };
  const put = (n, attrs) => { for (const k in attrs) { const v = String(attrs[k]); if (n["_" + k] !== v) { n["_" + k] = v; n.setAttribute(k, v); } } };
  const clamp = (a, x, b) => Math.max(a, Math.min(b, x));
  const f1 = n => Math.round(n * 10) / 10;

  // A value on a spring: smooth, interruptible, and instant when the visitor prefers less motion.
  class Spring {
    constructor(v, stiff = 150, damp = 20) { this.v = this.t = v; this.s = 0; this.k = stiff; this.c = damp; }
    to(t) { this.t = t; if (calm.matches) { this.v = t; this.s = 0; } return this; }
    set(v) { this.v = this.t = v; this.s = 0; return this; }
    step(dt) { this.s += (-this.k * (this.v - this.t) - this.c * this.s) * dt; this.v += this.s * dt; }
    get busy() { return Math.abs(this.v - this.t) > .002 || Math.abs(this.s) > .01; }
  }

  /* ---------- Scenery: flat shapes, standing on y = 0, about 60 units tall ---------- */
  const BLADE = "M0 0 L-2.4 -4.4 L-.7 -23 L.9 -23 L2 -3.6 Z";
  const ART = {
    turbine: g => {
      make("polygon", { points: "-1.1,-41 1.1,-41 2.5,0 -2.5,0" }, g);
      const b = make("g", { class: "blades" }, make("g", { transform: "translate(0 -42)" }, g));
      [0, 120, 240].forEach(a => make("path", { d: BLADE, transform: `rotate(${a})` }, b));
      make("circle", { r: 2.4, cy: -42 }, g);
      return { blades: b };
    },
    sun: g => {
      make("circle", { r: 5.6, cy: -40 }, g);
      make("path", { d: "M-6 0 L-2 -9 M5 0 L1 -9", class: "wire" }, g);
      make("polygon", { points: "-9.6,-6.5 -5.4,-22 9.6,-22 5.4,-6.5" }, g);
      make("path", { d: "M-7.6 -14.2 H7.6 M2.2 -22 L-2 -6.5", class: "seam thin" }, g);
    },
    reactor: g => {
      make("path", { d: "M-15 0 V-19 A11 11 0 0 1 7 -19 V0 Z" }, g);
      make("path", { d: "M-15 -18.5 H7", class: "seam" }, g);
      make("rect", { x: 8.2, y: -14, width: 13, height: 14 }, g);
      make("rect", { x: -20.4, y: -33, width: 3, height: 33 }, g);
    },
    pylon: g => {
      make("path", { d: "M-9 0 L-2 -50 L0 -55 L2 -50 L9 0 M-7.6 -10 L5.4 -24 M7.6 -10 L-5.4 -24 M-5.6 -24 L3.4 -38 M5.6 -24 L-3.4 -38 M-13 -38 H13 M-10 -47 H10", class: "wire" }, g);
      make("path", { d: "M-13 -38 v4 M13 -38 v4 M-10 -47 v4 M10 -47 v4", class: "wire" }, g);
    },
    station: g => {
      make("polygon", { points: "-34,0 -34,-17 -14,-22 -14,-17 6,-22 6,-17 20,-17 20,0" }, g);
      make("polygon", { points: "-26,-19 -24.8,-52 -19.2,-52 -18,-19" }, g);
      make("polygon", { points: "-6,-19 -4.8,-52 .8,-52 2,-19" }, g);
      make("path", { d: "M-24.9 -46 H-19.1 M-4.9 -46 H.9", class: "seam" }, g);
      make("path", { d: "M23 0 V-10 A7 7 0 0 1 37 -10 V0 Z" }, g);
      const puffs = [];
      [-22, -2].forEach(x => { for (let i = 0; i < 5; i++) puffs.push({ x, i, n: make("circle", { class: "puff" }, g) }); });
      return { puffs };
    }
  };
  // Where each piece stands, in GW from the start of its own plant.
  const SET = {
    solar: [["sun", 1, 1]],
    wind: [["turbine", 1.4, .88], ["turbine", 3.9, 1.04], ["turbine", 6.3, .8], ["turbine", 8.7, .98]],
    nuclear: [["reactor", 2.05, .98]],
    other: [["pylon", 2, .94], ["pylon", 6, .94]],
    gas: [["station", 4.4, 1]]
  };

  /* ---------- The stage ---------- */
  class Stage {
    constructor(svg, { span, top }) {
      this.svg = svg; this.span = span; this.top = top; // GW across, £ at full height
      this.need = span;
      this.width = {}; this.rise = {}; this.tag = {};
      PLANTS.forEach(p => {
        this.width[p.id] = new Spring(0, 120, 19);
        this.rise[p.id] = new Spring(0, 130, 17);  // running-cost column growing out of the ground
        this.tag[p.id] = new Spring(0, 260, 20);
      });
      this.lift = Array.from({ length: 60 }, () => new Spring(0, 190, 22)); // each block's ride from its own cost up to the price
      this.price = new Spring(PRICE_2025, 60, 13);
      this.reach = new Spring(span, 70, 16);       // left end of the price bar, in GW
      this.bar = new Spring(0, 200, 26);
      this.fixed = null;                           // £, once clean power is on contracts
      this.green = new Spring(0, 90, 18);
      this.dark = new Spring(0, 70, 15);
      this.slab = null; this.time = 0; this.gust = 1; this.smoke = 1;
      this.build();
      this.raf = 0; this.last = 0; this.seen = true;
      new ResizeObserver(() => { this.measure(); this.draw(); }).observe(svg);
      new IntersectionObserver(e => { this.seen = e[0].isIntersecting; if (this.seen) this.run(); }).observe(svg);
      this.measure(); this.draw(); this.run();
    }

    build() {
      const s = this.svg, id = s.id;
      const defs = make("defs", {}, s);
      const hatch = make("pattern", { id: id + "-hatch", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(38)" }, defs);
      make("rect", { width: 6, height: 6, class: "hatch-bg" }, hatch);
      make("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "hatch-line" }, hatch);
      this.hatch = `url(#${id}-hatch)`;
      this.gTicks = make("g", { class: "ticks" }, s);
      this.gCols = make("g", { class: "cols" }, s);
      this.gFx = make("g", { class: "fx" }, s);
      this.gScene = make("g", { class: "scene" }, s);
      this.cable = make("path", { class: "wire cable" }, this.gScene);
      this.gBar = make("g", { class: "pricebar" }, s);
      this.gTrack = make("g", { class: "track" }, s);
      this.gTags = make("g", { class: "tags" }, s);
      this.gDark = make("g", { class: "dark" }, s);
      this.gTop = make("g", { class: "fx" }, s);

      this.cols = Array.from({ length: 60 }, () => ({
        pay: make("rect", { class: "pay" }, this.gCols), run: make("rect", { class: "run" }, this.gCols),
        cell: make("rect", { class: "cell" }, this.gTrack)
      }));
      this.scene = [];
      PLANTS.forEach(p => SET[p.id].forEach(([kind, at, size]) => {
        const g = make("g", { class: "bit " + kind }, this.gScene);
        const parts = ART[kind](g) || {};
        this.scene.push({ p, kind, at, size, g, pop: new Spring(0, 190, 15), turn: at * 40, ...parts });
      }));
      this.barLine = make("rect", { class: "bar-gas" }, this.gBar);
      this.barGreen = make("rect", { class: "bar-green" }, this.gBar);
      this.names = {};
      PLANTS.forEach(p => {
        const n = this.names[p.id] = make("text", { class: "name", "text-anchor": "middle" }, this.gTrack);
        n.textContent = p.label;
        const t = this.tag[p.id]; t.g = make("g", { class: "tag " + p.id }, this.gTags);
        t.r = make("rect", { x: -23, y: 0, width: 46, height: 23 }, t.g);
        t.x = make("text", { x: 0, y: 18.5, "text-anchor": "middle" }, t.g);
      });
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
      this.small = W < 560;
      this.left = this.small ? 32 : 46;                             // room for the £ axis
      this.u = (W - this.left) / this.span;
      this.foot = this.small ? 34 : 46;
      this.base = H - this.foot;
      this.art = clamp(.62, Math.min(H * .24, this.u * 7) / 60, 2.1); // scenery scale
      this.k = (this.base - 66 * this.art - 6) / this.top;          // px per £
      this.gTicks.replaceChildren();
      for (let v = 50; v <= this.top; v += 50) {
        const y = this.y(v);
        make("line", { x1: this.left, x2: W, y1: y, y2: y }, this.gTicks);
        const t = make("text", { x: this.left - 5, y: y + 3.5, "text-anchor": "end" }, this.gTicks); t.textContent = "£" + v;
      }
    }
    x(gw) { return this.left + gw * this.u; }
    y(pounds) { return this.base - pounds * this.k; }

    /* Every spring on the stage, for the clock. */
    *springs() {
      for (const p of PLANTS) { yield this.width[p.id]; yield this.rise[p.id]; yield this.tag[p.id]; }
      yield* this.lift; yield this.price; yield this.reach; yield this.bar; yield this.green; yield this.dark;
      for (const s of this.scene) yield s.pop;
    }
    run() { if (!this.raf) { this.last = 0; this.raf = requestAnimationFrame(t => this.tick(t)); } }
    tick(now) {
      this.raf = 0;
      const dt = this.last ? Math.min(.05, (now - this.last) / 1000) : 1 / 60;
      this.last = now;
      const list = [...this.springs()];
      for (let left = dt; left > 0; left -= 1 / 180) list.forEach(s => s.step(Math.min(left, 1 / 180)));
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
        this.columns().forEach((c, i) => { if (!c.p.clean && c.p.id !== "other") return; if (edge <= c.at + .6) this.lift[i].to(1); });
        PLANTS.forEach(p => { const s = this.span_(p); if (edge <= s[0] + s[1] / 2 && s[1] > .5) this.tag[p.id].to(1); });
      }
      for (const s of this.scene) s.pop.to(this.width[s.p.id].v >= Math.min(s.at + .5, this.width[s.p.id].t || 99) ? 1 : 0);
      if (this.slab) { this.slab.t += dt; if (this.slab.t > 1.15) { this.slab = null; put(this.slabG, { visibility: "hidden" }); put(this.slash, { visibility: "hidden" }); } }
      for (const s of this.scene) {
        if (s.rock > 0) s.rock = Math.max(0, s.rock - dt * 1.6);
        if (!s.fall) continue;
        if (!this.slab || s.x > this.slab.edge) s.fall.go = true;   // the ground has gone from under it
        if (!s.fall.go) continue;
        s.fall.v -= 2100 * dt; s.fall.h += s.fall.v * dt;
        if (s.fall.h <= 0) { s.fall.h = 0; s.fall.v *= -.3; if (!s.rock) s.rock = .9; if (s.fall.v < 60) s.fall = null; }
      }
    }

    span_(p) { // [start, width] of a plant, in GW
      let at = 0;
      for (const q of PLANTS) { if (q === p) return [at, this.width[q.id].v]; at += Math.max(0, this.width[q.id].v); }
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
      const p = c.p, r = this.rise[p.id].v;
      if (p.id === "gas") return [this.price.v * r, this.price.v * r];
      const own = p.run * r;
      if (this.fixed && p.clean) return [this.fixed, own];
      return [own + this.lift[i].v * (this.price.v - own), own];
    }

    draw() {
      const { base } = this, cols = this.columns(), tops = {};
      const gap = this.u > 8 ? 1 : 0;
      this.cols.forEach((n, i) => {
        const c = cols[i];
        if (!c) { put(n.pay, { visibility: "hidden" }); put(n.run, { visibility: "hidden" }); put(n.cell, { visibility: "hidden" }); return; }
        const [h, own] = this.height(c, i);
        const x0 = Math.round(this.x(c.at)), x1 = Math.round(this.x(c.at + c.w)) - gap, w = Math.max(0, x1 - x0);
        const H = Math.max(0, h * this.k), O = clamp(0, own * this.k, H);
        (tops[c.p.id] = tops[c.p.id] || []).push(h);
        const kind = c.p.id === "gas" || c.p.id === "other" ? c.p.id : this.fixed ? "fixed" : "over";
        put(n.pay, { visibility: "visible", x: x0, width: w, y: f1(base - H), height: f1(H), class: "pay " + kind, fill: kind === "over" ? this.hatch : "" });
        if (kind !== "over") n.pay.removeAttribute("fill"), n.pay._fill = "";
        put(n.run, { visibility: kind === "over" || kind === "fixed" ? "visible" : "hidden", x: x0, width: w, y: f1(base - O), height: f1(O), class: "run " + c.p.id });
        put(n.cell, { visibility: "visible", x: x0, width: w, y: base + 3, height: this.small ? 9 : 12, class: "cell " + c.p.id });
      });

      // Scenery rides on whatever its plant is standing on.
      const hang = [];
      for (const s of this.scene) {
        const [at, w] = this.span_(s.p), hs = tops[s.p.id];
        const j = clamp(0, Math.floor(s.at), (hs ? hs.length : 1) - 1);
        const h = hs ? hs[j] : 0, pop = Math.max(0, s.pop.v), k = this.art * s.size;
        const x = s.x = this.x(at + Math.min(s.at, w)), y = this.y(h + (s.fall ? s.fall.h : 0));
        const tilt = s.rock > .02 && !s.fall ? Math.sin(s.rock * 26) * s.rock * 6 : 0;
        put(s.g, { transform: `translate(${f1(x)} ${f1(y)}) rotate(${f1(tilt)}) scale(${f1(k * 100) / 100} ${Math.round(k * pop * 1000) / 1000})`, visibility: pop < .02 ? "hidden" : "visible" });
        if (s.blades) { if (!calm.matches) s.turn += this.gust * (1.5 + (s.at % 1.3) * .5); put(s.blades, { transform: `rotate(${f1(s.turn % 360)})` }); }
        if (s.puffs) s.puffs.forEach(q => {
          const t = calm.matches ? q.i / 5 : (this.time * .32 + q.i / 5 + (q.x > -10 ? .1 : 0)) % 1;
          put(q.n, { cx: f1(q.x + t * t * 16), cy: f1(-54 - t * 26 * this.smoke), r: f1((1.8 + t * 6) * this.smoke), opacity: f1((1 - t) * 6) / 10 });
        });
        if (s.kind === "pylon") hang.push([x, y - 38 * k * pop, y - 47 * k * pop, k, pop]);
      }
      if (hang.length === 2 && hang[1][4] > .5) {
        const [a, b] = hang, sag = 7 * this.art, [la, lw] = this.span_(PLANTS[3]), l = this.x(la), r = this.x(la + lw);
        const line = (x1, y1, x2, y2) => `M${f1(x1)} ${f1(y1)} Q${f1((x1 + x2) / 2)} ${f1((y1 + y2) / 2 + sag)} ${f1(x2)} ${f1(y2)}`;
        put(this.cable, { visibility: "visible", d: [[13, 1], [10, 2]].map(([o, q]) => line(a[0] + o * a[3], a[q] + 4 * a[3], b[0] - o * b[3], b[q] + 4 * b[3]) + line(l, a[q] + 9 * a[3], a[0] - o * a[3], a[q] + 4 * a[3]) + line(b[0] + o * b[3], b[q] + 4 * b[3], r, b[q] + 9 * b[3])).join("") });
      } else put(this.cable, { visibility: "hidden" });

      // The price bar, and what each plant is paid.
      const thick = this.small ? 5 : 7, py = this.y(this.price.v), bx = this.x(clamp(0, this.reach.v, this.span)), on = this.bar.v;
      const end = this.x(this.span_(PLANTS[4])[0] + this.width.gas.v);
      put(this.barLine, { x: f1(bx), y: f1(py - thick / 2), width: f1(Math.max(0, end - bx)), height: thick, opacity: f1(on * 10) / 10 });
      const cleanEnd = this.x(this.span_(PLANTS[2])[0] + this.width.nuclear.v);
      put(this.barGreen, { x: this.left, y: f1(this.y(this.fixed || 0) - thick / 2), width: f1((cleanEnd - this.left) * clamp(0, this.green.v, 1)), height: thick, visibility: this.fixed ? "visible" : "hidden" });
      PLANTS.forEach(p => {
        const t = this.tag[p.id], [at, w] = this.span_(p), v = Math.max(0, t.v), fx = this.fixed && p.clean;
        const wide = w * this.u >= 38, z = this.small ? .92 : 1.25;
        const y = this.y(fx ? this.fixed : this.price.v) + thick / 2 + 5;
        put(t.g, { visibility: v > .02 && wide ? "visible" : "hidden", transform: `translate(${f1(this.x(at + w / 2))} ${f1(y)}) scale(${f1(z * v * 100) / 100})`, class: "tag " + (fx ? "is-fixed" : "") });
        const txt = "£" + Math.round(fx ? this.fixed : this.price.v); if (t.x.textContent !== txt) t.x.textContent = txt;
        put(this.names[p.id], { x: f1(p.id === "solar" ? Math.max(this.x(at + w / 2), this.small ? this.left + 14 : 0) : this.x(at + w / 2)), y: base + (this.small ? 25 : 34), opacity: w > .6 ? 1 : 0 });
      });

      this.drawDark();
      this.drawSlab(cleanEnd, thick);
    }

    drawDark() {
      const lit = this.dark.v, W = this.W, H = this.H, lean = H * .14, x = this.x(lit);
      if (x > W) { put(this.gDark, { visibility: "hidden" }); return; }
      put(this.gDark, { visibility: "visible" });
      put(this.night, { points: `${f1(x + lean)},0 ${W + 2},0 ${W + 2},${H} ${f1(x)},${H}` });
      let d = ""; const h = this.small ? 9 : 12, y = this.base + 3;
      for (let i = Math.ceil(lit - .02); i < this.need; i++) { const a = Math.round(this.x(i)) + .5; d += `M${a} ${y + .5}h${Math.max(2, Math.round(this.x(i + 1)) - Math.round(this.x(i)) - 2)}v${h - 1}H${a}Z`; }
      put(this.gaps, { d });
      const room = W - x - lean * .6, size = clamp(38, room * .5, this.small ? 92 : 190), cx = x + lean * .55 + room / 2, cy = this.base * .5 + size * .3;
      const n = Math.max(0, Math.round(this.need - lit));
      put(this.short, { x: f1(cx), y: f1(cy), "font-size": f1(size), opacity: room > 46 && n > 0 ? 1 : 0 });
      put(this.short2, { x: f1(cx), y: f1(cy + (this.small ? 16 : 24)), opacity: room > 60 && n > 0 ? 1 : 0 });
      if (this.short.textContent !== String(n)) this.short.textContent = n;
    }

    // The part of the price above the contract, cut off and pulled out from under everything standing on it.
    drawSlab(cleanEnd, thick) {
      if (!this.slab) return;
      const t = this.slab.t, y1 = this.y(this.slab.from), y2 = this.y(this.slab.to), lean = (y2 - y1) * .16;
      const go = t < .2 ? 0 : (t - .2) / .8, slide = go * go * (this.W * .3 + cleanEnd), x0 = this.left;
      this.slab.edge = cleanEnd - slide;
      put(this.slabG, { visibility: "visible", transform: `translate(${f1(-slide)} ${f1(go * go * 30)}) rotate(${f1(-go * 7)} 0 ${f1(y2)})`, opacity: f1(clamp(0, 1.4 - go * 1.1, 1) * 100) / 100 });
      put(this.slabP, { points: `${x0},${f1(y1)} ${f1(cleanEnd + lean / 2)},${f1(y1)} ${f1(cleanEnd - lean / 2)},${f1(y2)} ${x0},${f1(y2)}` });
      put(this.slabT, { points: `${x0},${f1(y1 - thick / 2)} ${f1(cleanEnd + lean / 2)},${f1(y1 - thick / 2)} ${f1(cleanEnd + lean / 2)},${f1(y1 + thick / 2)} ${x0},${f1(y1 + thick / 2)}` });
      const s = clamp(0, t / .14, 1), top = y1 - 60 * this.art, bot = this.base + 8, ln = (bot - top) * .16;
      put(this.slash, { visibility: t < .42 ? "visible" : "hidden", opacity: f1(clamp(0, (.42 - t) / .2, 1) * 10) / 10,
        points: `${f1(cleanEnd + ln * .6)},${f1(top)} ${f1(cleanEnd + ln * .6 + 4)},${f1(top)} ${f1(cleanEnd + ln * .6 - ln * s + 2)},${f1(top + (bot - top) * s)} ${f1(cleanEnd + ln * .6 - ln * s)},${f1(top + (bot - top) * s)}` });
    }

    /* ---- What the page asks of it ---- */
    power(id, on) {
      const p = PLANTS.find(q => q.id === id);
      this.width[id].to(on ? p.gw : 0); this.rise[id].to(on ? 1 : 0);
      const lit = PLANTS.reduce((n, q) => n + this.width[q.id].t, 0);
      this.dark.to(lit >= this.need ? this.need * 1.35 : lit);
      this.run();
      return lit;
    }
    showGas() { this.bar.to(1); this.reach.set(this.need - this.width.gas.t); this.tag.gas.to(1); this.run(); }
    payAll() { this.ripple = true; this.reach.to(0); if (calm.matches) this.follow(0); this.run(); }
    setPrice(v) { this.price.to(v); this.smoke = v > 150 ? 1.5 : 1; this.run(); }
    cut(fixed) {
      this.ripple = false;
      const from = this.price.v;
      this.fixed = fixed;
      if (!calm.matches) { this.slab = { t: 0, from, to: fixed, edge: 1e4 }; this.scene.forEach(s => { if (s.p.clean) s.fall = { h: from - fixed, v: 0 }; }); }
      this.reach.set(CLEAN); this.green.set(calm.matches ? 1 : 0).to(1);
      this.run();
    }
  }

  /* ---------- The hour, step by step ---------- */
  const desk = $("#desk"), stage = new Stage($("#stage"), { span: NEED, top: PRICE_NOV + 4 });
  const on = { other: true }, say = $("#runSay");
  let step = "power", guess = "", money = 0, moneyGoal = 0, moneyRaf = 0;
  stage.power("other", true);

  const pounds = m => "£" + m.toFixed(1) + "m";
  function countMoney(to, was) {
    $("#money").hidden = false; moneyGoal = to;
    $("#moneyWas").textContent = was ? "was " + pounds(was) : "";
    if (calm.matches) { money = to; $("#moneyNow").textContent = pounds(to); return; }
    const from = money, t0 = performance.now(), len = 900;
    cancelAnimationFrame(moneyRaf);
    const go = t => { const p = Math.min(1, (t - t0) / len), e = 1 - Math.pow(1 - p, 3); money = from + (to - from) * e; $("#moneyNow").textContent = pounds(money); if (p < 1) moneyRaf = requestAnimationFrame(go); };
    moneyRaf = requestAnimationFrame(go);
  }

  function show(next) {
    const hadFocus = desk.contains(document.activeElement);
    step = next; desk.dataset.step = next;
    $$("[data-when]", desk).forEach(n => { n.hidden = n.dataset.when !== next; });
    const words = $(`.say[data-when="${next}"]`);
    say.textContent = $$("h1,h2,p", words).filter(n => !n.hidden).map(n => n.textContent).join(" ");
    if (hadFocus) { const b = $(`.act-row[data-when="${next}"] button`); if (b) b.focus({ preventScroll: true }); }
  }

  $$(".sw").forEach(b => b.addEventListener("click", () => {
    if (step !== "power") return;
    const id = b.dataset.src; on[id] = !on[id];
    b.setAttribute("aria-checked", on[id]);
    const lit = stage.power(id, on[id]), cleanDone = !!(on.solar && on.wind && on.nuclear);
    $$("[data-hint]").forEach(n => { n.hidden = (n.dataset.hint === "short") !== (cleanDone && !on.gas); });
    say.textContent = lit >= NEED ? "Demand is met." : `${NEED - lit} gigawatts short.` + (cleanDone && !on.gas ? " Only gas is left." : "");
    if (lit >= NEED) { desk.classList.add("is-lit"); setTimeout(() => { if (step === "power") { stage.showGas(); show("guess"); } }, calm.matches ? 300 : 1100); }
  }));
  $$("[data-guess]").forEach(b => b.addEventListener("click", () => {
    guess = b.dataset.guess;
    $$("[data-answer]").forEach(n => { n.hidden = (n.dataset.answer === "right") !== (guess === "33"); });
    $("#youSaid").textContent = { 9: "You guessed 9.", half: "You guessed half.", 33: "You called it." }[guess];
    stage.payAll(); show("market"); countMoney(hourCost(PRICE_2025));
    track("Price game guess", { guess });
  }));
  $$("[data-go]").forEach(b => b.addEventListener("click", () => {
    const to = b.dataset.go;
    if (to === "spike") { stage.setPrice(PRICE_NOV); countMoney(hourCost(PRICE_NOV), hourCost(PRICE_2025)); }
    if (to === "cut") { stage.cut(FIXED); countMoney(hourCost(PRICE_NOV, FIXED), hourCost(PRICE_NOV)); }
    show(to);
  }));
  window.__stage = stage;
})();
