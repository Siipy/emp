/* Draws the member map: the twelve UK regions, shaded by how many members each has, with a
   scatter of green dots inside. Where a dot sits means nothing; the dots only show how many.
   Needs assets/uk-map.js. UKMapView.draw(svg, counts, { onHover(code|null, evt) }) where counts is {NE: 12, ...}.
   Regions missing from counts are drawn empty ("not enough members to show yet"). */
(function () {
  "use strict";
  const NS = "http://www.w3.org/2000/svg";
  const M = window.UK_MAP;
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  function rings(d) { return d.split("Z").filter(Boolean).map(r => r.slice(1).split("L").map(p => p.split(" ").map(Number))); }
  function inside(pt, ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < (xj - xi) * (pt[1] - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function el(name, attrs, parent) { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; }
  function dots(region, n) {
    const rs = rings(region.d), rand = rng(hash(region.c)), out = [];
    // the biggest ring gets most dots (islands get few)
    const box = rs.map(r => { const xs = r.map(p => p[0]), ys = r.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; });
    const area = box.map(b => (b[2] - b[0]) * (b[3] - b[1])), big = area.indexOf(Math.max(...area));
    let guard = 0;
    while (out.length < n && guard++ < n * 80) {
      const i = rand() < .92 ? big : Math.floor(rand() * rs.length), b = box[i];
      const p = [b[0] + rand() * (b[2] - b[0]), b[1] + rand() * (b[3] - b[1])];
      if (inside(p, rs[i])) out.push(p);
    }
    return out;
  }
  function draw(svg, counts, opts) {
    opts = opts || {};
    svg.setAttribute("viewBox", `0 0 ${M.w} ${M.h}`);
    svg.textContent = "";
    const max = Math.max(1, ...Object.values(counts));
    const g = el("g", {}, svg), dg = el("g", { "aria-hidden": "true", "pointer-events": "none" }, svg);
    for (const r of M.regions) {
      const n = counts[r.c] || 0;
      const p = el("path", { d: r.d, class: "ukr" + (n ? "" : " ukr-empty"), "data-c": r.c, tabindex: "-1" }, g);
      if (n) p.style.fillOpacity = (.18 + .5 * Math.sqrt(n / max)).toFixed(2);
      if (opts.onHover) {
        p.addEventListener("pointermove", e => opts.onHover(r.c, e));
        p.addEventListener("pointerleave", () => opts.onHover(null));
        p.addEventListener("click", e => opts.onHover(r.c, e));
      }
      if (n) {
        const k = Math.min(70, Math.max(2, Math.round(Math.sqrt(n) * 3)));
        for (const [x, y] of dots(r, k)) el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: opts.mini ? 4.5 : 3.6, class: "ukd" }, dg);
      }
    }
  }
  window.UKMapView = { draw, names: Object.fromEntries(M.regions.map(r => [r.c, r.n])) };
})();
