/* End Marginal Pricing — homepage behaviour. No build step, no dependencies. */
(() => {
  "use strict";
  document.documentElement.classList.add("js");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- Invite links ----------
     ?r=<code> is the member who sent this visitor; ?mine=<code> is a member checking their own link.
     Needs supabase/referrals.sql; without it everything still works, just without the counts. */
  const CODE_RE = /^[a-z0-9]{8,16}$/, qs = new URLSearchParams(location.search);
  let invitedBy = CODE_RE.test(qs.get("r") || "") ? qs.get("r") : "";
  const mine = CODE_RE.test(qs.get("mine") || "") ? qs.get("mine") : "";

  /* ---------- Clean URL ----------
     Links from Instagram, Facebook etc. arrive with utm_* / fbclid tags. Drop them
     from the address bar so they aren't copied on, keeping any #section anchor. */
  try {
    const u = new URL(location.href);
    const tracking = [...u.searchParams.keys()].filter(k => /^(utm_|fbclid$|gclid$|gbraid$|wbraid$|msclkid$|igshid$|mc_[ce]id$|_ga$|ref$|ref_src$|r$)/i.test(k));
    if (tracking.length) {
      tracking.forEach(k => u.searchParams.delete(k));
      history.replaceState(history.state, "", u.pathname + u.search + u.hash);
    }
  } catch (_) { /* old browser: leave the URL alone */ }
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  /* ---------- Hero entrance ---------- */
  const start = () => {
    document.body.classList.add("loaded");
    requestAnimationFrame(() => $(".hero-title").classList.add("in"));
  };
  (document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve()).then(start);
  setTimeout(start, 1500); // never wait forever for fonts

  /* ---------- Reveal on scroll ---------- */
  $$(".section-head, .mix-callout, .stat-list li, .fix-title, .fix-cols p, .cfd-title, .cfd-lede, .cfd-steps li, .ask-list li, .act h2, .act-grid, .numbers .label")
    .forEach(el => el.classList.add("reveal"));
  const io = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (!e.isIntersecting) return;
      e.target.classList.add("in");
      if (e.target.matches(".stat-list li")) countUp(e.target);
      if (e.target.matches(".cord")) e.target.classList.add("cut");
      if (e.target.matches(".cfd-chart")) e.target.classList.add("drawn");
      io.unobserve(e.target);
    });
  }, { threshold: 0.25, rootMargin: "0px 0px -8% 0px" });
  $$(".reveal, .cord, .cfd-chart").forEach(el => io.observe(el));

  function animateNumber(el, to, ms = 1400) {
    if (reduceMotion) { el.textContent = to; return; }
    const from = Number(el.textContent) || 0, t0 = performance.now();
    const tick = now => {
      const p = Math.min(1, (now - t0) / ms), eased = 1 - Math.pow(1 - p, 4);
      el.textContent = Math.round(from + (to - from) * eased);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  function countUp(li) { $$(".count", li).forEach(c => animateNumber(c, Number(c.dataset.to))); }

  /* ---------- Live generation mix ---------- */
  const FUELS = [ // ordered roughly by running cost, so gas sits at the expensive end
    { key: "wind",    name: "Wind",    color: "#1f7a4a" },
    { key: "solar",   name: "Solar",   color: "#3fa36b" },
    { key: "hydro",   name: "Hydro",   color: "#5f9e86" },
    { key: "nuclear", name: "Nuclear", color: "#6d7f73" },
    { key: "biomass", name: "Biomass", color: "#8f9a6a" },
    { key: "imports", name: "Imports", color: "#a79f8e" },
    { key: "other",   name: "Other",   color: "#c2b9a6" },
    { key: "coal",    name: "Coal",    color: "#16140f" },
    { key: "gas",     name: "Gas",     color: "#e5560f" },
  ];
  // Shown only if the live API can't be reached, and labelled as such.
  const EXAMPLE_MIX = { wind: 31, solar: 3, hydro: 1.5, nuclear: 13, biomass: 7, imports: 14, other: 0.5, coal: 0, gas: 30 };

  const bar = $(".mix-bar"), chart = $(".mix-chart"), tip = $(".mix-tooltip"), pointer = $(".pointer");
  const legend = $(".mix-legend"), status = $("[data-mix-status]"), gasNum = $("[data-gas-pct]");
  let mixShown = false, pendingMix = null;

  FUELS.forEach(f => {
    const seg = document.createElement("div");
    seg.className = "seg " + f.key;
    seg.style.background = f.color;
    seg.dataset.fuel = f.key;
    seg.innerHTML = `<span></span>`;
    bar.appendChild(seg);
  });

  function renderMix(mix, live, when) {
    pendingMix = { mix, live, when };
    setMixStatus(live, when);
    if (!mixShown) return; // wait until it scrolls into view so the animation is seen
    const total = FUELS.reduce((s, f) => s + (mix[f.key] || 0), 0) || 100;
    legend.innerHTML = "";
    FUELS.forEach(f => {
      const pct = ((mix[f.key] || 0) / total) * 100;
      const seg = $(".seg." + f.key, bar);
      seg.style.flexBasis = pct + "%";
      seg.style.display = pct > 0.05 ? "" : "none";
      seg.dataset.pct = pct.toFixed(1);
      seg.dataset.name = f.name;
      $("span", seg).textContent = `${f.name} ${Math.round(pct)}%`;
      if (pct > 0.05) legend.insertAdjacentHTML("beforeend", `<li><i style="background:${f.color}"></i>${f.name} ${pct.toFixed(1)}%</li>`);
    });
    const gasPct = ((mix.gas || 0) / total) * 100;
    animateNumber(gasNum, Math.round(gasPct));
    bar.setAttribute("aria-label", "Current GB electricity mix: " + FUELS.map(f => `${f.name} ${Math.round(((mix[f.key] || 0) / total) * 100)}%`).join(", "));
    bar.classList.add("in");
    chart.classList.add("in");
    // point at the middle of the gas slice once the bar has settled
    const placePointer = () => {
      const gasSeg = $(".seg.gas", bar), b = bar.getBoundingClientRect(), g = gasSeg.getBoundingClientRect();
      const x = g.left - b.left + g.width / 2;
      pointer.style.left = x + "px";
      pointer.style.top = (bar.offsetTop + bar.offsetHeight) + "px";
      // only label slices wide enough to hold their label
      $$(".seg span", bar).forEach(sp => { sp.style.visibility = sp.offsetWidth + 16 <= sp.parentElement.clientWidth ? "" : "hidden"; });
      pointer.classList.toggle("flip", x < 260);
    };
    setTimeout(placePointer, 1450);
    window.addEventListener("resize", placePointer);
  }

  // The status line does not depend on the scroll animation, so it never sticks on "Loading".
  function setMixStatus(live, when) {
    const t = when ? new Date(when) : null;
    status.textContent = live && t
      ? `Live · half hour from ${t.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`
      : "Live data unavailable, showing an example mix";
  }

  async function loadMix() {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000); // don't wait forever on a slow connection
      const res = await fetch("https://api.carbonintensity.org.uk/generation", { headers: { Accept: "application/json" }, signal: ctl.signal });
      clearTimeout(timer);
      if (!res.ok) throw new Error(res.status);
      const json = await res.json();
      const mix = {};
      json.data.generationmix.forEach(g => { mix[g.fuel] = g.perc; });
      renderMix(mix, true, json.data.from);
    } catch (err) {
      if (!pendingMix) renderMix(EXAMPLE_MIX, false);
    }
  }
  loadMix();
  setInterval(loadMix, 5 * 60 * 1000);

  new IntersectionObserver((entries, obs) => {
    if (entries[0].isIntersecting) {
      mixShown = true; obs.disconnect();
      if (pendingMix) renderMix(pendingMix.mix, pendingMix.live, pendingMix.when);
    }
  }, { threshold: 0.4 }).observe(chart);

  bar.addEventListener("pointermove", e => {
    const seg = e.target.closest(".seg");
    if (!seg || !seg.dataset.pct) return tip.classList.remove("show");
    const r = chart.getBoundingClientRect();
    tip.style.left = (e.clientX - r.left) + "px";
    tip.style.top = (e.clientY - r.top) + "px";
    tip.innerHTML = seg.dataset.fuel === "gas"
      ? `<b>Gas ${seg.dataset.pct}%</b><br>…and it often sets the market price of all of it`
      : `<b>${seg.dataset.name} ${seg.dataset.pct}%</b><br>sold at the same market price as gas`;
    tip.classList.add("show");
  });
  bar.addEventListener("pointerleave", () => tip.classList.remove("show"));

  /* ---------- Merit order (scroll-driven) ---------- */
  const SVGNS = "http://www.w3.org/2000/svg";
  const X0 = 60, X1 = 620, Y0 = 370, YTOP = 50, MAXC = 150;
  const y = c => Y0 - (c / MAXC) * (Y0 - YTOP);
  // Illustrative running costs in £/MWh, not real bids.
  const GENS = [
    { cls: "wind",    label: "Wind",    w: 150, cost: 4,   step: 1 },
    { cls: "solar",   label: "Solar",   w: 60,  cost: 6,   step: 1 },
    { cls: "nuclear", label: "Nuclear", w: 95,  cost: 14,  step: 2 },
    { cls: "other",   label: "Other",   w: 55,  cost: 50,  step: 2 },
    { cls: "gas",     label: "Gas",     w: 70,  cost: 92,  step: 3 },
    { cls: "gas",     label: "",        w: 70,  cost: 108, step: 3 },
    { cls: "gas",     label: "",        w: 60,  cost: 128, step: 3 },
  ];
  const DEMAND_X = 60 + 150 + 60 + 95 + 55 + 70 + 40; // falls inside the second gas plant
  const PRICE = 108;
  const gBars = $(".bars"), gOver = $(".overpay");
  let x = X0;
  GENS.forEach(g => {
    const grp = document.createElementNS(SVGNS, "g");
    grp.setAttribute("class", "bar " + g.cls);
    grp.dataset.step = g.step;
    const r = document.createElementNS(SVGNS, "rect");
    r.setAttribute("x", x + 1); r.setAttribute("width", g.w - 2);
    r.setAttribute("y", Y0); r.setAttribute("height", 0);
    r.dataset.y = y(g.cost); r.dataset.h = Y0 - y(g.cost);
    grp.appendChild(r);
    if (g.label) {
      const t = document.createElementNS(SVGNS, "text");
      t.setAttribute("x", x + g.w / 2); t.setAttribute("y", y(g.cost) - 8);
      t.setAttribute("text-anchor", "middle"); t.setAttribute("class", "bar-label");
      t.textContent = g.label;
      grp.appendChild(t);
    }
    gBars.appendChild(grp);
    if (x + g.w <= DEMAND_X && g.cost < PRICE) { // the gap between each plant's cost and the price it is paid
      const o = document.createElementNS(SVGNS, "rect");
      o.setAttribute("x", x + 1); o.setAttribute("width", g.w - 2);
      o.setAttribute("y", y(PRICE)); o.setAttribute("height", y(g.cost) - y(PRICE));
      gOver.appendChild(o);
    }
    x += g.w;
  });
  const demand = $(".demand"), price = $(".price");
  demand.style.transform = `translateX(${X1 + 30}px)`;
  $("line", price).setAttribute("y1", y(PRICE)); $("line", price).setAttribute("y2", y(PRICE));
  $("text", price).setAttribute("y", y(PRICE) - 10);
  $("text", price).setAttribute("x", X0 + 6); $("text", price).setAttribute("text-anchor", "start");

  const merit = $(".merit"), steps = $$(".steps li");
  let currentStep = -1;
  function setStep(s) {
    if (s === currentStep) return;
    currentStep = s;
    steps.forEach(li => li.classList.toggle("active", Number(li.dataset.step) === s));
    $$(".bar", gBars).forEach(b => {
      const up = s >= Number(b.dataset.step), r = $("rect", b);
      b.classList.toggle("up", up);
      r.setAttribute("y", up ? r.dataset.y : Y0);
      r.setAttribute("height", up ? r.dataset.h : 0);
    });
    demand.classList.toggle("on", s >= 4);
    demand.style.transform = `translateX(${s >= 4 ? DEMAND_X : X1 + 30}px)`;
    price.classList.toggle("on", s >= 5);
    gOver.classList.toggle("on", s >= 6);
    updateCurrentColour();
  }
  function meritProgress() {
    const r = merit.getBoundingClientRect();
    const span = r.height - window.innerHeight;
    return Math.min(1, Math.max(0, -r.top / span));
  }

  /* ---------- The current: a line of power down the page ---------- */
  const cur = $(".current"), track = $(".current-track"), live = $(".current-live");
  let curLen = 0;
  function buildCurrent() {
    const docH = document.documentElement.scrollHeight;
    const footerTop = $(".footer").offsetTop;
    const railX = parseFloat(getComputedStyle($(".hero")).paddingLeft) * 0.5;
    cur.setAttribute("height", docH);
    cur.setAttribute("viewBox", `0 0 ${window.innerWidth} ${docH}`);
    cur.style.height = docH + "px";
    const startY = $(".hero").offsetTop + 40, endY = footerTop;
    const amp = Math.min(10, railX * 0.4), step = 220;
    let d = `M ${railX} ${startY}`, flip = 1;
    for (let yy = startY; yy < endY; yy += step) {
      const y2 = Math.min(endY, yy + step);
      d += ` C ${railX + amp * flip} ${yy + step * 0.35}, ${railX - amp * flip} ${yy + step * 0.65}, ${railX} ${y2}`;
      flip *= -1;
    }
    track.setAttribute("d", d); live.setAttribute("d", d);
    curLen = live.getTotalLength();
    live.style.strokeDasharray = curLen;
    updateCurrent();
  }
  function updateCurrent() {
    if (!curLen) return;
    const docH = document.documentElement.scrollHeight - window.innerHeight;
    const p = Math.min(1, Math.max(0, window.scrollY / (docH || 1)));
    const shown = reduceMotion ? curLen : curLen * Math.min(1, p * 1.02 + 0.06);
    live.style.strokeDashoffset = curLen - shown;
  }
  function updateCurrentColour() { live.classList.toggle("is-gas", currentStep >= 5 && meritProgress() < 1); }

  let ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      setStep(Math.min(6, Math.floor(meritProgress() * 7.2)));
      updateCurrent();
      updateCurrentColour();
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  let rT;
  window.addEventListener("resize", () => { clearTimeout(rT); rT = setTimeout(buildCurrent, 150); });
  window.addEventListener("load", buildCurrent);
  buildCurrent();
  onScroll();

  /* ---------- Write to your MP ---------- */
  const mpForm = $(".mp-form"), mpMsg = $(".form-msg", mpForm), letterBox = $(".letter"), letterBody = $("#letter-body");
  const POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
  const letterText = mpName => `Dear ${mpName},

I am writing as your constituent about how electricity is priced in Britain.

Under the current wholesale market, the most expensive power station needed sets the price for every unit of electricity, and that is often a gas plant. The government says gas still sets the price around 60% of the time, and UCL researchers put it at 47% for 2025, even though gas makes only about a third of our electricity. The UK Energy Research Centre found that higher gas-driven wholesale prices account for about two-thirds of the rise in household electricity bills since 2021.

This means we often pay gas prices for power made by wind and solar farms, which cost very little to run. As we build more renewables, that saving should reach households, but the link to gas stops it from doing so.

I would like to ask you to:
- support putting all clean power, including older wind, solar and nuclear, on fixed-price Contracts for Difference, so gas stops setting the price of clean electricity and bills reflect what it actually costs;
- press for the government's planned contracts for existing generators to be the default, not voluntary;
- tell me where you stand on this, and raise it with the Department for Energy Security and Net Zero.

Thank you for your time. I look forward to your reply.

Yours sincerely,

[Your name]
[Your full address, including postcode]`;

  let mpEmail = "";
  mpForm.addEventListener("submit", async e => {
    e.preventDefault();
    const pc = $("#postcode").value.trim().toUpperCase();
    mpMsg.className = "form-msg mono";
    if (!POSTCODE.test(pc)) { mpMsg.textContent = "That doesn't look like a UK postcode."; mpMsg.classList.add("err"); return; }
    mpMsg.textContent = "Looking up your MP…";
    try {
      const r = await fetch(`https://members-api.parliament.uk/api/Location/Constituency/Search?searchText=${encodeURIComponent(pc)}&skip=0&take=1`);
      const j = await r.json();
      const c = j.items && j.items[0] && j.items[0].value;
      const m = c && c.currentRepresentation && c.currentRepresentation.member && c.currentRepresentation.member.value;
      if (!m) throw new Error("not found");
      mpEmail = "";
      try {
        const cr = await fetch(`https://members-api.parliament.uk/api/Members/${m.id}/Contact`);
        const cj = await cr.json();
        const withEmail = (cj.value || []).find(v => v.email);
        if (withEmail) mpEmail = withEmail.email;
      } catch (_) { /* fine, they can still copy the letter */ }
      const party = m.latestParty ? `, ${m.latestParty.name}` : "";
      $(".mp-found").innerHTML = `Your MP is <strong>${escapeHtml(m.nameDisplayAs)}</strong>${escapeHtml(party)}, ${escapeHtml(c.name)}.` +
        (mpEmail ? "" : ` We couldn't find their email, so copy the letter and send it through <a href="https://www.writetothem.com/?pc=${encodeURIComponent(pc)}" target="_blank" rel="noopener">WriteToThem</a>.`);
      letterBody.value = letterText(m.nameDisplayAs);
      $(".send-mail").hidden = !mpEmail;
      mpMsg.textContent = "";
      letterBox.hidden = false;
      letterBox.classList.add("reveal"); requestAnimationFrame(() => letterBox.classList.add("in"));
    } catch (err) {
      mpMsg.innerHTML = `We couldn't look that up just now. You can find your MP on <a href="https://www.writetothem.com/?pc=${encodeURIComponent(pc)}" target="_blank" rel="noopener">WriteToThem</a>.`;
      mpMsg.classList.add("err");
    }
  });
  $(".send-mail").addEventListener("click", e => {
    e.preventDefault();
    const subject = "Please support decoupling electricity prices from gas";
    window.location.href = `mailto:${mpEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(letterBody.value)}`;
  });
  $(".copy-letter").addEventListener("click", async e => {
    try { await navigator.clipboard.writeText(letterBody.value); e.target.textContent = "Copied"; }
    catch (_) { letterBody.select(); e.target.textContent = "Press Ctrl+C"; }
    setTimeout(() => (e.target.textContent = "Copy letter"), 2000);
  });

  /* ---------- Membership (Supabase, see assets/supabase.js) ---------- */
  const joinForm = $(".join-form"), joinMsg = $(".form-msg", joinForm), joinBtn = $("button[type=submit]", joinForm);
  joinForm.addEventListener("submit", async e => {
    e.preventDefault();
    const region = joinForm.region.value, email = $("#j-email").value.trim(), consent = joinForm.consent.checked, name = $("#j-name").value.trim();
    const consentText = $(".consent-text", joinForm).textContent.replace(/\s+/g, " ").trim();
    joinMsg.className = "form-msg mono";
    if (joinForm.website.value) return; // honeypot: bots fill hidden fields
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { joinMsg.textContent = "Please enter a valid email."; joinMsg.classList.add("err"); return; }
    if (!consent) { joinMsg.textContent = "Please tick the box so we can email you."; joinMsg.classList.add("err"); return; }
    if (!window.empDb || !window.empDb.ready) {
      joinMsg.textContent = "Sign-ups open very soon. Nothing has been saved.";
      joinMsg.classList.add("err"); return;
    }
    joinBtn.disabled = true;
    joinMsg.textContent = "Signing you up…";
    const code = newCode();
    try {
      await window.empDb.join(email, name, consentText, code, invitedBy, region);
      if (window.track) window.track("Sign-up", { campaign: "end-marginal-pricing", invited: invitedBy ? "yes" : "no", region: region ? "yes" : "no" }, true);
      joinMsg.textContent = "";
      joinForm.reset();
      showJoined(name ? `Thanks, ${name.split(" ")[0]}. You're in.` : "Thanks. You're in.", code);
    } catch (_) {
      joinMsg.textContent = "Something went wrong and you weren't signed up. Please try again in a minute.";
      joinMsg.classList.add("err");
    } finally { joinBtn.disabled = false; }
  });

  /* ---------- After joining: share with your own invite link ---------- */
  // Always share the canonical address, never the URL this visitor arrived on. After joining it
  // carries the member's invite code, so friends who join through it are counted for them.
  const home = document.querySelector('link[rel="canonical"]')?.href || "https://endmarginalpricing.org/";
  const shareText = "You're paying gas prices for wind power. I've joined the campaign to fix it:";
  let shareUrl = home;
  function newCode() { const a = "abcdefghijkmnpqrstuvwxyz23456789", b = new Uint8Array(10); crypto.getRandomValues(b); return [...b].map(x => a[x % a.length]).join(""); }
  function showJoined(title, code) {
    shareUrl = home + "?r=" + code;
    $("#jWa").href = "https://wa.me/?text=" + encodeURIComponent(shareText + " " + shareUrl);
    const own = home + "?mine=" + code, note = $("#inviteNote");
    note.innerHTML = `Everyone who joins through your links is counted for you. See your count any time at <a href="${own}#join">${escapeHtml(own.replace(/^https:\/\//, ""))}</a>`;
    note.hidden = false;
    $("#joinedTitle").textContent = title;
    joinForm.hidden = true; $("#invited").hidden = true; $("#joined").hidden = false;
    invitedBy = code; // anyone else signed up from this page counts as theirs
  }
  $("#jShare").addEventListener("click", () => {
    if (navigator.share) navigator.share({ title: "End Marginal Pricing", text: shareText, url: shareUrl }).catch(() => {});
    else $("#jCopy").click();
  });
  $("#jCopy").addEventListener("click", async e => {
    const b = e.currentTarget;
    try { await navigator.clipboard.writeText(shareUrl); b.textContent = "Copied"; } catch (_) { b.textContent = "Copy failed"; }
    setTimeout(() => (b.textContent = "Copy link"), 1800);
  });
  if (invitedBy) { $("#invited").hidden = false; if (window.track) window.track("Invite visit"); }
  if (mine && window.empDb && window.empDb.ready) {
    window.empDb.invites(mine).then(n => {
      if (typeof n !== "number") return;
      showJoined(n ? `${n.toLocaleString("en-GB")} ${n === 1 ? "person has" : "people have"} joined through your link.` : "Nobody has joined through your link yet. Send it to three people.", mine);
      if (!location.hash) setTimeout(() => $("#join").scrollIntoView({ block: "center" }), 400);
    }).catch(() => {}); // no invite links in the database yet: the page works as normal
  }

  /* ---------- Member count in the hero (only once it's worth showing) ---------- */
  if (window.empDb && window.empDb.ready) {
    window.empDb.count().then(n => {
      if (typeof n !== "number" || n < 50) return;
      const hc = $("#heroCount"); hc.textContent = `${n.toLocaleString("en-GB")} members so far`; hc.hidden = false;
    }).catch(() => {});
  }


  /* ---------- Member map (homepage). Stays hidden until a region has enough members. ---------- */
  (function () {
    const sec = $("#members"); if (!sec || !window.UKMapView) return;
    const demo = /[?&]demo-map\b/.test(location.search);
    const rows = demo ? Promise.resolve([{ region: "LON", stars: 48 }, { region: "SE", stars: 31 }, { region: "NW", stars: 22 }, { region: "SCT", stars: 17 }, { region: "YH", stars: 12 }, { region: "WLS", stars: 9 }, { region: "SW", stars: 8 }, { region: "WM", stars: 6 }])
      : (window.empDb && window.empDb.ready ? window.empDb.regions() : Promise.reject());
    rows.then(list => {
      if (!Array.isArray(list) || !list.length) return;
      const counts = {}; list.forEach(r => { counts[r.region] = r.stars; });
      const ranked = list.slice().sort((a, b) => b.stars - a.stars), top = ranked[0].stars;
      sec.hidden = false;
      window.UKMapView.draw($("#ukMapMini"), counts, { mini: true });
      $("#membersRank").innerHTML = ranked.slice(0, 5).map(r => `<li><span>${escapeHtml(window.UKMapView.names[r.region] || r.region)}</span><b>${r.stars.toLocaleString("en-GB")}</b><i style="--w:${(100 * r.stars / top).toFixed(1)}%"></i></li>`).join("");
      if (demo) $("#membersNote").textContent = "Example numbers, for testing only.";
    }).catch(() => {}); // not switched on yet (supabase/region.sql): the section stays hidden
  })();

  /* ---------- Share ---------- */
  $(".share-btn").addEventListener("click", async e => {
    const url = shareUrl;
    const data = { title: "End Marginal Pricing", text: "You're paying gas prices for wind power.", url };
    try {
      if (navigator.share) await navigator.share(data);
      else { await navigator.clipboard.writeText(url); e.target.textContent = "Link copied"; }
    } catch (_) { /* user cancelled */ }
  });

  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
})();
