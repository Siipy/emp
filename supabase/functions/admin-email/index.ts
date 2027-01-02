// admin-email: everything the admin dashboard does that needs the Resend key.
//
//   POST { action: "preview",   campaign, subject, preheader, body }            → { html }
//   POST { action: "test",      campaign, subject, preheader, body }            → sends to you only
//   POST { action: "broadcast", campaign, subject, preheader, body,
//          client_key, confirm_count }                                         → { send_id }
//   POST { action: "reply",     inbound_id, body }                              → replies to an inbound email (branded, one-to-one)
//   POST { action: "reply_preview", inbound_id, body }                          → { html } what that reply will look like (sends nothing)
//   POST { action: "outreach_preview", campaign, from, to, subject, body }      → { html } (sends nothing)
//   POST { action: "outreach_send",    campaign, from, to, subject, body, client_key } → sends one new one-to-one email
//        from outreach@ (or hello@ / privacy@). Same layout and writing syntax as the newsletters, but no unsubscribe
//        footer, a light "Dylan, Federalise Europe" signature, and always on Resend. Replies and outreach share the cap
//        ONE_TO_ONE_CAP (default 40 per rolling 24 hours) so they can't use up Resend's free 100 a day.
//   POST { action: "welcome_retry", campaign }                                  → re-sends failed welcomes
//   POST { action: "approval_preview", helper_id }                              → { html, to, subject } (sends nothing)
//   POST { action: "approve_email",    helper_id, resend? }                     → approves the helper and emails them once
//   POST { action: "contribution_notify", contribution_id, kind: "reply"|"status" } → tells a contributor, by email, that
//        there is news on their contribution (no message text is sent; they read it on their dashboard). Obeys the on/off
//        switch and daily cap in public.contribution_notice_settings and the contributor's own opt-out.
//
// Every request must carry the signed-in user's access token (Authorization: Bearer …),
// and that user must be listed in public.admins. Nothing here trusts the web page.
//
// One exception, called by the database (supabase/welcome.sql), not by a person:
//   POST { action: "welcome", member_id } with header x-welcome-key   → sends one welcome email
// The key is a random value only the database and this function can read.
//
// Newsletters (test + broadcast) for Federalise Europe, sent from news@news.federalise.eu, go through Brevo when the
// BREVO_API_KEY secret is set; everything else (welcome, approval, replies, notices, End Marginal Pricing) stays on Resend.
// Without BREVO_API_KEY, everything keeps using Resend exactly as before.
//
// Follow-up emails after the welcome (supabase/welcome-series.sql), also called by the database, every 15 minutes:
//   POST { action: "series_run" } with header x-welcome-key   → sends the few follow-ups that are due
// Which sender: Federalise Europe's go through Brevo (news@news.federalise.eu), because they are not transactional and this
// keeps Resend's free 100 a day for welcomes, approvals, replies and notices. End Marginal Pricing has no Brevo domain, so its
// follow-ups use Resend. Limits per rolling 24 hours: Brevo series ≤ SERIES_BREVO_CAP (default 100) and never past the
// shared BREVO_DAILY_CAP (default 300) once newsletters are counted; Resend series ≤ SERIES_RESEND_CAP (default 40).
//
// Secrets (Dashboard → Edge Functions → Secrets): RESEND_API_KEY, BREVO_API_KEY (optional: BREVO_DAILY_CAP default 300, SERIES_BREVO_CAP default 100, SERIES_RESEND_CAP default 40)
// Single file on purpose, so it can be pasted into the Supabase dashboard editor.

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

// ── Campaigns ──────────────────────────────────────────────────────────────────────
type Brand = {
  name: string; site: string; welcomeFrom: string; newsFrom: string; helloFrom: string; replyTo: string; privacy: string; icon: string;
  bg: string; card: string; ink: string; muted: string; link: string; accent: string; accentInk: string; rule: string;
  headFont: string; bodyFont: string; headBg: string; headInk: string; signoff: string;
};
const BRANDS: Record<string, Brand> = {
  "end-marginal-pricing": {
    name: "End Marginal Pricing", site: "endmarginalpricing.org",
    welcomeFrom: "End Marginal Pricing <welcome@endmarginalpricing.org>", newsFrom: "End Marginal Pricing <news@endmarginalpricing.org>",
    helloFrom: "End Marginal Pricing <hello@endmarginalpricing.org>", replyTo: "hello@endmarginalpricing.org",
    privacy: "privacy@endmarginalpricing.org",
    icon: "https://endmarginalpricing.org/assets/icons/apple-touch-icon.png",
    bg: "#f1ece2", card: "#fbf8f2", ink: "#16140f", muted: "#4a463d", link: "#1f7a4a", accent: "#1f7a4a", accentInk: "#ffffff", rule: "#cfc6b4",
    headFont: "'Arial Narrow', 'Helvetica Neue', Arial, sans-serif", bodyFont: "Georgia, 'Times New Roman', serif",
    headBg: "#16140f", headInk: "#f1ece2", signoff: "Cut the link. Cut the bills.",
  },
  "federalise-europe": {
    name: "Federalise Europe", site: "federalise.eu",
    welcomeFrom: "Federalise Europe <welcome@federalise.eu>", newsFrom: "Federalise Europe <news@federalise.eu>",
    helloFrom: "Federalise Europe <hello@federalise.eu>", replyTo: "hello@federalise.eu",
    privacy: "privacy@federalise.eu",
    icon: "https://federalise.eu/assets/icons/apple-touch-icon.png",
    bg: "#00174D", card: "#ffffff", ink: "#001A57", muted: "#3d4a6b", link: "#003399", accent: "#FFCC00", accentInk: "#001A57", rule: "#d6dcea",
    headFont: "'Helvetica Neue', Arial, sans-serif", bodyFont: "'Helvetica Neue', Arial, sans-serif",
    headBg: "#003399", headInk: "#ffffff", signoff: "One union. Finish it.",
  },
};

// Campaign emails may only go out from these addresses (default: news@). Anything else is rejected.
function campaignFrom(brand: Brand, sender: unknown): string {
  const s = String(sender || "news");
  if (s === "news") return brand.newsFrom;
  if (s === "hello") return brand.helloFrom;
  throw new HttpError(400, "Unknown sender address.");
}

// ── Small helpers ──────────────────────────────────────────────────────────────────
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!.replace(/\/$/, "");
function secretKey(): string {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default; if (k) return k; } catch { /* fall through */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}
function dbHeaders(extra: Record<string, string> = {}) {
  const k = secretKey();
  const h: Record<string, string> = { apikey: k, "Content-Type": "application/json", ...extra };
  if (!k.startsWith("sb_")) h.Authorization = "Bearer " + k;
  return h;
}
async function db(path: string, init: RequestInit & { prefer?: string } = {}) {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init, headers: dbHeaders(init.prefer ? { Prefer: init.prefer } : {}),
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function requireAdmin(req: Request): Promise<{ id: string; email: string }> {
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) throw new HttpError(401, "Not signed in");
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { apikey: secretKey(), Authorization: "Bearer " + token } });
  if (!r.ok) throw new HttpError(401, "Session expired. Sign in again.");
  const user = await r.json();
  const rows = await db(`admins?select=user_id&user_id=eq.${encodeURIComponent(user.id)}`);
  if (!rows.length) throw new HttpError(403, "This account is not an admin.");
  return { id: user.id, email: user.email };
}
class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

// ── Markdown-lite → email HTML ─────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
const safeUrl = (u: string) => /^(https?:\/\/|mailto:)/i.test(u) ? u : "#";

function inline(s: string, b: Brand) {
  // s is already HTML-escaped
  return s
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, u) => `<a href="${esc(safeUrl(unesc(u)))}" style="color:${b.link};text-decoration:underline">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
}

function renderBody(md: string, b: Brand) {
  const p = `margin:0 0 18px;font-family:${b.bodyFont};font-size:17px;line-height:1.6;color:${b.ink}`;
  const blocks = md.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
  return blocks.map((raw) => {
    const blk = raw.trim();
    const btn = blk.match(/^\[button:\s*([^\]]+)\]\(([^)\s]+)\)$/i);
    if (btn) {
      return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 24px"><tr><td style="background:${b.accent};border-radius:4px">` +
        `<a href="${esc(safeUrl(btn[2]))}" style="display:inline-block;padding:14px 26px;font-family:${b.headFont};font-size:16px;font-weight:700;letter-spacing:.02em;color:${b.accentInk};text-decoration:none">${esc(btn[1])}</a></td></tr></table>`;
    }
    if (/^-{3,}$/.test(blk)) return `<hr style="border:0;border-top:1px solid ${b.rule};margin:26px 0">`;
    const e = esc(blk);
    const h = e.match(/^(#{1,3})\s+(.*)$/s);
    if (h) {
      const size = h[1].length === 1 ? 28 : h[1].length === 2 ? 22 : 18;
      return `<h${h[1].length} style="margin:8px 0 14px;font-family:${b.headFont};font-size:${size}px;line-height:1.15;font-weight:800;letter-spacing:-.01em;color:${b.ink}">${inline(h[2], b)}</h${h[1].length}>`;
    }
    const lines = e.split("\n");
    if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
      return `<ul style="margin:0 0 18px;padding-left:22px">` +
        lines.map((l) => `<li style="${p};margin-bottom:6px">${inline(l.replace(/^\s*[-*]\s+/, ""), b)}</li>`).join("") + `</ul>`;
    }
    if (lines.every((l) => /^&gt;\s?/.test(l))) {
      return `<blockquote style="margin:0 0 18px;padding:2px 0 2px 16px;border-left:3px solid ${b.accent}">` +
        `<p style="${p};font-style:italic;margin:0">${inline(lines.map((l) => l.replace(/^&gt;\s?/, "")).join("<br>"), b)}</p></blockquote>`;
    }
    return `<p style="${p}">${inline(lines.join("<br>"), b)}</p>`;
  }).join("\n");
}

function renderText(md: string) {
  return md.replace(/\r\n/g, "\n").trim()
    .replace(/^\[button:\s*([^\]]+)\]\(([^)\s]+)\)$/gim, "$1: $2")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1$2")
    .replace(/^#{1,3}\s+/gm, "");
}

const UNSUB = "%%UNSUBSCRIBE_URL%%";
// Only Federalise Europe keeps anything after someone unsubscribes (their star).
const unsubLabel = (campaign: string) => campaign === "federalise-europe" ? "Unsubscribe from emails (your star stays on the map)" : "Unsubscribe and delete my details";
const NAME_RE = /\{\{\s*first_name\s*(?:\|([^}]*))?\}\}/g;

// personal: a one-to-one message (replies and outreach). Same header, colours and writing syntax, but no tagline,
// no unsubscribe link, and the original message quoted underneath instead of a newsletter footer.
type Personal = { quote?: { who: string; when: string; text: string } };

function renderEmail(campaign: string, subject: string, preheader: string, body: string, reason = "", personal?: Personal) {
  const b = BRANDS[campaign];
  if (!b) throw new HttpError(400, "Unknown campaign");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${b.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preheader || "")}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${b.bg}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="background:${b.headBg};padding:18px 28px;border-radius:6px 6px 0 0">
  <a href="https://${b.site}" style="text-decoration:none;color:${b.headInk}">
  <img src="${b.icon}" width="32" height="32" alt="" style="vertical-align:middle;border-radius:6px;border:0">
  <span style="vertical-align:middle;margin-left:10px;font-family:${b.headFont};font-size:17px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:${b.headInk}">${esc(b.name)}</span></a>
</td></tr>
<tr><td style="height:5px;background:${b.accent};font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="background:${b.card};padding:34px 28px 18px;border-radius:0 0 6px 6px">
${renderBody(body, b)}
${personal
  ? (personal.quote && personal.quote.text.trim()
    ? `<div style="margin:26px 0 12px;padding:2px 0 2px 14px;border-left:3px solid ${b.rule};font-family:Arial,sans-serif;font-size:13px;line-height:1.55;color:${b.muted}">On ${esc(personal.quote.when)}, ${esc(personal.quote.who)} wrote:<br><br>${esc(personal.quote.text.trim().slice(0, 6000)).replace(/\n/g, "<br>")}</div>`
    : "")
  : `<p style="margin:26px 0 6px;font-family:${b.headFont};font-size:14px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${b.muted}">${esc(b.signoff)}</p>`}
</td></tr>
<tr><td style="padding:22px 28px;font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:${campaign === "federalise-europe" ? "#aab6d6" : b.muted};text-align:center">
${personal
  ? `${esc(b.name)} · <a href="https://${b.site}" style="color:inherit">${b.site}</a><br>You're getting this because you're in touch with us by email. It's a personal message, not a newsletter: just reply to it.`
  : reason
  ? `${esc(reason)}<br><a href="https://${b.site}/privacy.html" style="color:inherit">Privacy policy</a> · <a href="mailto:${b.privacy}" style="color:inherit">${b.privacy}</a>`
  : `You're getting this because you joined ${esc(b.name)} at <a href="https://${b.site}" style="color:inherit">${b.site}</a>.<br>
<a href="${UNSUB}" style="color:inherit;text-decoration:underline">${unsubLabel(campaign)}</a> · <a href="https://${b.site}/privacy.html" style="color:inherit">Privacy policy</a> · <a href="mailto:${b.privacy}" style="color:inherit">${b.privacy}</a>`}
</td></tr></table></td></tr></table></body></html>`;
  const text = personal
    ? `${renderText(body)}${personal.quote && personal.quote.text.trim()
      ? `\n\nOn ${personal.quote.when}, ${personal.quote.who} wrote:\n${personal.quote.text.trim().slice(0, 6000).split("\n").map((l) => "> " + l).join("\n")}` : ""}\n\n—\n${b.name} · ${b.site}`
    : `${renderText(body)}\n\n${b.signoff}\n\n—\n${reason
    ? `${reason}\nPrivacy: https://${b.site}/privacy.html · ${b.privacy}`
    : `You're getting this because you joined ${b.name} at ${b.site}.\n${unsubLabel(campaign)}: ${UNSUB}\nPrivacy: https://${b.site}/privacy.html`}`;
  return { html, text, brand: b };
}

// inviteCode: undefined = previews and tests (shows an example link), null = member has none (the link goes to the plain site).
// Names typed into the sign-up forms go in emails only if they look like a name (letters, spaces, . ' -).
// Anything else, such as a web address or a number, gets the fallback word instead.
function typedName(s: string | null) {
  const n = (s || "").trim();
  return /^[\p{L}\p{M} .'’-]{1,40}$/u.test(n) && !/\.\p{L}{2}/u.test(n) ? n : null;
}

function personalise(s: string, firstName: string | null, unsubUrl: string, isHtml: boolean, inviteCode?: string | null) {
  let out = s;
  if (inviteCode === null) out = out.replace(/[?&](?:r|mine)=\{\{\s*invite_code\s*\}\}/g, "");
  out = out.replace(/\{\{\s*invite_code\s*\}\}/g, inviteCode || "example1");
  return out.replace(NAME_RE, (_m, fallback) => {
    const v = (firstName && firstName.trim()) || (fallback ?? "friend").trim();
    return isHtml ? esc(v) : v;
  }).split(UNSUB).join(isHtml ? esc(unsubUrl) : unsubUrl);
}

function unsubLinks(campaign: string, token: string) {
  const b = BRANDS[campaign];
  const page = `https://${b.site}/unsubscribe.html?t=${token}`;
  const oneClick = `${SUPABASE_URL}/functions/v1/unsubscribe?t=${token}&c=${campaign}`;
  return {
    page,
    headers: {
      "List-Unsubscribe": `<${oneClick}>, <mailto:${b.privacy}?subject=unsubscribe>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

// ── Resend ─────────────────────────────────────────────────────────────────────────
async function resend(path: string, payload: unknown, idempotencyKey?: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw new HttpError(500, "RESEND_API_KEY secret is not set");
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch(`https://api.resend.com${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      body: JSON.stringify(payload),
    });
    const t = await r.text();
    if (r.ok) return t ? JSON.parse(t) : null;
    if ((r.status === 429 || r.status >= 500) && attempt < 3) { await sleep(1500 * (attempt + 1)); continue; }
    throw new Error(`Resend ${r.status}: ${t.slice(0, 300)}`);
  }
}

// ── Brevo (newsletters for Federalise Europe) ─────────────────────────────────────
const BREVO_SENDER = { name: "Federalise Europe", email: "news@news.federalise.eu" };
const BREVO_CAMPAIGNS = ["federalise-europe"];
const brevoKey = () => Deno.env.get("BREVO_API_KEY") || "";
const brevoCap = () => Math.max(1, Number(Deno.env.get("BREVO_DAILY_CAP")) || 300);
// Newsletters from news@ for these campaigns use Brevo, if its key is set.
const viaBrevo = (campaign: string, sender: unknown) =>
  !!brevoKey() && BREVO_CAMPAIGNS.includes(campaign) && String(sender || "news") === "news";

async function brevo(payload: Record<string, unknown>) {
  const key = brevoKey();
  if (!key) throw new HttpError(500, "BREVO_API_KEY secret is not set");
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": key, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const t = await r.text();
    if (r.ok) return t ? JSON.parse(t) : null;
    if ((r.status === 429 || r.status >= 500) && attempt < 3) { await sleep(1500 * (attempt + 1)); continue; }
    throw new Error(`Brevo ${r.status}: ${t.slice(0, 300)}`);
  }
}

// How many Brevo emails this site has sent in the last 24 hours (tests and newsletters), to respect the free daily cap.
async function brevoUsed(): Promise<number> {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const rows = await db(`email_sends?select=recipients,sent,status&campaign=in.(${BREVO_CAMPAIGNS.join(",")})&created_at=gte.${since}&limit=1000`);
  const news = rows.reduce((n: number, r: { recipients: number; sent: number; status: string }) => n + (r.status === "sending" ? r.recipients : r.sent), 0);
  return news + await seriesUsed("brevo");
}
// Follow-up emails sent (or being sent) through one provider in the last 24 hours.
async function seriesUsed(via: "brevo" | "resend"): Promise<number> {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const rows = await db(`series_sends?select=member_id&via=eq.${via}&status=in.(sending,sent)&created_at=gte.${since}&limit=1000`).catch(() => []);
  return rows.length;
}

// ── Broadcast (runs in the background after the request returns) ───────────────────
async function runBroadcast(sendId: string, campaign: string, subject: string, html: string, text: string, brand: Brand, from: string, useBrevo = false) {
  let sent = 0, failed = 0, lastError: string | null = null;
  try {
    const members: { email: string; first_name: string | null; unsubscribe_token: string }[] = [];
    for (let from = 0; ; from += 1000) {
      const page = await db(`members?select=email,first_name,unsubscribe_token&campaign=eq.${campaign}${MEMBERS_ONLY}&order=created_at.asc&offset=${from}&limit=1000`);
      members.push(...page);
      if (page.length < 1000) break;
    }
    if (useBrevo) {
      // One request per person (so each gets their own unsubscribe link), a few at a time.
      for (let i = 0; i < members.length; i += 5) {
        const chunk = members.slice(i, i + 5);
        await Promise.all(chunk.map(async (m) => {
          const u = unsubLinks(campaign, m.unsubscribe_token);
          try {
            await brevo({
              sender: BREVO_SENDER, replyTo: { email: brand.replyTo }, to: [{ email: m.email }], subject,
              htmlContent: personalise(html, typedName(m.first_name), u.page, true),
              textContent: personalise(text, typedName(m.first_name), u.page, false),
              headers: u.headers,
            });
            sent++;
          } catch (e) { failed++; lastError = String(e); }
        }));
        if (i % 50 === 0) await db(`email_sends?id=eq.${sendId}`, { method: "PATCH", body: JSON.stringify({ sent, failed, error: lastError }) });
      }
    } else {
      for (let i = 0; i < members.length; i += 100) {
        const chunk = members.slice(i, i + 100);
        const batch = chunk.map((m) => {
          const u = unsubLinks(campaign, m.unsubscribe_token);
          return {
            from, reply_to: brand.replyTo, to: [m.email], subject,
            html: personalise(html, typedName(m.first_name), u.page, true),
            text: personalise(text, typedName(m.first_name), u.page, false),
            headers: u.headers,
          };
        });
        try { await resend("/emails/batch", batch, `${sendId}-${i}`); sent += chunk.length; }
        catch (e) { failed += chunk.length; lastError = String(e); }
        await db(`email_sends?id=eq.${sendId}`, { method: "PATCH", body: JSON.stringify({ sent, failed, error: lastError }) });
        await sleep(600); // stay under Resend's request rate limit
      }
    }
    await db(`email_sends?id=eq.${sendId}`, { method: "PATCH", body: JSON.stringify({
      status: failed && !sent ? "failed" : "done", sent, failed, error: lastError, finished_at: new Date().toISOString(),
    }) });
  } catch (e) {
    await db(`email_sends?id=eq.${sendId}`, { method: "PATCH", body: JSON.stringify({
      status: "failed", sent, failed, error: String(e), finished_at: new Date().toISOString(),
    }) }).catch(() => {});
  }
}

// ── Handler ────────────────────────────────────────────────────────────────────────
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const p = await req.json();
    const action = String(p.action || "");
    if (action === "welcome") return await welcomeFromDatabase(req, p);
    if (action === "series_run") return await seriesRun(req);
    if (action === "confirm_email" || action === "star_removal_email") return await starMail(req, action, p);
    if (action === "signature_removal_email") return await signatureRemovalMail(req, p);

    const admin = await requireAdmin(req);
    if (action === "reply") return await reply(p, admin);
    if (action === "reply_preview") return await replyPreview(p);
    if (action === "outreach_preview") return await outreachPreview(p);
    if (action === "outreach_send") return await outreachSend(p, admin);
    if (action === "welcome_retry") return await welcomeRetry(p);
    if (action === "approval_preview") return await approvalPreview(p);
    if (action === "approve_email") return await approveAndEmail(p, admin);
    if (action === "contribution_notify") return await contributionNotify(p);

    const campaign = String(p.campaign || "");
    const subject = String(p.subject || "").trim();
    const preheader = String(p.preheader || "").trim();
    const body = String(p.body || "");
    const { html, text, brand } = renderEmail(campaign, subject || "(no subject)", preheader, body);
    // Welcome-email tests (sent from the Welcome page) use welcome@; campaign sends use the chosen, validated sender.
    const from = action === "test" && p.sender === "welcome" ? brand.welcomeFrom : campaignFrom(brand, p.sender);

    if (action === "preview") {
      return json({ html: personalise(html, "Alex", `https://${brand.site}/unsubscribe.html?t=preview`, true) });
    }
    if (!subject || !body.trim()) throw new HttpError(400, "Add a subject and a message first.");

    if (action === "test") {
      const fake = `https://${brand.site}/unsubscribe.html?t=00000000-0000-0000-0000-000000000000`;
      const testSubject = `[TEST] ${personalise(subject, null, fake, false)}`;
      if (viaBrevo(campaign, p.sender)) {
        if (await brevoUsed() >= brevoCap()) throw new HttpError(429, `Brevo's daily limit of ${brevoCap()} emails has been reached. Try again tomorrow.`);
        await brevo({
          sender: BREVO_SENDER, replyTo: { email: brand.replyTo }, to: [{ email: admin.email }], subject: testSubject,
          htmlContent: personalise(html, null, fake, true), textContent: personalise(text, null, fake, false),
        });
      } else {
        await resend("/emails", {
          from, reply_to: brand.replyTo, to: [admin.email], subject: testSubject,
          html: personalise(html, null, fake, true), text: personalise(text, null, fake, false),
        });
      }
      await db("email_sends", { method: "POST", body: JSON.stringify({
        campaign, kind: "test", subject, preheader, body, recipients: 1, sent: 1, status: "done",
        created_by: admin.id, finished_at: new Date().toISOString(),
      }) });
      return json({ ok: true, to: admin.email });
    }

    if (action === "broadcast") {
      const clientKey = String(p.client_key || "");
      if (!/^[0-9a-f-]{36}$/i.test(clientKey)) throw new HttpError(400, "Missing client_key");
      const running = await db(`email_sends?select=id&campaign=eq.${campaign}&kind=eq.broadcast&status=eq.sending`);
      if (running.length) throw new HttpError(409, "A send to this list is still in progress.");
      const countRes = await fetch(`${SUPABASE_URL}/rest/v1/members?select=id&campaign=eq.${campaign}${MEMBERS_ONLY}`, {
        method: "HEAD", headers: dbHeaders({ Prefer: "count=exact" }),
      });
      const total = Number((countRes.headers.get("content-range") || "*/0").split("/")[1]);
      if (Number(p.confirm_count) !== total) throw new HttpError(409, `The list now has ${total} members. Check and confirm again.`);
      if (!total) throw new HttpError(400, "This list has no members yet.");
      const useBrevo = viaBrevo(campaign, p.sender);
      if (useBrevo) {
        const left = brevoCap() - await brevoUsed();
        if (total > left) throw new HttpError(409, `This list has ${total} members but only ${Math.max(0, left)} emails are left today on Brevo's free plan (limit ${brevoCap()} a day). Nothing was sent. Try again tomorrow, or upgrade Brevo.`);
      }
      let row;
      try {
        [row] = await db("email_sends", { method: "POST", prefer: "return=representation", body: JSON.stringify({
          client_key: clientKey, campaign, kind: "broadcast", subject, preheader, body, recipients: total, created_by: admin.id,
        }) });
      } catch (e) {
        if (String(e).includes("23505")) throw new HttpError(409, "This email was already sent.");
        throw e;
      }
      const job = runBroadcast(row.id, campaign, subject, html, text, brand, from, useBrevo);
      if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(job); else await job;
      return json({ send_id: row.id, recipients: total });
    }
    throw new HttpError(400, "Unknown action");
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, status);
  }
});

// ── One-to-one emails: replies in the Inbox and new outreach emails ────────────────────
// Branded like the newsletters (header, colours, [button: …], # headings, **bold**, {{first_name|friend}}), but written to
// look like a personal message: light signature, no unsubscribe footer, the original quoted underneath. Always Resend.
const ONE_TO_ONE_FROM = ["outreach", "hello", "privacy"];

function signedBody(body: string, b: Brand) {
  const t = body.trim();
  const last = t.split("\n").filter((l) => l.trim()).pop() || "";
  // Already signed (the last line mentions the campaign name)? Leave it alone.
  return last.toLowerCase().includes(b.name.toLowerCase()) ? t : `${t}\n\nDylan, ${b.name}`;
}
const firstNameOf = (header: string) => {
  const n = (header.match(/^"?([^"<]+?)"?\s*</)?.[1] || "").trim().split(/\s+/)[0];
  return /^[\p{L}'’-]{2,30}$/u.test(n) ? n : null;
};
const personalText = (s: string, first: string | null, html: boolean) => personalise(s, first, "", html);

async function oneToOneCapLeft() {
  const cap = Math.max(1, Number(Deno.env.get("ONE_TO_ONE_CAP")) || 40);
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const [a, b] = await Promise.all([
    db(`inbound_replies?sent_at=gte.${since}&select=id&limit=1000`),
    db(`outreach_emails?status=in.(sending,sent)&created_at=gte.${since}&select=id&limit=1000`),
  ]);
  return { cap, used: a.length + b.length };
}

async function loadInbound(p: Record<string, unknown>) {
  const id = String(p.inbound_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "Bad message id");
  const [m] = await db(`inbound_emails?id=eq.${id}&select=*`);
  if (!m) throw new HttpError(404, "Message not found");
  return m;
}

function buildReply(m: Record<string, any>, rawBody: string) {
  const b = BRANDS[m.campaign] || BRANDS["end-marginal-pricing"];
  const subject = /^re:/i.test(m.subject || "") ? m.subject : `Re: ${m.subject || ""}`.trim();
  const first = firstNameOf(m.from_header || "");
  const body = personalText(signedBody(rawBody, b), first, false);
  const sentAt = new Date(m.received_at).toUTCString();
  const quote = { who: m.from_header || m.from_address, when: sentAt, text: m.text_body || "" };
  const { html, text } = renderEmail(m.campaign in BRANDS ? m.campaign : "end-marginal-pricing", subject, "", body, "", { quote });
  const label = String(m.to_address).startsWith("privacy@") ? `${b.name} Privacy` : b.name;
  return { html, text, subject, from: `${label} <${m.to_address}>` };
}

async function replyPreview(p: Record<string, unknown>) {
  const m = await loadInbound(p);
  const body = String(p.body || "").trim() || "Hello,\n\n(Your reply appears here.)";
  return json({ html: buildReply(m, body).html });
}

// Reply to an inbound email from the address it was sent to (e.g. outreach@federalise.eu or privacy@federalise.eu).
async function reply(p: Record<string, unknown>, admin: { id: string }) {
  const body = String(p.body || "").trim();
  if (!body) throw new HttpError(400, "Write a reply first.");
  const m = await loadInbound(p);
  const { cap, used } = await oneToOneCapLeft();
  if (used >= cap) throw new HttpError(429, `You've reached today's limit of ${cap} one-to-one emails (this keeps Resend's free 100 a day safe for welcome emails). Try again later.`);
  const r = buildReply(m, body);
  await resend("/emails", {
    from: r.from, to: [m.reply_to || m.from_address], subject: r.subject, text: r.text, html: r.html,
    headers: m.message_id ? { "In-Reply-To": m.message_id, References: m.message_id } : undefined,
  });
  await db("inbound_replies", { method: "POST", body: JSON.stringify({ inbound_id: m.id, body, sent_by: admin.id }) });
  if (m.status === "new") await db(`inbound_emails?id=eq.${m.id}`, { method: "PATCH", body: JSON.stringify({ status: "in_progress" }) });
  return json({ ok: true });
}

function buildOutreach(p: Record<string, unknown>) {
  const campaign = String(p.campaign || "");
  const b = BRANDS[campaign];
  if (!b) throw new HttpError(400, "Unknown campaign");
  const fromKey = String(p.from || "outreach");
  if (!ONE_TO_ONE_FROM.includes(fromKey)) throw new HttpError(400, "Unknown sender address.");
  const fromAddr = `${fromKey}@${b.site}`;
  const to = String(p.to || "").trim().toLowerCase();
  const subject = String(p.subject || "").trim();
  const rawBody = String(p.body || "").trim();
  const toName = String(p.to_name || "").trim().split(/\s+/)[0] || null;
  const body = personalText(signedBody(rawBody || "Hello,\n\n(Your message appears here.)", b), toName, false);
  const { html, text } = renderEmail(campaign, subject || "(no subject)", "", body, "", {});
  return { b, campaign, fromKey, fromAddr, to, subject, rawBody, html, text,
    from: `${fromKey === "privacy" ? b.name + " Privacy" : "Dylan at " + b.name} <${fromAddr}>` };
}

async function outreachPreview(p: Record<string, unknown>) {
  return json({ html: buildOutreach(p).html });
}

async function outreachSend(p: Record<string, unknown>, admin: { id: string }) {
  const o = buildOutreach(p);
  const clientKey = String(p.client_key || "");
  if (!/^[0-9a-f-]{36}$/i.test(clientKey)) throw new HttpError(400, "Missing client_key");
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(o.to)) throw new HttpError(400, "That doesn't look like an email address.");
  if (!o.subject || !o.rawBody) throw new HttpError(400, "Add a subject and a message first.");
  const { cap, used } = await oneToOneCapLeft();
  if (used >= cap) throw new HttpError(429, `You've reached today's limit of ${cap} one-to-one emails (this keeps Resend's free 100 a day safe for welcome emails). Try again later.`);
  // Claim first: the unique client_key means a double click or retry can't send twice.
  let row;
  try {
    [row] = await db("outreach_emails", { method: "POST", prefer: "return=representation", body: JSON.stringify({
      client_key: clientKey, campaign: o.campaign, from_address: o.fromAddr, to_address: o.to, subject: o.subject, body: o.rawBody, sent_by: admin.id,
    }) });
  } catch (e) {
    if (String(e).includes("23505")) throw new HttpError(409, "This email was already sent.");
    throw e;
  }
  try {
    await resend("/emails", { from: o.from, reply_to: o.fromAddr, to: [o.to], subject: o.subject, html: o.html, text: o.text }, `outreach-${row.id}`);
    await db(`outreach_emails?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
    return json({ ok: true, to: o.to });
  } catch (e) {
    console.error(e);
    await db(`outreach_emails?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed", error: String(e).slice(0, 300) }) }).catch(() => {});
    throw new HttpError(502, "The email couldn't be sent: " + String(e).slice(0, 160));
  }
}

// Newsletters go only to members who still want email: stars (map only, or unsubscribed) and
// people who have not confirmed their email yet are left out (supabase/star-signup.sql).
const MEMBERS_ONLY = "&membership=eq.member&confirmed_at=not.is.null";

// ── Confirmation and star-removal emails (called by the database, supabase/star-signup.sql) ──
async function starMail(req: Request, action: string, p: Record<string, unknown>) {
  await requireDatabaseKey(req);
  const id = String(p.member_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "Bad member id");
  const [m]: (WelcomeMember & { membership: string; confirmed_at: string | null; pending_since?: string | null })[] =
    await db(`members?id=eq.${id}&select=${MEMBER_COLS},membership,confirmed_at${action === "confirm_email" ? ",pending_since" : ""}`);
  if (!m || !BRANDS[m.campaign]) return json({ ok: true, skipped: "gone" });
  const b = BRANDS[m.campaign];
  let subject: string, preheader: string, body: string, reason: string;
  if (action === "confirm_email" && m.membership === "star") {
    // Already on the map without emails: check with the owner of the address before adding any.
    if (!m.pending_since) return json({ ok: true, skipped: "nothing to confirm" });
    subject = "Do you want campaign emails from us?";
    preheader = "One click to start getting them. If you don't click, nothing changes.";
    body = `# One click to get campaign emails, {{first_name|friend}}.

Someone, hopefully you, entered this email address on ${b.site} and asked for campaign updates. You're already on our map without emails, so we're checking with you first. Members who choose emails hear from us about every two weeks.

[button: Yes, send me emails](https://${b.site}/confirm.html?t=${m.unsubscribe_token})

If this wasn't you, or you've changed your mind, ignore this email. Your star stays on the map and we won't send you campaign emails.`;
    reason = "You're getting this once because this email address was entered on our sign-up form.";
  } else if (action === "confirm_email") {
    if (m.confirmed_at) return json({ ok: true, skipped: "nothing to confirm" });
    subject = "Please confirm your email to become a member";
    preheader = "One click, and your star joins the map and the list.";
    body = `# Confirm your email, {{first_name|friend}}.

Someone, hopefully you, asked to add a star and become a member of ${b.name} with this email address. Members get campaign updates by email about every two weeks.

[button: Yes, confirm](https://${b.site}/confirm.html?t=${m.unsubscribe_token})

Your star only goes on the map after you confirm. If this wasn't you, ignore this email: nothing happens and we delete the sign-up after 30 days.`;
    reason = "You're getting this once because this email address was used to sign up. Joining records your support for a political cause; we never share or sell it.";
  } else {
    subject = "Remove your star";
    preheader = "Use this link to remove your star and delete your details.";
    body = `# Remove your star?

Someone, hopefully you, asked to remove the star linked to this email address from the ${b.name} map.

[button: Remove my star and delete my details](https://${b.site}/remove-star.html?t=${m.unsubscribe_token})

If this wasn't you, ignore this email and nothing changes.`;
    reason = "You're getting this once because someone asked to remove a star for this email address.";
  }
  const { html, text } = renderEmail(m.campaign, subject, preheader, body, reason);
  await resend("/emails", {
    from: b.welcomeFrom, reply_to: b.replyTo, to: [m.email], subject,
    html: personalise(html, typedName(m.first_name), "", true), text: personalise(text, typedName(m.first_name), "", false),
  }, `${action}-${id}-${Math.floor(Date.now() / 600000)}`);
  return json({ ok: true });
}

// ── Petition signature removal email (called by the database, supabase/petition-removal.sql) ──
// The address sits in petition_removals.email only until this has run; it is wiped whether the send works or not.
async function signatureRemovalMail(req: Request, p: Record<string, unknown>) {
  await requireDatabaseKey(req);
  const id = String(p.member_id || "");   // the database sends the removal token under this key
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "Bad id");
  const [r]: { token: string; campaign: string; email: string | null; emailed_at: string | null }[] =
    await db(`petition_removals?token=eq.${id}&select=token,campaign,email,emailed_at`);
  if (!r || !r.email || r.emailed_at || !BRANDS[r.campaign]) return json({ ok: true, skipped: "nothing to send" });
  const b = BRANDS[r.campaign];
  const subject = "Remove your name from the open letter";
  const preheader = "Use this link to remove your signature. It works once, for 24 hours.";
  const body = `# Remove your name from the open letter?

Someone, hopefully you, asked to remove the signature linked to this email address from the ${b.name} open letter.

[button: Remove my signature](https://${b.site}/remove-signature.html?t=${r.token})

The link works once and expires after 24 hours. Removing your signature doesn't change any emails you get from us: if you also asked for campaign emails, each one has an unsubscribe link.

If this wasn't you, ignore this email and nothing changes.`;
  const reason = "You're getting this once because someone asked to remove a signature for this email address.";
  const { html, text } = renderEmail(r.campaign, subject, preheader, body, reason);
  try {
    await resend("/emails", {
      from: b.welcomeFrom, reply_to: b.replyTo, to: [r.email], subject,
      html: personalise(html, null, "", true), text: personalise(text, null, "", false),
    }, `signature-removal-${id}`);
  } finally {
    await db(`petition_removals?token=eq.${id}`, {
      method: "PATCH", body: JSON.stringify({ email: null, emailed_at: new Date().toISOString() }),
    }).catch((e) => console.error(e));
  }
  return json({ ok: true });
}

// ── Welcome email (one per new member) ─────────────────────────────────────────────
type WelcomeMember = { id: string; campaign: string; email: string; first_name: string | null; unsubscribe_token: string };
const MEMBER_COLS = "id,campaign,email,first_name,unsubscribe_token";

function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// Called by the members trigger. Claims the member (pending → sending) so it can only send once.
async function requireDatabaseKey(req: Request) {
  const given = req.headers.get("x-welcome-key") || "";
  const [s] = await db("internal_settings?key=eq.welcome_secret&select=value");
  if (!s || !given || !sameString(given, s.value)) throw new HttpError(401, "Not allowed");
}
async function welcomeFromDatabase(req: Request, p: Record<string, unknown>) {
  await requireDatabaseKey(req);
  const id = String(p.member_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "Bad member id");
  const claimed: WelcomeMember[] = await db(`members?id=eq.${id}&welcome_status=eq.pending&select=${MEMBER_COLS}`, {
    method: "PATCH", prefer: "return=representation", body: JSON.stringify({ welcome_status: "sending" }),
  });
  if (!claimed.length) return json({ ok: true, skipped: "already handled" });
  const status = await sendWelcome(claimed[0], `welcome-${id}`);
  return json({ ok: status !== "failed", status });
}

// From the dashboard: try again for members whose welcome failed, or got stuck (still
// queued 15 minutes after joining, e.g. if the database couldn't reach this function).
// Up to 100 at a time.
async function welcomeRetry(p: Record<string, unknown>) {
  const campaign = String(p.campaign || "");
  if (!BRANDS[campaign]) throw new HttpError(400, "Unknown campaign");
  const stuckBefore = new Date(Date.now() - 15 * 60e3).toISOString();
  const failed: (WelcomeMember & { welcome_status: string })[] = await db(`members?campaign=eq.${campaign}` +
    `&or=(welcome_status.eq.failed,and(welcome_status.in.(pending,sending),created_at.lt.${stuckBefore}))` +
    `&select=${MEMBER_COLS},welcome_status&order=created_at.asc&limit=100`);
  let sent = 0, stillFailing = 0;
  for (const m of failed) {
    const claimed = await db(`members?id=eq.${m.id}&welcome_status=eq.${m.welcome_status}&select=id`, {
      method: "PATCH", prefer: "return=representation", body: JSON.stringify({ welcome_status: "sending" }),
    });
    if (!claimed.length) continue;
    const status = await sendWelcome(m, `welcome-${m.id}-retry-${Date.now()}`);
    if (status === "sent") sent++; else if (status === "failed") stillFailing++;
    await sleep(300);
  }
  return json({ ok: true, sent, failed: stillFailing });
}

async function sendWelcome(m: WelcomeMember, idempotencyKey: string): Promise<"sent" | "failed" | "off"> {
  const mark = (fields: Record<string, unknown>) =>
    db(`members?id=eq.${m.id}`, { method: "PATCH", body: JSON.stringify(fields) }).catch((e) => console.error(e));
  try {
    const [w] = await db(`welcome_emails?campaign=eq.${m.campaign}&select=enabled,subject,preheader,body`);
    if (!w || !w.enabled || !BRANDS[m.campaign]) { await mark({ welcome_status: "off" }); return "off"; }
    const { html, text, brand } = renderEmail(m.campaign, w.subject, w.preheader || "", w.body);
    const u = unsubLinks(m.campaign, m.unsubscribe_token);
    const subject = personalise(w.subject, typedName(m.first_name), u.page, false);
    await resend("/emails", {
      from: brand.welcomeFrom, reply_to: brand.replyTo, to: [m.email], subject,
      html: personalise(html, typedName(m.first_name), u.page, true),
      text: personalise(text, typedName(m.first_name), u.page, false),
      headers: u.headers,
    }, idempotencyKey);
    await mark({ welcome_status: "sent", welcomed_at: new Date().toISOString(), welcome_error: null });
    return "sent";
  } catch (e) {
    console.error(e);
    await mark({ welcome_status: "failed", welcome_error: String(e).slice(0, 500) });
    return "failed";
  }
}

// ── Follow-up emails (the welcome series) ──────────────────────────────────────────
// Called every 15 minutes by the database. Sends at most SERIES_PER_RUN, within the daily limits.
const SERIES_PER_RUN = 20;
async function seriesRun(req: Request) {
  await requireDatabaseKey(req);
  const due: { member_id: string; step: number; attempts: number }[] = await db("rpc/series_due", {
    method: "POST", body: JSON.stringify({ p_limit: SERIES_PER_RUN }),
  });
  if (!due.length) return json({ ok: true, sent: 0, due: 0 });

  const brevoRoom = Math.max(0, Math.min(
    (Number(Deno.env.get("SERIES_BREVO_CAP")) || 100) - await seriesUsed("brevo"),
    brevoCap() - await brevoUsed()));
  const resendRoom = Math.max(0, (Number(Deno.env.get("SERIES_RESEND_CAP")) || 40) - await seriesUsed("resend"));
  let roomB = brevoRoom, roomR = resendRoom, sent = 0, failed = 0, heldBack = 0;

  const ids = [...new Set(due.map((d) => d.member_id))];
  const members: (WelcomeMember & { invite_code: string | null })[] = await db(`members?id=in.(${ids.join(",")})&select=${MEMBER_COLS},invite_code`);
  const mById = new Map(members.map((m) => [m.id, m]));
  const texts: Record<string, { subject: string; preheader: string; body: string }> = {};
  for (const t of await db("series_emails?enabled=eq.true&select=campaign,step,subject,preheader,body")) texts[`${t.campaign}:${t.step}`] = t;

  for (const d of due) {
    const m = mById.get(d.member_id), t = m && texts[`${m.campaign}:${d.step}`];
    if (!m || !t || !BRANDS[m.campaign]) continue;
    const useBrevo = viaBrevo(m.campaign, "news");
    if (useBrevo ? roomB <= 0 : roomR <= 0) { heldBack++; continue; }   // over today's limit: try again in 15 minutes
    // Claim first (first try: insert; retry: flip failed → sending), so nobody gets the same step twice.
    const via = useBrevo ? "brevo" : "resend";
    const claimed = d.attempts === 0
      ? await db("series_sends?on_conflict=member_id,step", { method: "POST", prefer: "resolution=ignore-duplicates,return=representation",
          body: JSON.stringify({ member_id: m.id, step: d.step, via, status: "sending" }) })
      : await db(`series_sends?member_id=eq.${m.id}&step=eq.${d.step}&status=eq.failed&attempts=eq.${d.attempts}&select=member_id`, {
          method: "PATCH", prefer: "return=representation",
          body: JSON.stringify({ status: "sending", via, attempts: d.attempts + 1, updated_at: new Date().toISOString() }) });
    if (!claimed.length) continue;
    if (useBrevo) roomB--; else roomR--;
    const mark = (f: Record<string, unknown>) =>
      db(`series_sends?member_id=eq.${m.id}&step=eq.${d.step}`, { method: "PATCH", body: JSON.stringify({ ...f, updated_at: new Date().toISOString() }) }).catch((e) => console.error(e));
    try {
      const { html, text, brand } = renderEmail(m.campaign, t.subject, t.preheader || "", t.body);
      const u = unsubLinks(m.campaign, m.unsubscribe_token);
      const subject = personalise(t.subject, typedName(m.first_name), u.page, false, m.invite_code);
      const h = personalise(html, typedName(m.first_name), u.page, true, m.invite_code), x = personalise(text, typedName(m.first_name), u.page, false, m.invite_code);
      if (useBrevo) {
        await brevo({ sender: BREVO_SENDER, replyTo: { email: brand.replyTo }, to: [{ email: m.email }], subject, htmlContent: h, textContent: x, headers: u.headers });
      } else {
        await resend("/emails", { from: brand.newsFrom, reply_to: brand.replyTo, to: [m.email], subject, html: h, text: x, headers: u.headers },
          `series-${m.id}-${d.step}-${d.attempts}`);
      }
      await mark({ status: "sent", sent_at: new Date().toISOString(), error: null });
      sent++;
    } catch (e) {
      console.error(e);
      await mark({ status: "failed", error: String(e).slice(0, 500) });
      failed++;
    }
    await sleep(400);
  }
  return json({ ok: true, due: due.length, sent, failed, held_back: heldBack });
}

// ── Contributor approval email (one per helper, sent by hand from the Helpers view) ─────
// Only Federalise Europe has a contributor page. Other campaigns can't use this.
const APPROVAL: Record<string, { url: string; subject: string; preheader: string; reason: string }> = {
  "federalise-europe": {
    url: "https://federalise.eu/contributor/?utm_source=email&utm_medium=approval&utm_campaign=contributor-approved",
    subject: "Welcome to the team, {name}!",
    preheader: "We're so happy to have you. You're one of us now. Here's how to send your first draft.",
    reason: "You're getting this one-off email because you offered to help Federalise Europe and we've approved you as a contributor. It isn't a newsletter and doesn't put you on the email list. To be removed, reply to this email.",
  },
};
const HELPER_COLS = "id,campaign,name,email,approved_at,approval_email_status,approval_emailed_at";
type ApprovalHelper = { id: string; campaign: string; name: string; email: string; approved_at: string | null; approval_email_status: string | null; approval_emailed_at: string | null };

function approvalMessage(h: ApprovalHelper) {
  const cfg = APPROVAL[h.campaign];
  if (!cfg) throw new HttpError(400, "Approval emails are only set up for Federalise Europe.");
  const first = (h.name || "").trim().split(/\s+/)[0] || "";
  const subject = cfg.subject.replace("{name}", first || "friend");
  const body = [
    `# Welcome to the team!`,
    `Hi ${first || "there"},`,
    `We are **really happy to have you**. Your offer to help has been accepted, and you're one of us now.`,
    `From here on you're a voice for Federalise Europe: the words you write and translate help people across Europe understand why we need a Europe that works for its citizens. Thank you for giving your time to that.`,
    `[button: Open your contributor page](${cfg.url})`,
    `## How it works`,
    `- Sign in with this email address (${h.email}). There's no password: we email you a one-time link.\n- Pick a translation job or an article topic, or suggest your own, and write your draft. You can save it and come back to it later.\n- I read every draft and may come back to you with a few changes. You'll see my notes on your page and can reply to me there.\n- **Nothing goes live without my review.** Drafts only ever go to a review queue, and nothing is published automatically.`,
    `Glad you're with us. Welcome aboard!`,
    `Dylan\nFederalise Europe`,
  ].join("\n\n");
  const { html, text, brand } = renderEmail(h.campaign, subject, cfg.preheader, body, cfg.reason);
  return { html, text, brand, subject };
}

async function loadHelper(id: unknown): Promise<ApprovalHelper> {
  const hid = String(id || "");
  if (!/^[0-9a-f-]{36}$/i.test(hid)) throw new HttpError(400, "Bad helper id");
  const [h] = await db(`helpers?id=eq.${hid}&select=${HELPER_COLS}`);
  if (!h) throw new HttpError(404, "Helper not found. They may have been deleted.");
  return h;
}

async function approvalPreview(p: Record<string, unknown>) {
  const h = await loadHelper(p.helper_id);
  const m = approvalMessage(h);
  return json({ html: m.html, to: h.email, subject: m.subject, status: h.approval_email_status, emailed_at: h.approval_emailed_at });
}

// Approves the helper and sends the email. The row is claimed first (status → sending), so a double
// click, a second tab or a retry can't send twice. A failed send can be retried; a sent one needs resend:true.
async function approveAndEmail(p: Record<string, unknown>, admin: { id: string }) {
  const h = await loadHelper(p.helper_id);
  const m = approvalMessage(h);
  const st = h.approval_email_status;
  if (st === "sent" && !p.resend) throw new HttpError(409, "Already emailed on " + (h.approval_emailed_at || "").slice(0, 10) + ".");
  if (st === "sending" && !p.resend) throw new HttpError(409, "This email is already being sent.");
  // The claim only matches the status we just read, so of two simultaneous clicks only one wins.
  const claimed = await db(`helpers?id=eq.${h.id}&approval_email_status=${st ? "eq." + st : "is.null"}&select=id`, {
    method: "PATCH", prefer: "return=representation", body: JSON.stringify({
      approval_email_status: "sending", approved_at: h.approved_at || new Date().toISOString(), approved_by: admin.id,
    }),
  });
  if (!claimed.length) throw new HttpError(409, "This email is already being sent or was just sent.");
  try {
    await resend("/emails", {
      from: m.brand.newsFrom, reply_to: m.brand.replyTo, to: [h.email], subject: m.subject, html: m.html, text: m.text,
    }, p.resend ? `approval-${h.id}-${Date.now()}` : `approval-${h.id}`);
    const at = new Date().toISOString();
    await db(`helpers?id=eq.${h.id}`, { method: "PATCH", body: JSON.stringify({ approval_email_status: "sent", approval_emailed_at: at, approval_email_error: null }) });
    return json({ ok: true, emailed_at: at });
  } catch (e) {
    console.error(e);
    await db(`helpers?id=eq.${h.id}`, { method: "PATCH", body: JSON.stringify({ approval_email_status: "failed", approval_email_error: String(e).slice(0, 500) }) }).catch(() => {});
    throw new HttpError(502, "The email couldn't be sent. They're approved, and you can try again. " + String(e).slice(0, 160));
  }
}


// ── Contributor notifications (reply or status change on a contribution) ───────────────
// Resend's free plan allows 100 emails a day, so these have their own on/off switch and a daily cap
// (public.contribution_notice_settings, rolling 24 hours), plus at most one email per contribution
// every 15 minutes. The email never contains the reply itself: it links to the dashboard.
const NOTICE_URL = "https://federalise.eu/contributor/";
const STATUS_LINE: Record<string, string> = {
  changes_requested: "I've read it and left a few notes for you.",
  approved: "**It's approved.** Thank you!",
  published: "**It's live on the site.** Thank you!",
  rejected: "I've decided not to use this one, and I've left a note explaining why.",
};

async function contributionNotify(p: Record<string, unknown>) {
  const id = String(p.contribution_id || "");
  const kind = p.kind === "status" ? "status" : "reply";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "Bad contribution id");
  const skip = (reason: string, extra: Record<string, unknown> = {}) => json({ ok: true, sent: false, reason, ...extra });
  const [c] = await db(`contributions?id=eq.${id}&select=id,campaign,helper_id,author_name,author_email,title,status,published_url`);
  if (!c || c.status === "draft") return skip("not-found");
  const brand = BRANDS[c.campaign];
  if (!brand || c.campaign !== "federalise-europe") return skip("not-set-up");
  const [cfg] = await db(`contribution_notice_settings?campaign=eq.${c.campaign}&select=enabled,daily_cap`);
  if (!cfg || !cfg.enabled) return skip("off");
  if (kind === "status" && !STATUS_LINE[c.status]) return skip("no-news");
  const helpers = c.helper_id ? await db(`helpers?id=eq.${c.helper_id}&select=notify_replies`) : [];
  if (!helpers.length) return skip("no-helper");
  if (helpers[0].notify_replies === false) return skip("opted-out");

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const recent = await db(`contribution_emails?contribution_id=eq.${id}&status=in.(sending,sent)&created_at=gte.${new Date(Date.now() - 15 * 60 * 1000).toISOString()}&select=id&limit=1`);
  if (recent.length) return skip("recently-emailed");
  const used = async () => (await db(`contribution_emails?status=in.(sending,sent)&created_at=gte.${since}&select=id&limit=1000`)).length;
  if (await used() >= cfg.daily_cap) return skip("daily-cap", { used: cfg.daily_cap, cap: cfg.daily_cap });

  // Claim a slot first, then re-count so two clicks at once can't both squeeze under the cap.
  const [row] = await db("contribution_emails", { method: "POST", prefer: "return=representation", body: JSON.stringify({ contribution_id: id, kind }) });
  const n = await used();
  if (n > cfg.daily_cap) {
    await db(`contribution_emails?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed", error: "daily cap" }) });
    return skip("daily-cap", { used: cfg.daily_cap, cap: cfg.daily_cap });
  }
  try {
    const first = (c.author_name || "").trim().split(/\s+/)[0] || "there";
    const title = String(c.title).replace(/[*\[\]()<>_`]/g, "").slice(0, 80);
    const url = `${NOTICE_URL}?c=${c.id}&utm_source=email&utm_medium=notification&utm_campaign=contribution-${kind}`;
    const lines = kind === "status"
      ? [`Hi ${first},`, `There's news on **“${title}”**. ${STATUS_LINE[c.status]}`]
      : [`Hi ${first},`, `I've replied to you about **“${title}”**.`];
    if (kind === "status" && c.status === "published" && /^https:\/\//.test(c.published_url || "")) {
      lines.push(`[button: See it on the site](${String(c.published_url).replace(/[()\s]/g, "")})`);
    }
    lines.push(`[button: ${kind === "reply" ? "Read my reply" : "Open your dashboard"}](${url})`,
      `You can answer me from the same page. Dylan\nFederalise Europe`);
    const subject = kind === "reply" ? "A reply about your contribution" : "News about your contribution";
    const reason = "You're getting this because you sent a contribution to Federalise Europe. It isn't a newsletter and doesn't put you on the email list. To stop these emails, untick \"Email me when there's news\" at the bottom of your contributor dashboard, or reply to this email.";
    const { html, text } = renderEmail(c.campaign, subject, "Open your contributor dashboard to read it.", lines.join("\n\n"), reason);
    await resend("/emails", { from: brand.newsFrom, reply_to: brand.replyTo, to: [c.author_email], subject, html, text }, `contrib-notice-${row.id}`);
    await db(`contribution_emails?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
    return json({ ok: true, sent: true, used: n, cap: cfg.daily_cap });
  } catch (e) {
    console.error(e);
    await db(`contribution_emails?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed", error: String(e).slice(0, 300) }) }).catch(() => {});
    throw new HttpError(502, "The email couldn't be sent: " + String(e).slice(0, 160));
  }
}
