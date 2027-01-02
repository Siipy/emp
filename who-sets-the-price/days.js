/* Real days: the same stage, fed with two years of grid and price data.
   days.json is built by tools/build-price-days.py. */
(() => {
  "use strict";
  const { Stage, PLANTS, make, put, words, clamp, f1, calm } = window.PriceStage;
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const box = $("#days");
  let d, n, start, stage, at = 0, on = false, strike = 80, playing = 0;

  /* ---------- Sums ---------- */
  const DAY = 864e5, CLEAN = PLANTS.filter(p => p.clean).map(p => p.id);
  const gw = i => PLANTS.reduce((t, p) => t + d[p.id][i], 0) / 10;
  const cleanGw = i => CLEAN.reduce((t, id) => t + d[id][i], 0) / 10;
  const market = i => d.market[i] / 100;                                                   // £m, at the price in each hour
  const fixed = i => (d.market[i] - d.clean[i]) / 100 + cleanGw(i) * 24 * strike / 1000;   // £m, with clean power on contracts
  const paid = i => fixed(i) * 1000 / (gw(i) * 24);                                        // £ per MWh, across everything
  const date = i => new Date(start + i * DAY);
  const spell = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const name = i => spell.format(date(i)).replace(",", "");
  const money = m => (m < 0 ? "−" : "") + "£" + (Math.abs(m) < 9.95 ? Math.abs(m).toFixed(1) : Math.round(Math.abs(m))) + "m";

  /* ---------- Scenery that grows with the day ---------- */
  const SET = {
    solar: [["sun", w => [w / 2, clamp(.55, w / 2.2, 1.1), w > .15]]],
    wind: Array.from({ length: 9 }, (_, i) => ["turbine", w => [Math.min(1.3 + i * 2.42, Math.max(w - .4, w / 2)), [.88, 1.04, .8, .98][i % 4], w >= (i ? 1.8 + i * 2.42 : .3)]]),
    nuclear: [["reactor", w => [w / 2, clamp(.5, w / 4.4, 1.1), w > .5]]],
    other: [["pylon", w => [w * .25, clamp(.6, w / 7, .94), w > 2]], ["pylon", w => [w * .75, clamp(.6, w / 7, .94), w > 2]]],
    gas: Array.from({ length: 3 }, (_, i) => ["station", w => { const part = clamp(0, w - i * 8.2, 8.2); return [i * 8.2 + part / 2, clamp(.3, part / 8.6, .96), part > (i ? 2.4 : 1)]; }])
  };

  /* ---------- Two years on one line ---------- */
  const wrap = $("#timeline"), svg = $("#line"), pick = $("#dayPick"), L = 34, R = 10, TOP = 370; // px kept clear at each end, £ at the top
  let W = 0, H = 0, parts;
  const X = i => L + i / (n - 1) * (W - L - R), Y = p => H - 24 - p / TOP * (H - 30);
  function plot() {
    const b = wrap.getBoundingClientRect(); W = Math.max(280, b.width); H = Math.max(90, b.height);
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.replaceChildren();
    const grid = make("g", { class: "ticks" }, svg), text = (x, y, t, anchor = "start") => { make("text", { x, y, "text-anchor": anchor }, grid).textContent = t; };
    [100, 200, 300].forEach(p => { make("line", { x1: L, x2: W, y1: f1(Y(p)), y2: f1(Y(p)) }, grid); text(0, f1(Y(p) + 3.5), "£" + p); });
    make("line", { x1: L, x2: W, y1: f1(Y(0)), y2: f1(Y(0)), class: "floor" }, grid);
    for (let i = 0; i < n; i++) {
      const t = date(i); if (t.getUTCDate() !== 1 || t.getUTCMonth() % (W < 560 ? 6 : 3)) continue;
      make("line", { x1: f1(X(i)), x2: f1(X(i)), y1: f1(Y(0)), y2: f1(Y(0) + 5) }, grid);
      text(f1(X(i) + 4), H - 5, t.getUTCMonth() ? t.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" }) : String(t.getUTCFullYear()));
    }
    parts = { market: make("path", { class: "l-market" }, svg), fixed: make("path", { class: "l-fixed" }, svg) };
    parts.head = make("line", { class: "l-head", y2: f1(Y(0)) }, svg);
    parts.grip = make("rect", { class: "l-grip", width: 12, height: 20, y: f1(Y(0) - 10) }, svg);
    parts.b = make("circle", { class: "l-dot is-fixed", r: 5 }, svg); parts.a = make("circle", { class: "l-dot", r: 5 }, svg);
    const path = f => "M" + d.price.map((_, i) => `${f1(X(i))} ${f1(Y(f(i)))}`).join("L");
    put(parts.market, { d: path(i => d.price[i] / 10) });
    lines(); head();
  }
  function lines() { wrap.classList.toggle("is-on", on); put(parts.fixed, { d: on ? "M" + d.price.map((_, i) => `${f1(X(i))} ${f1(Y(paid(i)))}`).join("L") : "" }); }
  function head() {
    const x = f1(X(at)), a = f1(Y(d.price[at] / 10)), b = f1(Y(paid(at)));
    put(parts.head, { x1: x, x2: x, y1: on ? Math.min(a, b) : a }); put(parts.grip, { x: f1(x - 6) });
    put(parts.a, { cx: x, cy: a }); put(parts.b, { cx: x, cy: b, visibility: on ? "visible" : "hidden" });
  }

  /* ---------- One day ---------- */
  function go(i) {
    at = clamp(0, Math.round(i), n - 1);
    PLANTS.forEach(p => { stage.width[p.id].to(d[p.id][at] / 10); words($(`#k-${p.id}`), (d[p.id][at] / 10).toFixed(1)); });
    stage.gust = clamp(.08, d.wind[at] / 98, 2.4); stage.smoke = clamp(.55, d.gas[at] / 130, 1.5);
    stage.setPrice(d.price[at] / 10);
    const all = gw(at), share = id => Math.round(d[id][at] / 10 / all * 100), price = Math.round(d.price[at] / 10);
    words($("#dayName"), name(at));
    words($("#dayLine"), `Wind made ${share("wind")}%, gas ${share("gas")}%. Price £${price}.`);
    pick.value = at; pick.setAttribute("aria-valuetext", `${name(at)}, £${price} per megawatt-hour`);
    $$("[data-pick]").forEach(b => b.setAttribute("aria-pressed", PICKS[b.dataset.pick] === at));
    bill(); head();
  }
  function bill() {
    const a = market(at), b = fixed(at), gap = b - a;
    words($("#dayCost"), money(on ? b : a)); words($("#dayWas"), on ? "was " + money(a) : "");
    words($("#dayDiff"), !on ? "" : Math.abs(gap) < .05 ? "About the same either way." : gap < 0 ? `${money(-gap)} less than at the market price.` : `${money(gap)} more than at the market price.`);
  }
  function sums() {
    const bn = m => "£" + m.toFixed(2) + "bn";
    $$("#sums tbody tr").forEach(tr => {
      let a = 0, b = 0;
      for (let i = 0; i < n; i++) if (date(i).getUTCFullYear() === +tr.dataset.year) { a += market(i); b += fixed(i); }
      a = Math.round(a / 10) / 100; b = Math.round(b / 10) / 100; // £bn, rounded first so that the row adds up by eye
      const gap = Math.round((b - a) * 100) / 100, [x, y, z] = tr.querySelectorAll("td");
      words(x, bn(a)); words(y, bn(b));
      words(z.querySelector("b"), bn(Math.abs(gap))); words(z.querySelector("small"), gap > 0 ? "more" : gap < 0 ? "less" : "the same");
    });
    words($("#sumsAt"), "£" + strike);
  }

  /* ---------- Controls ---------- */
  let PICKS = {};
  const best = (list, better) => list.reduce((b, v, i) => (better(v, list[b]) ? i : b), 0);
  function stop() { if (!playing) return; cancelAnimationFrame(playing); playing = 0; $("#play").textContent = "Play it all"; }
  function play() {
    if (playing) return stop();
    let pos = at >= n - 2 ? 0 : at, last = 0;
    $("#play").textContent = "Pause";
    const tick = t => {
      pos += last ? Math.min(.1, (t - last) / 1000) * 34 : 0; last = t; // about 34 days a second
      if (pos >= n - 1) { go(n - 1); return stop(); }
      if (Math.floor(pos) !== at) go(pos | 0);
      playing = requestAnimationFrame(tick);
    };
    playing = requestAnimationFrame(tick);
  }
  function wire() {
    let drag = false;
    const to = e => { const b = wrap.getBoundingClientRect(); go((e.clientX - b.left - L) / (b.width - L - R) * (n - 1)); };
    wrap.addEventListener("pointerdown", e => { stop(); drag = true; wrap.setPointerCapture(e.pointerId); to(e); });
    wrap.addEventListener("pointermove", e => { if (drag) to(e); });
    ["pointerup", "pointercancel"].forEach(t => wrap.addEventListener(t, () => { drag = false; }));
    pick.addEventListener("input", () => { stop(); go(+pick.value); });
    $$("[data-step-day]").forEach(b => b.addEventListener("click", () => { stop(); go(at + +b.dataset.stepDay); }));
    $$("[data-pick]").forEach(b => b.addEventListener("click", () => { stop(); go(PICKS[b.dataset.pick]); if (window.track) window.track("Price game day", { pick: b.dataset.pick }); }));
    $("#play").addEventListener("click", play);
    $("#play").hidden = calm.matches;
    $("#dayFixed").addEventListener("click", e => {
      on = !on; e.currentTarget.setAttribute("aria-checked", on);
      stage.contract(on ? strike : null);
      $("#strikeBox").hidden = $("#keyFixed").hidden = !on;
      lines(); head(); bill();
      if (window.track) window.track("Price game fixed prices", { on: String(on) });
    });
    $("#strike").addEventListener("input", e => { strike = +e.target.value; words($("#strikeNow"), "£" + strike); stage.contract(strike); lines(); head(); bill(); sums(); });
  }

  async function load() {
    try { d = await (await fetch(box.dataset.src)).json(); }
    catch { words($("#dayName"), "The daily figures didn't load."); words($("#dayLine"), "Try refreshing the page."); return; }
    n = d.price.length; start = Date.parse(d.from + "T00:00:00Z"); pick.max = n - 1;
    PICKS = { dearest: best(d.price, (a, b) => a > b), cheapest: best(d.price, (a, b) => a < b), windiest: best(d.wind, (a, b) => a > b), stillest: best(d.wind, (a, b) => a < b) };
    stage = new Stage($("#dayStage"), { span: 46, top: 360, every: 100, costs: { wind: 3, nuclear: 10 }, set: SET, real: true });
    at = PICKS.dearest;
    new ResizeObserver(plot).observe(wrap); plot();
    wire(); go(at); sums();
    box.classList.add("is-ready");
  }
  new IntersectionObserver((e, o) => { if (e.some(x => x.isIntersecting)) { o.disconnect(); load(); } }, { rootMargin: "900px" }).observe(box);
})();
