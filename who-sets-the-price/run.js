/* The hour: keep the lights on, find out who sets the price, cut the link.
   The words are in index.html. The numbers are here, and every one is sourced at the foot of the page. */
(() => {
  "use strict";
  const { Stage, PLANTS, sculpt, paint, make, calm } = window.PriceStage;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const track = (name, details) => { if (window.track) window.track(name, details); };

  /* ---------- The model ---------- */
  const GW = { solar: 2, wind: 10, nuclear: 4, other: 8, gas: 9 };   // the average half hour of 2025, rounded
  const COSTS = { solar: 0, wind: 3, nuclear: 10 };                  // £ to make one more MWh. Gas runs at the market price, because here it sets it
  const PRICE_2025 = 81, PRICE_NOV = 200, FIXED = 80;                // £ per MWh: average for 2025, average for November 2026, our assumption
  const NEED = PLANTS.reduce((n, p) => n + GW[p.id], 0);             // 33
  const CLEAN = PLANTS.reduce((n, p) => n + (p.clean ? GW[p.id] : 0), 0); // 16
  const cost = (price, fixed = price) => (CLEAN * fixed + (NEED - CLEAN) * price) / 1000; // £m for the hour

  /* ---------- Scenery: where each piece stands, in GW from the start of its plant ---------- */
  const at = (where, size) => (w, goal) => [Math.min(where, w), size, w >= Math.min(where + .5, goal || 99)];
  const stage = new Stage($("#stage"), {
    span: NEED, top: PRICE_NOV + 4, costs: COSTS,
    set: {
      solar: [["sun", at(1, 1)]],
      wind: [["turbine", at(1.4, .88)], ["turbine", at(3.9, 1.04)], ["turbine", at(6.3, .8)], ["turbine", at(8.7, .98)]],
      nuclear: [["reactor", at(2.05, .98)]],
      other: [["pylon", at(2, .94)], ["pylon", at(6, .94)]],
      gas: [["station", at(4.4, 1)]]
    }
  });

  /* ---------- Step by step ---------- */
  const desk = $("#desk"), say = $("#runSay"), MONEY = ["market", "spike", "cut"];
  let on, step, guess = "", money = 0, moneyRaf = 0, started = false;

  const pounds = m => "£" + m.toFixed(1) + "m";
  function countMoney(to, was) {
    $("#moneyWas").textContent = was ? "was " + pounds(was) : "";
    cancelAnimationFrame(moneyRaf);
    if (calm.matches) { money = to; $("#moneyNow").textContent = pounds(to); return; }
    const from = money, t0 = performance.now(), len = 900;
    const go = t => {
      const p = Math.min(1, Math.max(0, t - t0) / len);
      money = from + (to - from) * (1 - Math.pow(1 - p, 3));
      $("#moneyNow").textContent = pounds(money);
      if (p < 1) moneyRaf = requestAnimationFrame(go);
    };
    moneyRaf = requestAnimationFrame(go);
  }

  const read = n => $$("h2, p", n).filter(x => !x.closest("[hidden]")).map(x => x.innerHTML.replace(/<br>/g, " ").replace(/<[^>]+>/g, "")).join(" "); // for screen readers
  function speak(next) { $$(".say").forEach(n => { n.hidden = n.dataset.when !== next; }); }
  function show(next) {
    const hadFocus = desk.contains(document.activeElement);
    step = next; desk.dataset.step = next; speak(next);
    $$(".act-row").forEach(n => { n.hidden = n.dataset.when !== next; });
    $("#money").hidden = !MONEY.includes(next);
    if (started) say.textContent = read($(`.say[data-when="${next}"]`));
    if (hadFocus) { const b = $(`.act-row[data-when="${next}"] button`); if (b) b.focus({ preventScroll: true }); }
  }
  const hint = short => $$("[data-hint]").forEach(n => { n.hidden = (n.dataset.hint === "short") !== short; });

  function begin() {
    on = { other: true }; money = 0; guess = "";
    $$(".sw").forEach(b => b.setAttribute("aria-checked", "false"));
    hint(false);
    stage.setPrice(PRICE_2025); stage.price.set(PRICE_2025);
    stage.power("other", GW.other);
    show("power");
  }

  $$(".sw").forEach(b => b.addEventListener("click", () => {
    if (step !== "power" || desk.classList.contains("is-lit")) return;
    if (!started) { started = true; track("Price game started"); }
    const id = b.dataset.src; on[id] = !on[id];
    b.setAttribute("aria-checked", on[id]);
    const lit = stage.power(id, on[id] ? GW[id] : 0), onlyGas = !!(on.solar && on.wind && on.nuclear && !on.gas);
    if (lit < NEED) {
      hint(onlyGas);
      say.textContent = `${NEED - lit} gigawatts short.` + (onlyGas ? " Only gas is left." : "");
      return;
    }
    desk.classList.add("is-lit"); speak("guess");
    setTimeout(() => { desk.classList.remove("is-lit"); stage.showGas(); show("guess"); }, calm.matches ? 300 : 1100);
  }));

  $$("[data-guess]").forEach(b => b.addEventListener("click", () => {
    guess = b.dataset.guess;
    $$("[data-answer]").forEach(n => { n.hidden = (n.dataset.answer === "right") !== (guess === "33"); });
    $("#youSaid").textContent = { 9: "You guessed 9.", half: "You guessed half.", 33: "You called it." }[guess];
    stage.payAll(); show("market"); countMoney(cost(PRICE_2025));
    track("Price game guess", { guess });
  }));

  $$("[data-go]").forEach(b => b.addEventListener("click", () => {
    const to = b.dataset.go;
    if (to === "spike") { stage.setPrice(PRICE_NOV); countMoney(cost(PRICE_NOV), cost(PRICE_2025)); }
    if (to === "cut") { stage.contract(FIXED); countMoney(cost(PRICE_NOV, FIXED), cost(PRICE_NOV)); }
    if (to === "result") { stage.finish(); picture(); track("Price game finished", { guess }); }
    show(to);
  }));

  $("#again").addEventListener("click", () => { stage.reset(PRICE_2025); begin(); $("#shareNote").textContent = ""; });

  /* ---------- Sharing: the words, then the picture ---------- */
  const LINK = "https://endmarginalpricing.org/who-sets-the-price/";
  const row = s => [...s].map(c => ({ g: "🟩", w: "⬜", o: "🟧" }[c])).join(""); // each square is 3 GW
  const guessed = () => ({ 9: "I guessed 9.", half: "I guessed half.", 33: "I called it." }[guess] || "");
  const message = () => ["I ran Britain's electricity for an hour.", "", "Who made the power:", row("gggggwwwooo"), "Who set the price:", row("ooooooooooo"), "",
    `Gas made 9 of the 33 blocks and set the price of them all. ${guessed()} Your turn:`].join("\n");
  const tell = t => { $("#shareNote").textContent = t; };

  $("#share").addEventListener("click", async () => {
    if (navigator.share) {
      try { await navigator.share({ text: message(), url: LINK }); return; } catch (e) { if (e.name === "AbortError") return; }
    }
    const all = message() + "\n" + LINK;
    try { await navigator.clipboard.writeText(all); tell("Copied. Paste it anywhere."); }
    catch { const box = $("#shareText"); box.hidden = false; box.value = all; box.select(); tell("Copy the words above."); }
  });

  let file = null;
  async function picture() {
    file = null;
    try {
      await Promise.all(["900 80px 'Big Shoulders Display'", "400 28px 'JetBrains Mono'", "600 28px 'JetBrains Mono'", "30px 'Archivo Black'", "400 40px 'Newsreader'"].map(f => document.fonts.load(f)));
      const blob = await new Promise(done => card().toBlob(done, "image/png"));
      file = new File([blob], "who-sets-the-price.png", { type: "image/png" });
    } catch { /* the words can still be shared */ }
  }
  $("#picture").addEventListener("click", async () => {
    if (!file) await picture();
    if (!file) return tell("The picture didn't work in this browser.");
    if (matchMedia("(pointer: coarse)").matches) {
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; }
      }
      return showPicture();
    }
    const a = document.createElement("a"), url = URL.createObjectURL(file);
    a.href = url; a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    tell("Saved to your downloads.");
  });

  // On Android, apps like Instagram open links in a browser of their own that can't share a file, and may not save one.
  const shot = $("#shot");
  function showPicture() {
    const img = $("img", shot) || shot.insertBefore(new Image(), shot.firstChild);
    img.alt = "A poster. I ran Britain's electricity for an hour. Gas made 9 of the 33 blocks and set the price of all 33.";
    img.src = card().toDataURL("image/png");
    if (shot.showModal) shot.showModal(); else shot.setAttribute("open", "");
  }
  $("#shotClose").addEventListener("click", () => { if (shot.close) shot.close(); else shot.removeAttribute("open"); });

  // The picture: the ending of the game, 1080 by 1350.
  function card() {
    const W = 1080, H = 1350, M = 64, c = document.createElement("canvas"), x = c.getContext("2d");
    c.width = W; c.height = H;
    const css = getComputedStyle(document.documentElement), ink = n => css.getPropertyValue("--" + n).trim();
    const COLOR = { solar: ink("green-2"), wind: ink("green"), nuclear: ink("nuclear"), other: ink("muted"), gas: ink("gas") };
    const tone = { ink: ink("ink"), paper: ink("paper"), puff: ink("ink-3") };
    const text = (t, px, py, font, color = tone.ink, align = "left") => { x.font = font; x.fillStyle = color; x.textAlign = align; x.fillText(t, px, py); };
    const shape = (color, ...pts) => { x.fillStyle = color; x.beginPath(); pts.forEach(([a, b], i) => (i ? x.lineTo(a, b) : x.moveTo(a, b))); x.fill(); };
    x.fillStyle = tone.paper; x.fillRect(0, 0, W, H);

    // The mark, from the masthead.
    const m = (a, b) => [M + a * 1.7, 58 + b * 1.7];
    shape(COLOR.wind, m(15, 2), m(30, 2), m(30, 30), m(11, 30)); shape(COLOR.gas, m(2, 6), m(12, 6), m(8.6, 32), m(2, 32));
    text("END MARGINAL PRICING", M + 70, 100, "31px 'Archivo Black', sans-serif");

    // The headline, as wide as it will go.
    const lines = ["I RAN BRITAIN'S", "ELECTRICITY", "FOR AN HOUR."], face = s => `900 ${s}px 'Big Shoulders Display', 'Arial Narrow', sans-serif`;
    x.font = face(100); const size = Math.min(178, 100 * (W - 2 * M) / Math.max(...lines.map(l => x.measureText(l).width)));
    lines.forEach((l, i) => text(l, M - 4, 148 + size * .84 + i * size * .9, face(size)));

    const u = (W - 2 * M) / NEED, b1 = 940, h1 = 92, b2 = 1094, h2 = 118, k = 2.9;
    let from = 0;
    const bits = { solar: [["sun", 1, 1.15]], wind: [["turbine", 1.5, .88, 12], ["turbine", 4, 1.04, 50], ["turbine", 6.4, .8, 88], ["turbine", 8.7, .98, 31]], nuclear: [["reactor", 2.05, .98]], other: [["pylon", 2, .94], ["pylon", 6, .94]], gas: [["station", 4.4, 1.05]] };
    PLANTS.forEach(p => {
      const gw = GW[p.id], left = M + from * u;
      for (let i = 0; i < gw; i++) { x.fillStyle = COLOR[p.id]; x.fillRect(Math.round(left + i * u), b1, Math.round(u) - 2, h1); }
      bits[p.id].forEach(([kind, where, s, turn]) => paint(x, kind, left + where * u, b1, k * s, { ...tone, turn }));
      text(String(gw), left + gw * u / 2, b1 + h1 / 2 + 22, face(62), p.id === "solar" || p.id === "other" ? tone.ink : tone.paper, "center");
      text(p.label, Math.max(left + gw * u / 2, M + 34), b1 + h1 + 36, "400 23px 'JetBrains Mono', monospace", tone.ink, "center");
      from += gw;
    });
    for (let i = 0; i < NEED; i++) { x.fillStyle = COLOR.gas; x.fillRect(Math.round(M + i * u), b2, Math.round(u) - 2, h2); }
    x.font = face(100); const vs = 100 * (W - 2 * M - 70) / x.measureText("GAS SET THE PRICE OF ALL 33").width;
    text("GAS SET THE PRICE OF ALL 33", W / 2, b2 + h2 / 2 + vs * .36, face(vs), tone.paper, "center");

    text(`${guessed()} Now you try:`.trim(), M, 1268, "400 40px 'Newsreader', Georgia, serif");
    text("endmarginalpricing.org/who-sets-the-price", M, 1310, "600 25px 'JetBrains Mono', monospace");
    text("1 block = 1 GW. Simplified.", W - M, 1310, "400 17px 'JetBrains Mono', monospace", ink("ink-2"), "right");
    return c;
  }

  /* ---------- The last word: clean power, standing on its own ground ---------- */
  [["sun", 34, 1.5], ["turbine", 98, 1.75], ["turbine", 168, 2.1], ["turbine", 232, 1.6], ["turbine", 300, 1.95], ["reactor", 382, 1.7], ["turbine", 462, 2.1], ["turbine", 532, 1.65], ["turbine", 598, 1.9]]
    .forEach(([kind, x, k]) => sculpt(kind, make("g", { transform: `translate(${x} 150) scale(${k})` }, $("#land"))));

  /* ---------- An invite code in the link goes on to the sign-up, and leaves the address bar ---------- */
  const here = new URL(location.href), code = here.searchParams.get("r") || "";
  if (/^[a-z0-9]{8,16}$/.test(code)) $$("a[data-home]").forEach(a => { const [path, hash] = a.getAttribute("href").split("#"); a.href = `${path}?r=${code}${hash ? "#" + hash : ""}`; });
  if (here.searchParams.has("r")) { here.searchParams.delete("r"); history.replaceState(null, "", here.pathname + here.search + here.hash); }

  begin();
})();
