/* HQ: a phone dashboard for every site.
   Reads from two Supabase projects with the admin's own sign-in (never a secret key):
     campaigns  – members, sign-ups, campaign emails and the cookie-free analytics
     studio     – dylanalcoy.com / Ascot Photography enquiries, chats and projects
   Row-level security in each project decides what an admin may see. */
(function () {
  "use strict";

  // Public by design: these are the same publishable keys the websites already use.
  const PROJECTS = {
    campaigns: { name: "Campaign admin", url: "https://qcpxvlskszgglzvrxdsz.supabase.co", key: "sb_publishable_c_IO9XLUwarIbm6wv7-x6Q_3uy0go5g",
                 store: "adminSession" /* shared with /admin/ so one sign-in covers both */ },
    studio:    { name: "dylanalcoy.com admin", url: "https://heeucijwwrmswehrhhyi.supabase.co", key: "sb_publishable_gZzhCQRqSJFPXVeTNf9WBA_c4Sjsh9Q",
                 store: "studioSession" },
  };
  const LINKS = {
    campaignAdmin: "https://endmarginalpricing.org/admin/",
    analytics: "https://endmarginalpricing.org/admin/analytics.html",
    studioAdmin: "https://dylanalcoy.com/admin/",
  };
  // Every site, and where its numbers come from.
  const SITES = [
    { id: "emp",   name: "End Marginal Pricing", host: "endmarginalpricing.org", campaign: "end-marginal-pricing", color: "var(--emp)" },
    { id: "fe",    name: "Federalise Europe",    host: "federalise.eu",          campaign: "federalise-europe",    color: "var(--fe)" },
    { id: "ns",    name: "Build More Reactors",  host: null,                     campaign: "build-more-reactors",  color: "var(--ns)" },
    { id: "ascot", name: "Ascot Photography",    host: "ascotphotography.uk",    lead: "ascotvisuals",             color: "var(--ascot)" },
    { id: "dylan", name: "Dylan Alcoy",          host: "dylanalcoy.com",         lead: "dylanalcoy",               color: "var(--dylan)" },
  ];

  // ── Helpers ───────────────────────────────────────────────────────────────────
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = n => Number(n || 0).toLocaleString("en-GB");
  const plural = (n, one, many) => `${num(n)} ${Number(n) === 1 ? one : (many || one + "s")}`;
  const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London";
  const startOfDay = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const daysAgo = n => { const x = startOfDay(); x.setDate(x.getDate() - n); return x; };
  const iso = d => d.toISOString();
  function ago(t) {
    const s = (Date.now() - new Date(t)) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    if (s < 86400) return Math.floor(s / 3600) + "h ago";
    if (s < 7 * 86400) return Math.floor(s / 86400) + "d ago";
    return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
  function dur(s) {
    s = Math.round(Number(s) || 0);
    if (s < 60) return s + "s";
    const m = Math.floor(s / 60);
    return m < 60 ? `${m}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  }
  let dn = null; try { dn = new Intl.DisplayNames(["en-GB"], { type: "region" }); } catch (_) {}
  const country = c => { if (!c) return "Not known"; if (c === "XK") return "Kosovo"; try { return (dn && dn.of(c)) || c; } catch (_) { return c; } };
  const flag = c => c && /^[A-Z]{2}$/.test(c) ? String.fromCodePoint(...[...c].map(ch => 127397 + ch.charCodeAt(0))) : "";
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} },
  };
  let toastT;
  function toast(t) { const el = $("#toast"); el.textContent = t; el.classList.remove("hidden"); clearTimeout(toastT); toastT = setTimeout(() => el.classList.add("hidden"), 3500); }
  const settle = p => p.then(v => ({ ok: true, v }), e => ({ ok: false, e }));
  const SIGNED_OUT = "signed-out";

  // ── Supabase over plain REST (no library) ─────────────────────────────────────
  class Db {
    constructor(id) { this.id = id; this.p = PROJECTS[id]; this.base = this.p.url; this.refreshing = null; }
    get session() { return store.get(this.p.store); }
    get signedIn() { return !!this.session; }
    async auth(grant, body) {
      const r = await fetch(`${this.base}/auth/v1/token?grant_type=${grant}`, {
        method: "POST", headers: { apikey: this.p.key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error_description || j.msg || j.message || "Sign-in failed");
      const s = { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in - 60) * 1000, email: j.user && j.user.email };
      store.set(this.p.store, s);
      return s;
    }
    async token() {
      let s = this.session;
      if (!s) throw new Error(SIGNED_OUT);
      if (Date.now() > s.expires_at) {
        // Another tab (or the full admin page) may have refreshed already: re-read before using the refresh token.
        this.refreshing = this.refreshing || this.auth("refresh_token", { refresh_token: s.refresh_token })
          .catch(e => { if (/invalid|expired|not found|already used/i.test(e.message)) this.signOut(true); throw new Error(SIGNED_OUT); })
          .finally(() => { this.refreshing = null; });
        s = await this.refreshing;
      }
      return s.access_token;
    }
    signOut(silent) {
      const s = this.session;
      if (s && !silent) fetch(`${this.base}/auth/v1/logout`, { method: "POST", headers: { apikey: this.p.key, Authorization: "Bearer " + s.access_token } }).catch(() => {});
      store.del(this.p.store);
    }
    async req(path, { method = "GET", body, prefer, head } = {}) {
      const h = { apikey: this.p.key, Authorization: "Bearer " + await this.token(), "Content-Type": "application/json" };
      if (prefer) h.Prefer = prefer;
      const r = await fetch(`${this.base}/rest/v1/${path}`, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
      if (r.status === 401) { this.signOut(true); throw new Error(SIGNED_OUT); }
      if (head) {
        if (!r.ok) throw new Error("Error " + r.status);
        return Number((r.headers.get("content-range") || "*/0").split("/")[1]) || 0;
      }
      const t = await r.text();
      if (!r.ok) { let m; try { m = JSON.parse(t).message; } catch (_) {} throw new Error(m || "Error " + r.status); }
      return t ? JSON.parse(t) : null;
    }
    get(path) { return this.req(path); }
    count(table, filter) { return this.req(`${table}?select=id${filter ? "&" + filter : ""}&limit=1`, { method: "HEAD", prefer: "count=exact", head: true }); }
    rpc(fn, body) { return this.req(`rpc/${fn}`, { method: "POST", body: body || {} }); }
    patch(path, body) { return this.req(path, { method: "PATCH", body, prefer: "return=representation" }); }
  }
  const C = new Db("campaigns"), S = new Db("studio");

  // ── Sign in ───────────────────────────────────────────────────────────────────
  let loginTarget = null; // null = both, or "campaigns" / "studio"
  function showLogin(target) {
    loginTarget = target || null;
    $("#loginView").classList.remove("hidden"); $("#appView").classList.add("hidden");
    $("#loginWhich").textContent = target ? `Sign in to the ${PROJECTS[target].name}.` :
      "Signs you in to both dashboards: the campaign admin, and the dylanalcoy.com admin (Ascot enquiries). If the two logins are different, you can add the second one afterwards.";
    $("#loginCancel").classList.toggle("hidden", !(C.signedIn || S.signedIn));
    $("#loginMsg").textContent = ""; $("#loginMsg").className = "msg";
    const s = C.session || S.session; if (s && s.email && !$("#lEmail").value) $("#lEmail").value = s.email;
  }
  $("#loginCancel").addEventListener("click", () => enterApp());
  $("#loginForm").addEventListener("submit", async e => {
    e.preventDefault();
    const m = $("#loginMsg"); m.textContent = "Signing in…"; m.className = "msg";
    const body = { email: $("#lEmail").value.trim(), password: $("#lPass").value };
    const targets = loginTarget ? [loginTarget] : ["campaigns", "studio"];
    const res = await Promise.all(targets.map(t => settle((t === "campaigns" ? C : S).auth("password", body))));
    const okCount = res.filter(r => r.ok).length;
    if (!okCount) { m.textContent = res[0].e.message; m.className = "msg err"; return; }
    $("#lPass").value = "";
    // Check admin rights where the project has a check.
    if (targets.includes("campaigns") && C.signedIn) {
      const ok = await C.rpc("is_admin").catch(() => false);
      if (!ok) { C.signOut(); if (okCount === 1) { m.textContent = "Signed in, but this account isn't on the campaign admin list."; m.className = "msg err"; return; } }
    }
    const missed = targets.filter((t, i) => !res[i].ok);
    if (missed.length) toast(`Signed in. The ${PROJECTS[missed[0]].name} uses different details: add it from the account screen.`);
    enterApp();
  });

  // ── Navigation ────────────────────────────────────────────────────────────────
  const TITLES = { home: "Today", traffic: "Traffic", members: "Members", inbox: "Inbox", account: "Account" };
  const loaders = {};
  let current = "home";
  function tab(name, opts = {}) {
    if (!loaders[name]) name = "home";
    current = name;
    document.querySelectorAll("[data-view]").forEach(v => v.classList.toggle("hidden", v.dataset.view !== name));
    document.querySelectorAll(".tabs button").forEach(b => b.dataset.tab === name ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
    $("#title").textContent = TITLES[name];
    if (location.hash.slice(1) !== name) history.replaceState(null, "", "#" + name);
    if (!opts.noScroll) window.scrollTo(0, 0);
    return load(name);
  }
  document.querySelectorAll(".tabs button").forEach(b => b.addEventListener("click", () => tab(b.dataset.tab)));
  $("#accountBtn").addEventListener("click", () => tab("account"));
  $("#refreshBtn").addEventListener("click", () => load(current, true));
  window.addEventListener("scroll", () => $("#top").classList.toggle("scrolled", scrollY > 4), { passive: true });

  let loading = 0, lastLoad = 0;
  async function load(name, manual) {
    loading++; $("#refreshBtn").classList.add("spin");
    try { await loaders[name](); lastLoad = Date.now(); stamp(); }
    catch (e) { if (e.message === SIGNED_OUT) { if (!C.signedIn && !S.signedIn) showLogin(); else load(name); } else { console.error(e); if (manual) toast(e.message); } }
    finally { if (--loading <= 0) { loading = 0; $("#refreshBtn").classList.remove("spin"); } }
  }
  function stamp() { $("#updated").textContent = lastLoad ? "Updated " + new Date(lastLoad).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : ""; }
  // Fresh numbers whenever the app comes back to the front, and every 2 minutes while it's open.
  document.addEventListener("visibilitychange", () => { if (!document.hidden && !$("#appView").classList.contains("hidden") && Date.now() - lastLoad > 30e3) load(current); });
  setInterval(() => { if (!document.hidden && !$("#appView").classList.contains("hidden") && current !== "account") load(current); }, 120e3);

  function enterApp() {
    if (!C.signedIn && !S.signedIn) return showLogin();
    $("#loginView").classList.add("hidden"); $("#appView").classList.remove("hidden");
    tab(location.hash.slice(1) || "home");
  }

  // ── Small shared pieces ───────────────────────────────────────────────────────
  const signInCard = which => `<div class="card"><p class="small muted" style="margin:0 0 10px">Not signed in to the ${esc(PROJECTS[which].name)}.</p><button class="btn" data-signin="${which}">Sign in</button></div>`;
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-signin]"); if (b) showLogin(b.dataset.signin);
    const g = e.target.closest("[data-go]"); if (g) { e.preventDefault(); tab(g.dataset.go); }
  });
  const svg = d => `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICON = {
    users: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5.5 6.5-5.5s5.5 2 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.8c1.8.7 3 2.4 3.5 5.2"/>'),
    chat: svg('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>'),
    mail: svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'),
    shield: svg('<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>'),
    alert: svg('<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 3.9L2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>'),
    pound: svg('<path d="M17 6.5A4 4 0 0 0 9 8v12"/><path d="M6 13h8"/><path d="M6 20h12"/>'),
    camera: svg('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>'),
  };
  const tile = (icon, color) => `<span class="ico-tile" style="color:${color};background:color-mix(in srgb,${color} 15%,transparent)">${ICON[icon]}</span>`;
  const errCard = (what, e) => `<div class="card small"><span class="err">Couldn't load ${esc(what)}.</span> <span class="muted">${esc(e && e.message || "")}</span></div>`;
  const kpi = (k, v, d, go) => `<${go ? `button data-go="${go}"` : "div"} class="kpi"><div class="k">${k}</div><div class="v">${v}</div><div class="d">${d || "&nbsp;"}</div></${go ? "button" : "div"}>`;
  function change(now, before) {
    now = Number(now) || 0; before = Number(before) || 0;
    if (!before) return now ? `<span class="up">new</span>` : "";
    const p = Math.round((now - before) / before * 100);
    return p === 0 ? "same as before" : `<span class="${p > 0 ? "up" : "down"}">${p > 0 ? "▲" : "▼"} ${Math.abs(p)}%</span> vs previous`;
  }
  const skeleton = n => `<div class="kpis">${Array.from({ length: n }, () => `<div class="kpi skel"></div>`).join("")}</div>`;

  // Bar chart for one series, with tap/hover tooltip.
  function barChart(points, { label, fmtT }) {
    const W = 600, H = 150, pad = 18, n = points.length || 1;
    const max = Math.max(1, ...points.map(p => p.v));
    const nice = (m => { const e = Math.pow(10, Math.floor(Math.log10(m))); return [1, 2, 2.5, 5, 10].map(x => x * e).find(x => x >= m); })(max);
    const bw = W / n, gap = Math.min(4, bw * 0.25);
    const y = v => (H - pad) - (v / nice) * (H - pad - 6);
    const bars = points.map((p, i) => {
      const h = Math.max(p.v ? 2 : 0, (H - pad) - y(p.v));
      const x = i * bw + gap / 2, w = Math.max(1, bw - gap), top = (H - pad) - h, r = Math.min(4, w / 2, h);
      const path = h ? `M${x},${H - pad}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${H - pad}Z` : "";
      return `<path class="bar" data-i="${i}" d="${path}"/><rect data-i="${i}" x="${i * bw}" y="0" width="${bw}" height="${H}" fill="transparent"/>`;
    }).join("");
    const ticks = [0, nice / 2, nice].map(v => `<line class="grid" x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${W}" y="${y(v) - 3}" text-anchor="end">${num(v)}</text>`).join("");
    const every = Math.ceil(n / 6);
    const xl = points.map((p, i) => i % every === 0 ? `<text class="axis" x="${i * bw + bw / 2}" y="${H - 3}" text-anchor="middle">${esc(p.short)}</text>` : "").join("");
    const id = "c" + Math.random().toString(36).slice(2, 8);
    setTimeout(() => {
      const box = document.getElementById(id); if (!box) return;
      const tip = box.querySelector(".tip"), svg = box.querySelector("svg");
      const showAt = i => {
        box.querySelectorAll(".bar").forEach(b => b.classList.toggle("on", b.dataset.i == i));
        if (i == null) return tip.classList.add("hidden");
        const p = points[i];
        tip.innerHTML = `<b>${num(p.v)}</b> ${esc(label)} · ${esc(fmtT(p))}`;
        tip.style.left = Math.min(Math.max((i + .5) / n * svg.clientWidth, 60), svg.clientWidth - 60) + "px";
        tip.classList.remove("hidden");
      };
      const pick = e => { const r = svg.getBoundingClientRect(); const i = Math.floor((e.clientX - r.left) / r.width * n); showAt(i >= 0 && i < n ? i : null); };
      svg.addEventListener("pointermove", pick); svg.addEventListener("pointerdown", pick);
      svg.addEventListener("pointerleave", () => showAt(null));
    });
    return `<div class="chart" id="${id}"><div class="tip hidden"></div><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(label)} over time">${ticks}${bars}${xl}</svg></div>`;
  }
  function spark(values) {
    const W = 300, H = 44, n = values.length, max = Math.max(1, ...values), bw = W / n;
    return `<div class="spark"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${values.map((v, i) => {
      const h = v ? Math.max(2, v / max * (H - 2)) : 0; return h ? `<rect class="bar" x="${i * bw + 1}" y="${H - h}" width="${Math.max(1, bw - 2)}" height="${h}" rx="1.5"/>` : "";
    }).join("")}</svg></div>`;
  }
  function heroArea(vals) {
    const W = 300, H = 64, n = vals.length, max = Math.max(1, ...vals);
    const pts = vals.map((v, i) => [i / (n - 1) * W, H - 4 - v / max * (H - 12)]);
    const line = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + "," + p[1].toFixed(1)).join("");
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="area" d="${line}L${W},${H}L0,${H}Z"/><path class="line" d="${line}"/></svg>`;
  }
  // Numbers count up when a screen first draws.
  const counted = new WeakSet();
  function countUp(root) {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    root.querySelectorAll("[data-count]").forEach(el => {
      const to = Number(el.dataset.count); if (!isFinite(to) || el.dataset.count === "" || counted.has(el)) return;
      counted.add(el);
      const t0 = performance.now(), d = 700, from = 0;
      const step = t => { const k = Math.min(1, (t - t0) / d), e = 1 - Math.pow(1 - k, 3); el.textContent = num(Math.round(from + (to - from) * e)); if (k < 1) requestAnimationFrame(step); };
      requestAnimationFrame(step);
    });
  }
  let firstDraw = {};
  function draw(view, html) {
    const el = $(`[data-view="${view}"]`);
    el.innerHTML = html;
    if (!firstDraw[view]) { firstDraw[view] = true; countUp(el); }
  }

  function rowsList(items, valueLabel) {
    if (!items.length) return `<div class="card small muted">Nothing yet.</div>`;
    const max = Math.max(1, ...items.map(r => r.v));
    return `<div class="list rows">${items.map(r => `<div class="rowi"><div class="lab">${r.label}</div><div class="val">${num(r.v)}${valueLabel ? " " + valueLabel : ""}</div><div class="meter"><span style="width:${r.v / max * 100}%"></span></div></div>`).join("")}</div>`;
  }

  // ── Data fetchers ─────────────────────────────────────────────────────────────
  let campaignsCache = null;
  async function campaigns() {
    if (!campaignsCache) campaignsCache = await C.get("campaigns?select=slug,name,site&order=created_at");
    return campaignsCache;
  }
  const report = (site, from, to) => C.rpc("analytics_report", { p_site: site || null, p_from: iso(from), p_to: iso(to), p_tz: TZ, p_filter: {} });

  async function memberCounts() {
    const list = await campaigns();
    const t0 = iso(startOfDay()), d7 = iso(daysAgo(6)), d30 = iso(daysAgo(29));
    return Promise.all(list.map(async c => {
      const f = `campaign=eq.${encodeURIComponent(c.slug)}`;
      const [all, today, w, m] = await Promise.all([C.count("members", f), C.count("members", `${f}&created_at=gte.${t0}`), C.count("members", `${f}&created_at=gte.${d7}`), C.count("members", `${f}&created_at=gte.${d30}`)]);
      return { ...c, all, today, w, m };
    }));
  }

  // Columns added by later updates may not exist yet; fall back to the basic ones.
  async function leads(limit = 40) {
    try { return await S.get(`chat_leads?select=id,name,email,phone,service,location,timing,details,site,channel,status,created_at&order=created_at.desc&limit=${limit}`); }
    catch (e) { if (e.message === SIGNED_OUT) throw e; return S.get(`chat_leads?select=id,name,email,phone,service,location,timing,details,site,status,created_at&order=created_at.desc&limit=${limit}`); }
  }
  async function projectsInfo() {
    try {
      const rows = await S.get("projects?select=id,title,code,job_date,job_location,paid,payment_url,payment_amount,payment_requested_at,steps&order=updated_at.desc&limit=200");
      const today = startOfDay(), in14 = daysAgo(-14);
      return {
        unpaid: rows.filter(p => p.payment_url && !p.paid),
        shoots: rows.filter(p => p.job_date && new Date(p.job_date + "T12:00") >= today && new Date(p.job_date + "T00:00") <= in14).sort((a, b) => a.job_date.localeCompare(b.job_date)),
        active: rows.filter(p => Array.isArray(p.steps) && p.steps.length && !p.steps.every(s => s.status === "completed")).length,
      };
    } catch (e) { if (e.message === SIGNED_OUT) throw e; return null; }
  }

  // ── Today ─────────────────────────────────────────────────────────────────────
  loaders.home = async () => {
    const el = $('[data-view="home"]');
    if (!el.innerHTML) el.innerHTML = skeleton(4);
    const t0 = startOfDay(), now = new Date(Date.now() + 60e3);
    const [rep, mem, inboxNew, privacy, welcomeFailed, lds, convos, proj] = await Promise.all([
      C.signedIn ? settle(report(null, t0, now)) : null,
      C.signedIn ? settle(memberCounts()) : null,
      C.signedIn ? settle(C.count("inbound_emails", "status=eq.new")) : null,
      C.signedIn ? settle(C.get("inbound_emails?select=id,due_at&is_privacy=eq.true&status=in.(new,in_progress)&order=due_at.asc")) : null,
      C.signedIn ? settle(C.count("members", "welcome_status=eq.failed")) : null,
      S.signedIn ? settle(leads(60)) : null,
      S.signedIn ? settle(S.count("chat_conversations", `created_at=gte.${iso(t0)}`)) : null,
      S.signedIn ? settle(projectsInfo()) : null,
    ]);
    const v = r => r && r.ok ? r.v : null;
    const R = v(rep), M = v(mem), L = v(lds), P = v(proj);
    const newLeads = L ? L.filter(l => l.status === "new") : null;
    const leadsToday = L ? L.filter(l => new Date(l.created_at) >= t0).length : null;
    const membersToday = M ? M.reduce((n, c) => n + c.today, 0) : null;
    updateInboxBadge((v(inboxNew) || 0) + (newLeads ? newLeads.length : 0));

    const hr = new Date().getHours();
    const hello = hr < 5 ? "Up late" : hr < 12 ? "Good morning" : hr < 18 ? "Good afternoon" : "Good evening";
    const hs = R ? (R.series || []).map(p => Number(p.visitors) || 0) : [];
    let h = `<div class="hero">
      ${R ? `<div class="livepill"><span class="live-dot"></span><span data-count="${R.live}">${num(R.live)}</span>&nbsp;live</div>` : ""}
      <div class="hi">${hello}</div>
      <div class="big" data-count="${R ? R.totals.visitors : ""}">${R ? num(R.totals.visitors) : "–"}</div>
      <div class="lbl">${R ? "visitors on your sites today" : "Sign in to the campaign admin to see traffic"}</div>
      <div class="row2">
        ${R ? `<div class="mini"><b>${num(R.totals.views)}</b>page views</div>` : ""}
        ${M ? `<div class="mini"><b>+${num(membersToday)}</b>members today</div>` : ""}
        ${newLeads ? `<div class="mini"><b>${num(newLeads.length)}</b>enquiries waiting</div>` : ""}
      </div>
      ${hs.length > 1 ? heroArea(hs) : ""}
    </div>`;
    h += `<div class="kpis" style="margin-top:10px">`;
    h += kpi(tile("users", "var(--emp)"), M ? `<span data-count="${M.reduce((n, c) => n + c.all, 0)}">${num(M.reduce((n, c) => n + c.all, 0))}</span>` : "–", M ? `members · +${num(M.reduce((n, c) => n + c.w, 0))} this week` : "", "members");
    h += kpi(tile("chat", "var(--ascot)"), L ? `<span data-count="${leadsToday}">${num(leadsToday)}</span>` : "–", L ? `new ${leadsToday === 1 ? "enquiry" : "enquiries"} today` : "", "inbox");
    h += `</div>`;

    // Needs you
    const todo = [];
    if (newLeads && newLeads.length) todo.push({ i: "chat", c: "var(--ascot)", go: "inbox", t: `${plural(newLeads.length, "enquiry", "enquiries")} to answer`, s: newLeads.slice(0, 3).map(l => l.name).join(", "), b: newLeads.length });
    const nIn = v(inboxNew); if (nIn) todo.push({ i: "mail", c: "var(--series)", go: "inbox", t: `${plural(nIn, "new email")} in the campaign inbox`, s: "privacy@, hello@ and replies", b: nIn });
    const priv = v(privacy); if (priv && priv.length) {
      const over = priv.filter(r => r.due_at && new Date(r.due_at) < new Date()).length;
      todo.push({ i: "shield", c: "var(--ns)", go: "inbox", t: `${plural(priv.length, "privacy request")} open`, s: over ? `${over} overdue` : `next due ${new Date(priv[0].due_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`, b: priv.length, bad: over > 0 });
    }
    const wf = v(welcomeFailed); if (wf) todo.push({ i: "alert", c: "var(--bad)", href: LINKS.campaignAdmin + "#welcome", t: `${plural(wf, "welcome email")} not delivered`, s: "Retry from the campaign admin", b: wf, bad: true });
    if (P && P.unpaid.length) todo.push({ i: "pound", c: "var(--warn)", href: LINKS.studioAdmin, t: `${plural(P.unpaid.length, "unpaid invoice")}`, s: P.unpaid.slice(0, 3).map(p => `${p.title}${p.payment_amount ? " " + p.payment_amount : ""}`).join(", "), b: P.unpaid.length });
    if (P && P.shoots.length) todo.push({ i: "camera", c: "var(--emp)", href: LINKS.studioAdmin, t: `${plural(P.shoots.length, "shoot")} in the next 2 weeks`, s: P.shoots.slice(0, 2).map(p => `${new Date(p.job_date + "T12:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} · ${p.title}`).join(" · "), b: P.shoots.length, calm: true });
    h += `<h2>Needs you</h2>`;
    h += todo.length ? `<div class="list">${todo.map(x => `<${x.go ? `button data-go="${x.go}"` : `a href="${x.href}" target="_blank" rel="noopener"`} class="item">
        ${tile(x.i, x.c)}<div class="main"><div class="t" style="white-space:normal">${esc(x.t)}</div><div class="s">${esc(x.s || "")}</div></div>
        <span class="badge${x.bad ? " bad" : x.calm ? " calm" : ""}">${num(x.b)}</span><span class="chev">›</span></${x.go ? "button" : "a"}>`).join("")}</div>`
      : `<div class="card allclear"><span style="font-size:20px">✓</span> All clear. Nothing waiting for you.</div>`;

    // Sites
    h += `<h2>Your sites <span class="more small"><a href="#traffic" data-go="traffic">Traffic ›</a></span></h2><div class="sites">`;
    for (const site of SITES) {
      const camp = M && site.campaign ? M.find(c => c.slug === site.campaign) : null;
      if (site.campaign && M && !camp) continue; // campaign not set up yet (e.g. Build More Reactors before its SQL runs)
      const host = site.host || (camp && camp.site) || "";
      const a = R && site.host ? (R.sites || []).find(s => s.host === site.host) : null;
      const sl = L && site.lead ? L.filter(l => (l.site || "ascotvisuals") === site.lead) : null;
      const stats = [];
      if (a) stats.push(`<div class="stat"><b>${num(a.visitors)}</b>visitors today</div>`);
      else if (R && !site.host) stats.push(`<div class="stat"><b>–</b>not tracked yet</div>`);
      if (camp) stats.push(`<div class="stat"><b>${num(camp.all)}</b>members${camp.today ? ` <span class="up">+${num(camp.today)}</span>` : ""}</div>`);
      if (sl) stats.push(`<div class="stat"><b>${num(sl.filter(l => l.status === "new").length)}</b>enquiries waiting</div>`);
      if (a && a.conversions) stats.push(`<div class="stat"><b>${num(a.conversions)}</b>conversions</div>`);
      h += `<div class="site" style="--c:${site.color}"><div class="head"><span class="dot" style="background:${site.color}"></span><div class="name">${esc(site.name)} <div class="host">${esc(host)}</div></div></div>
        <div class="stats">${stats.join("") || `<div class="stat muted">Sign in to see numbers</div>`}</div></div>`;
    }
    h += `</div>`;

    if (v(convos) != null) h += `<p class="small muted" style="margin:10px 4px 0">${plural(v(convos), "website chat")} started today on the Ascot site.</p>`;
    const failed = [[rep, "traffic"], [mem, "members"], [lds, "enquiries"]].filter(([r]) => r && !r.ok && r.e.message !== SIGNED_OUT);
    failed.forEach(([r, what]) => { h += `<div style="margin-top:10px">${errCard(what, r.e)}</div>`; });
    if (!C.signedIn) h += `<h2>Campaigns</h2>` + signInCard("campaigns");
    if (!S.signedIn) h += `<h2>Ascot and dylanalcoy.com</h2>` + signInCard("studio");
    draw("home", h);
  };

  function updateInboxBadge(n) { const b = $("#inboxBadge"); b.textContent = n > 99 ? "99+" : n; b.classList.toggle("hidden", !n); }

  // ── Traffic ───────────────────────────────────────────────────────────────────
  const RANGES = { today: "Today", yesterday: "Yesterday", "7d": "7 days", "30d": "30 days", "90d": "90 days" };
  const tState = { range: "today", site: "" };
  function rangeDates(r) {
    const now = new Date(Date.now() + 60e3);
    if (r === "today") return [startOfDay(), now];
    if (r === "yesterday") return [daysAgo(1), startOfDay()];
    const n = { "7d": 7, "30d": 30, "90d": 90 }[r];
    return [daysAgo(n - 1), now];
  }
  loaders.traffic = async () => {
    const el = $('[data-view="traffic"]');
    if (!C.signedIn) { el.innerHTML = signInCard("campaigns"); return; }
    const chips = `<div class="chips" style="margin-top:8px">${Object.entries(RANGES).map(([k, l]) => `<button class="chip" data-range="${k}" aria-pressed="${tState.range === k}">${l}</button>`).join("")}</div>
      <div class="chips"><button class="chip" data-site="" aria-pressed="${!tState.site}">All sites</button>${SITES.filter(s => s.host).map(s => `<button class="chip" data-site="${s.host}" aria-pressed="${tState.site === s.host}">${esc(s.name)}</button>`).join("")}</div>`;
    if (!el.dataset.ready) {
      el.dataset.ready = 1;
      el.addEventListener("click", e => {
        const c = e.target.closest("[data-range],[data-site]"); if (!c) return;
        if (c.dataset.range) tState.range = c.dataset.range; else tState.site = c.dataset.site;
        el.querySelectorAll("[data-range]").forEach(b => b.setAttribute("aria-pressed", b.dataset.range === tState.range));
        el.querySelectorAll("[data-site]").forEach(b => b.setAttribute("aria-pressed", b.dataset.site === tState.site));
        $("#tBody").style.opacity = .45; load("traffic", true);
      });
      el.innerHTML = chips + `<div id="tBody">${skeleton(4)}</div>`;
    }
    const [from, to] = rangeDates(tState.range);
    const R = await report(tState.site, from, to);
    const T = R.totals, Pv = R.previous || {};
    const hourly = R.hourly;
    const series = (R.series || []).map(p => {
      const d = new Date(String(p.t).slice(0, 19)); // local wall-clock time from the report
      return { v: Number(p.visitors) || 0, d, short: hourly ? d.toLocaleTimeString("en-GB", { hour: "2-digit" }) : d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) };
    });
    const cmpNote = tState.range === "today" ? "" : null;
    let h = `<div class="kpis" style="margin-top:12px">`;
    h += kpi(`<span class="live-dot"></span>On ${tState.site ? "the site" : "your sites"} now`, num(R.live), "active in the last 5 minutes");
    h += kpi("Visitors", num(T.visitors), cmpNote ?? change(T.visitors, Pv.visitors));
    h += kpi("Visits", num(T.visits), cmpNote ?? change(T.visits, Pv.visits));
    h += kpi("Page views", num(T.views), cmpNote ?? change(T.views, Pv.views));
    h += kpi("Avg visit", dur(T.avg_visit_seconds), `${T.bounce_rate}% left after one page`);
    h += kpi("Conversions", num(T.conversions), `${T.conversion_rate}% of visits`);
    h += `</div>`;
    h += `<h2>Visitors ${hourly ? "by hour" : "by day"}</h2><div class="card">${barChart(series, { label: "visitors", fmtT: p => hourly ? p.d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : p.d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) })}</div>`;
    if (!tState.site && (R.sites || []).length > 1) {
      h += `<h2>By site</h2><div class="list">${R.sites.map(s => {
        const meta = SITES.find(x => x.host === s.host) || {};
        return `<button class="item" data-site="${esc(s.host)}"><span class="dot" style="background:${meta.color || "var(--ink3)"}"></span><div class="main"><div class="t">${esc(s.name)}</div><div class="s">${num(s.visits)} visits · ${num(s.views)} views · avg ${dur(s.avg_visit_seconds)}${s.conversions ? ` · ${num(s.conversions)} conversions` : ""}</div></div><div class="r"><b>${num(s.visitors)}</b><div class="tiny muted">visitors</div></div></button>`;
      }).join("")}</div>`;
    }
    const top = (arr, f, n = 6) => (arr || []).slice(0, n).map(f);
    h += `<h2>Top pages</h2>` + rowsList(top(R.pages, p => ({ label: `${!tState.site ? `<span class="faint">${esc((SITES.find(s => s.host === p.site) || {}).name || p.site)}</span> ` : ""}${esc(p.path)}`, v: Number(p.views) })), "views");
    h += `<h2>Where visitors came from</h2>` + rowsList(top(R.sources, s => ({ label: esc(s.name || "Direct"), v: Number(s.visits) })), "visits");
    h += `<h2>Countries</h2>` + rowsList(top(R.countries, c => ({ label: `${flag(c.code)} ${esc(country(c.code))}`, v: Number(c.visits) })), "visits");
    if ((R.events || []).length) h += `<h2>Clicks and actions</h2>` + rowsList(top(R.events, ev => ({ label: esc(ev.name), v: Number(ev.count) })));
    const recent = (R.recent || []).slice(0, 8);
    if (recent.length) h += `<h2>Latest visits</h2><div class="list">${recent.map(r => `<div class="item"><div class="main"><div class="t">${flag(r.country)} ${esc((r.pages && r.pages[0] && r.pages[0].path) || "/")}</div><div class="s">${esc((SITES.find(s => s.host === r.site) || {}).name || r.site)} · ${esc(r.source || "Direct")} · ${esc(r.device || "")} · ${plural(r.views, "page")}${r.converted ? " · converted" : ""}</div></div><div class="r tiny muted">${ago(r.started)}</div></div>`).join("")}</div>`;
    h += `<p style="margin:16px 4px"><a href="${LINKS.analytics}" target="_blank" rel="noopener">Full analytics dashboard ↗</a></p>`;
    $("#tBody").innerHTML = h; $("#tBody").style.opacity = 1;
  };

  // ── Members ───────────────────────────────────────────────────────────────────
  loaders.members = async () => {
    const el = $('[data-view="members"]');
    if (!C.signedIn) { el.innerHTML = signInCard("campaigns"); return; }
    if (!el.innerHTML) el.innerHTML = skeleton(2);
    const d30 = daysAgo(29);
    const [M, recentRes, days] = await Promise.all([
      memberCounts(),
      C.get("members?select=id,email,first_name,campaign,country,created_at&order=created_at.desc&limit=40")
        .catch(e => { if (e.message === SIGNED_OUT) throw e; return C.get("members?select=id,email,first_name,campaign,created_at&order=created_at.desc&limit=40"); }),
      C.get(`members?select=campaign,created_at&created_at=gte.${iso(d30)}&order=created_at.asc&limit=10000`),
    ]);
    const total = M.reduce((n, c) => n + c.all, 0);
    let h = `<div class="kpis" style="margin-top:8px">${kpi("Members, all lists", num(total), `+${num(M.reduce((n, c) => n + c.today, 0))} today`)}${kpi("Last 30 days", "+" + num(M.reduce((n, c) => n + c.m, 0)), `+${num(M.reduce((n, c) => n + c.w, 0))} in the last 7 days`)}</div>`;
    h += `<h2>Lists</h2>`;
    for (const c of M) {
      const site = SITES.find(s => s.campaign === c.slug) || {};
      const daily = Array.from({ length: 30 }, (_, i) => { const a = daysAgo(29 - i), b = daysAgo(28 - i); return days.filter(r => r.campaign === c.slug && new Date(r.created_at) >= a && new Date(r.created_at) < b).length; });
      h += `<div class="card"><div class="row" style="display:flex;align-items:center;gap:10px"><span class="dot" style="background:${site.color || "var(--ink3)"}"></span><div style="flex:1"><b>${esc(c.name)}</b><div class="tiny faint">${esc(c.site)}</div></div><div style="text-align:right"><div style="font-size:26px;font-weight:750" class="num">${num(c.all)}</div></div></div>
        <div class="small muted" style="margin:6px 0 8px 20px">+${num(c.today)} today · +${num(c.w)} this week · +${num(c.m)} in 30 days</div>${spark(daily)}<div class="tiny faint" style="display:flex;justify-content:space-between"><span>30 days ago</span><span>today</span></div></div>`;
    }
    h += `<h2>Latest sign-ups <span class="more small"><a href="${LINKS.campaignAdmin}#members" target="_blank" rel="noopener">All ↗</a></span></h2>`;
    h += recentRes.length ? `<div class="list">${recentRes.map(r => {
      const site = SITES.find(s => s.campaign === r.campaign) || {};
      return `<div class="item"><span class="dot" style="background:${site.color || "var(--ink3)"}"></span><div class="main"><div class="t">${r.country ? flag(r.country) + " " : ""}${esc(r.first_name || r.email.split("@")[0])}</div><div class="s">${esc(r.email)} · ${esc((M.find(c => c.slug === r.campaign) || {}).name || r.campaign)}</div></div><div class="r tiny muted">${ago(r.created_at)}</div></div>`;
    }).join("")}</div>` : `<div class="card small muted">No members yet.</div>`;
    el.innerHTML = h;
  };

  // ── Inbox: enquiries, campaign emails, sent emails ────────────────────────────
  const iState = { leadFilter: "new" };
  const CHANNEL = { chat: "chat", form: "contact form", email: "email" };
  const LEAD_SITE = { ascotvisuals: "Ascot", dylanalcoy: "dylanalcoy.com" };
  let leadRows = [];
  loaders.inbox = async () => {
    const el = $('[data-view="inbox"]');
    if (!el.innerHTML) el.innerHTML = skeleton(2);
    const [L, mail, sends] = await Promise.all([
      S.signedIn ? settle(leads(80)) : null,
      C.signedIn ? settle(C.get("inbound_emails?select=id,campaign,from_address,from_header,subject,is_privacy,status,received_at,due_at&status=neq.spam&order=received_at.desc&limit=20")) : null,
      C.signedIn ? settle(C.get("email_sends?select=id,campaign,kind,subject,recipients,sent,failed,status,created_at&kind=eq.broadcast&order=created_at.desc&limit=6")) : null,
    ]);
    for (const r of [L, mail, sends]) if (r && !r.ok && r.e.message === SIGNED_OUT) throw r.e;
    let h = "";

    h += `<h2>Enquiries <span class="more small"><a href="${LINKS.studioAdmin}" target="_blank" rel="noopener">Open ↗</a></span></h2>`;
    if (!L) h += signInCard("studio");
    else if (!L.ok) h += errCard("enquiries", L.e);
    else {
      leadRows = L.v;
      const nNew = leadRows.filter(l => l.status === "new").length;
      h += `<div class="chips"><button class="chip" data-lf="new" aria-pressed="${iState.leadFilter === "new"}">Waiting (${num(nNew)})</button><button class="chip" data-lf="all" aria-pressed="${iState.leadFilter === "all"}">All recent</button></div>`;
      const shown = leadRows.filter(l => iState.leadFilter === "all" || l.status === "new");
      h += shown.length ? `<div class="list" style="margin-top:6px">${shown.map(leadHtml).join("")}</div>` : `<div class="card allclear" style="margin-top:6px"><span style="font-size:20px">✓</span> No enquiries waiting.</div>`;
    }

    h += `<h2>Campaign inbox <span class="more small"><a href="${LINKS.campaignAdmin}#inbox" target="_blank" rel="noopener">Open ↗</a></span></h2>`;
    if (!mail) h += signInCard("campaigns");
    else if (!mail.ok) h += errCard("emails", mail.e);
    else h += mail.v.length ? `<div class="list">${mail.v.map(m => {
      const overdue = m.is_privacy && m.due_at && new Date(m.due_at) < new Date() && m.status !== "done";
      const from = (m.from_header || m.from_address || "").replace(/<.*>/, "").trim() || m.from_address;
      return `<a class="item" href="${LINKS.campaignAdmin}#inbox" target="_blank" rel="noopener"><div class="main"><div class="t">${esc(m.subject || "(no subject)")}</div><div class="s">${esc(from)}${m.campaign ? " · " + esc(SITES.find(s => s.campaign === m.campaign)?.name || m.campaign) : ""}</div></div>
        <div class="r"><span class="pill ${overdue ? "overdue" : m.status}">${overdue ? "overdue" : m.is_privacy ? "privacy" : { new: "new", in_progress: "in progress", done: "done" }[m.status] || m.status}</span><div class="tiny muted" style="margin-top:3px">${ago(m.received_at)}</div></div></a>`;
    }).join("")}</div>` : `<div class="card small muted">No emails yet.</div>`;

    if (sends && sends.ok && sends.v.length) {
      h += `<h2>Emails you sent</h2><div class="list">${sends.v.map(s => `<div class="item"><div class="main"><div class="t">${esc(s.subject)}</div><div class="s">${esc(SITES.find(x => x.campaign === s.campaign)?.name || s.campaign)} · ${new Date(s.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</div></div>
        <div class="r"><b>${num(s.sent)}</b><span class="tiny muted">/${num(s.recipients)}</span><div class="tiny">${s.status === "sending" ? `<span class="pill in_progress">sending</span>` : s.failed ? `<span class="pill failed">${num(s.failed)} failed</span>` : `<span class="muted">delivered</span>`}</div></div></div>`).join("")}</div>`;
    }
    el.innerHTML = h;
    if (!el.dataset.ready) { el.dataset.ready = 1; el.addEventListener("click", inboxClick); }
  };
  function leadHtml(l) {
    const src = `${LEAD_SITE[l.site || "ascotvisuals"] || l.site} · ${CHANNEL[l.channel] || "chat"}`;
    const det = [["Job", l.service], ["Where", l.location], ["When", l.timing], ["Email", l.email && `<a href="mailto:${esc(l.email)}">${esc(l.email)}</a>`, true], ["Phone", l.phone && `<a href="tel:${esc(l.phone.replace(/[^\d+]/g, ""))}">${esc(l.phone)}</a>`, true]]
      .filter(r => r[1]).map(([k, v, raw]) => `<dt>${k}</dt><dd>${raw ? v : esc(v)}</dd>`).join("");
    return `<div class="lead" data-lead="${l.id}"><button aria-expanded="false"><span class="dot" style="background:${l.site === "dylanalcoy" ? "var(--dylan)" : "var(--ascot)"}"></span>
      <div class="main" style="flex:1;min-width:0"><div class="t" style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(l.name)} ${l.status !== "new" ? `<span class="pill ${l.status}">${esc(l.status)}</span>` : ""}</div>
      <div class="s small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(l.service || (l.details || "").slice(0, 80) || src)}</div></div>
      <div class="r tiny muted" style="text-align:right">${ago(l.created_at)}<div>${esc(src)}</div></div></button>
      <div class="body hidden"><dl>${det}</dl>${l.details ? `<div class="msgtext">${esc(l.details)}</div>` : ""}
      <div class="actions">${l.email ? `<a class="btn primary" href="mailto:${esc(l.email)}?subject=${encodeURIComponent("Re: your enquiry")}">Email</a>` : ""}${l.phone ? `<a class="btn" href="tel:${esc(l.phone.replace(/[^\d+]/g, ""))}">Call</a>` : ""}
      ${l.status === "new" ? `<button class="btn" data-mark="replied">Mark replied</button>` : `<button class="btn" data-mark="new">Mark waiting</button>`}${l.status !== "closed" ? `<button class="btn" data-mark="closed">Close</button>` : ""}
      <a class="btn" href="${LINKS.studioAdmin}" target="_blank" rel="noopener">AI draft ↗</a></div></div></div>`;
  }
  async function inboxClick(e) {
    const lf = e.target.closest("[data-lf]");
    if (lf) { iState.leadFilter = lf.dataset.lf; return load("inbox"); }
    const mark = e.target.closest("[data-mark]");
    if (mark) {
      const box = mark.closest("[data-lead]"); mark.disabled = true;
      try {
        const rows = await S.patch(`chat_leads?id=eq.${box.dataset.lead}`, { status: mark.dataset.mark });
        if (!rows || !rows.length) throw new Error("Not saved. Is this account still an admin?");
        toast(mark.dataset.mark === "replied" ? "Marked as replied" : mark.dataset.mark === "closed" ? "Closed" : "Marked as waiting");
        load("inbox"); load("home");
      } catch (x) { mark.disabled = false; toast(x.message === SIGNED_OUT ? "Signed out. Sign in again." : x.message); }
      return;
    }
    const head = e.target.closest(".lead > button");
    if (head) { const body = head.nextElementSibling; const open = body.classList.toggle("hidden") === false; head.setAttribute("aria-expanded", open); }
  }

  // ── Account ───────────────────────────────────────────────────────────────────
  loaders.account = async () => {
    const el = $('[data-view="account"]');
    const row = (id, db) => {
      const s = db.session;
      return `<div class="item"><div class="main"><div class="t">${esc(PROJECTS[id].name)}</div><div class="s">${s ? "Signed in as " + esc(s.email || "admin") : "Not signed in"}</div></div>
        ${s ? `<button class="btn" data-signout="${id}">Sign out</button>` : `<button class="btn primary" data-signin="${id}">Sign in</button>`}</div>`;
    };
    const standalone = matchMedia("(display-mode: standalone)").matches || window.Capacitor;
    el.innerHTML = `<h2>Sign-ins</h2><div class="list">${row("campaigns", C)}${row("studio", S)}</div>
      <p class="small muted" style="margin:8px 4px">The campaign sign-in is shared with the campaign admin pages on this site. Nothing secret is stored in the app: only your own sign-in, which Supabase's security rules check on every request.</p>
      ${standalone ? "" : `<h2>Install</h2><div class="card small">${deferredInstall ? `<button class="btn primary" id="installBtn">Install HQ on this phone</button>` : `In Chrome, tap <b>⋮</b> then <b>Install app</b> (or <b>Add to Home screen</b>). HQ then opens full screen from its own icon.`}</div>`}
      <h2>Full dashboards</h2><div class="list">
        <a class="item" href="${LINKS.campaignAdmin}" target="_blank" rel="noopener"><div class="main"><div class="t">Campaign admin</div><div class="s">Write emails, welcome email, members, inbox</div></div><span class="chev">↗</span></a>
        <a class="item" href="${LINKS.analytics}" target="_blank" rel="noopener"><div class="main"><div class="t">Analytics</div><div class="s">Every report, filters, visit paths</div></div><span class="chev">↗</span></a>
        <a class="item" href="${LINKS.studioAdmin}" target="_blank" rel="noopener"><div class="main"><div class="t">dylanalcoy.com admin</div><div class="s">Enquiries, AI replies, projects, gallery, prints</div></div><span class="chev">↗</span></a>
      </div>`;
    const ib = $("#installBtn"); if (ib) ib.addEventListener("click", async () => { deferredInstall.prompt(); await deferredInstall.userChoice; deferredInstall = null; loaders.account(); });
  };
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-signout]"); if (!b) return;
    (b.dataset.signout === "campaigns" ? C : S).signOut(); campaignsCache = null;
    ["home", "traffic", "members", "inbox"].forEach(v => { const s = $(`[data-view="${v}"]`); s.innerHTML = ""; delete s.dataset.ready; });
    if (!C.signedIn && !S.signedIn) showLogin(); else loaders.account();
  });

  // ── Install + offline shell ───────────────────────────────────────────────────
  let deferredInstall = null;
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); deferredInstall = e; if (current === "account") loaders.account(); });
  if ("serviceWorker" in navigator && location.protocol === "https:" && !window.Capacitor) navigator.serviceWorker.register("sw.js").catch(() => {});

  enterApp();
})();
