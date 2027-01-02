// donate-details: the public "email me the bank details" button on federalise.eu/donate/.
//
//   POST { email, fe_hp }  →  { ok: true } and one email with the bank details
//   Errors: { ok: false, code, error }  code = bad-email | email-limit | ip-limit | cap | closed | send-failed
//
// Nothing here is secret in the request, so JWT verification must be OFF for this function (see supabase/config.toml).
// The bank details are read from public.donate_settings (supabase/donate.sql) with the secret key; they are never in the website code.
// Protection against abuse: valid email, one hidden "honeypot" field, max 2 emails per address per day, max 5 per
// visitor address per hour, and a rolling 24-hour cap shared by everyone (donate_settings.daily_cap, default 30), so this can
// never use up Resend's 100-a-day free allowance. Only keyed SHA-256 fingerprints of the email and IP are stored, for 30 days.
//
// Secrets (already set for admin-email): RESEND_API_KEY. Single file on purpose, so it can be pasted into the Supabase editor.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, code: string, error: string) => json({ ok: false, code, error }, status);

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!.replace(/\/$/, "");
function secretKey(): string {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default; if (k) return k; } catch { /* fall through */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}
async function db(path: string, init: RequestInit & { prefer?: string } = {}) {
  const k = secretKey();
  const h: Record<string, string> = { apikey: k, "Content-Type": "application/json" };
  if (!k.startsWith("sb_")) h.Authorization = "Bearer " + k;
  if (init.prefer) h.Prefer = init.prefer;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: h });
  const t = await r.text();
  if (!r.ok) throw new Error(`db ${r.status}: ${t.slice(0, 300)}`);
  return t ? JSON.parse(t) : null;
}
async function sha256(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Mixed with this project's secret key, so an address can't be worked out from its fingerprint by trying likely ones.
const fingerprint = (s: string) => sha256(`${s}:${secretKey()}`);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const PER_EMAIL_PER_DAY = 2;
const PER_IP_PER_HOUR = 5;
const FROM = "Federalise Europe <hello@federalise.eu>";
const REPLY_TO = "hello@federalise.eu";

function buildEmail(s: Record<string, string>) {
  const rows: [string, string][] = [["Name", s.holder_name], ["IBAN", s.iban], ["BIC", s.bic], ["Bank", s.bank_name]];
  const shown = rows.filter(([, v]) => v);
  // Optional UK option (GBP, Faster Payments): only included once sort_code and account_number are saved.
  const uk = (s.sort_code && s.account_number
    ? [["Name", s.holder_name], ["Sort code", s.sort_code], ["Account", s.account_number], ["Bank", s.uk_bank_name || s.bank_name]]
    : []).filter(([, v]) => v) as [string, string][];
  const block = (r: [string, string][]) => r.map(([k, v]) => `${k}: ${v}`).join("\n");
  const htmlRows = (r: [string, string][]) => r.map(([k, v]) => `<tr><td style="padding:10px 14px;border-bottom:1px solid #eef1f8;width:70px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#3d4a6b;vertical-align:top">${k}</td><td style="padding:10px 14px;border-bottom:1px solid #eef1f8;font-size:16px;font-weight:600;color:#001A57;word-break:break-word">${esc(v)}</td></tr>`).join("");
  const tblOpen = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border:1px solid #d6dcea;border-radius:6px">`;
  const ukText = uk.length ? `\n\nPaying from the UK in pounds? Use these details instead (GBP, Faster Payments, usually instant and free):\n\n${block(uk)}` : "";
  const ukHtml = uk.length ? `<p style="margin:0 0 16px">Paying from the UK in pounds? Use these details instead (GBP, Faster Payments, usually instant and free):</p>${tblOpen}${htmlRows(uk)}</table>` : "";
  const text = `Thank you for thinking of chipping in towards the running costs of Federalise Europe.

Here are the bank details (EUR):

${block(shown)}${ukText}

${s.note ? s.note + "\n\n" : ""}A bank transfer shows your name and bank details to the account holder, ${s.holder_name || "who runs the campaign"}. If you'd rather not be seen, please don't use it. Gifts go towards the domain, email sending, hosting and software only. They're not tax-deductible, not a membership fee, and buy no influence.

You're getting this once because you asked for the details on federalise.eu/donate. This doesn't put you on any email list, and we haven't stored your address. Privacy: https://federalise.eu/privacy.html

One union. Finish it.`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>Bank details for Federalise Europe</title></head>
<body style="margin:0;padding:0;background:#00174D">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#00174D"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
<tr><td style="background:#003399;padding:18px 28px;border-radius:6px 6px 0 0"><a href="https://federalise.eu" style="text-decoration:none;color:#fff">
<img src="https://federalise.eu/assets/icons/apple-touch-icon.png" width="32" height="32" alt="" style="vertical-align:middle;border-radius:6px;border:0">
<span style="vertical-align:middle;margin-left:10px;font-family:'Helvetica Neue',Arial,sans-serif;font-size:17px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:#fff">Federalise Europe</span></a></td></tr>
<tr><td style="height:5px;background:#FFCC00;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="background:#fff;padding:32px 28px 18px;border-radius:0 0 6px 6px;font-family:'Helvetica Neue',Arial,sans-serif;font-size:16px;line-height:1.6;color:#001A57">
<p style="margin:0 0 16px">Thank you for thinking of chipping in towards the running costs of Federalise Europe. Here are the bank details (EUR):</p>
${tblOpen}${htmlRows(shown)}</table>${ukHtml}
${s.note ? `<p style="margin:0 0 16px">${esc(s.note)}</p>` : ""}
<p style="margin:0 0 16px;font-size:14px;color:#3d4a6b"><strong>Your name will be visible.</strong> A bank transfer shows your name and bank details to the account holder, ${esc(s.holder_name || "who runs the campaign")}. If you'd rather not be seen, please don't use it. Gifts go towards the domain, email sending, hosting and software only. They're not tax-deductible, not a membership fee, and buy no influence.</p>
<p style="margin:26px 0 6px;font-size:14px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#3d4a6b">One union. Finish it.</p>
</td></tr>
<tr><td style="padding:22px 28px;font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:#aab6d6;text-align:center">
You're getting this once because you asked for the details at federalise.eu/donate. It doesn't put you on any email list, and we haven't stored your address.<br>
<a href="https://federalise.eu/privacy.html" style="color:inherit">Privacy policy</a> · <a href="mailto:privacy@federalise.eu" style="color:inherit">privacy@federalise.eu</a></td></tr>
</table></td></tr></table></body></html>`;
  return { html, text };
}

async function sendResend(payload: unknown, key: string) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "bad-request", "POST only");
  try {
    let p: Record<string, unknown> = {};
    try { p = await req.json(); } catch { return fail(400, "bad-email", "That email address doesn't look right."); }
    if (p.fe_hp) return json({ ok: true });                       // bots fill the hidden field: pretend it worked
    const email = String(p.email || "").trim().toLowerCase();
    if (email.length > 254 || !EMAIL_RE.test(email)) return fail(400, "bad-email", "That email address doesn't look right.");

    const [s] = await db("donate_settings?id=eq.1&select=*");
    if (!s || !s.enabled || !s.iban) return fail(503, "closed", "Bank transfers aren't open just yet.");
    const key = Deno.env.get("RESEND_API_KEY");
    if (!key) return fail(503, "closed", "Bank transfers aren't open just yet.");

    const ip = (req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "unknown").trim();
    const emailHash = await fingerprint("e:" + email), ipHash = await fingerprint("i:" + ip);
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const count = async (filter: string, since: string) =>
      (await db(`donate_requests?${filter}&status=in.(sending,sent)&created_at=gte.${since}&select=id&limit=1000`)).length;

    // Tidy up fingerprints older than 30 days.
    await db(`donate_requests?created_at=lt.${ago(30 * 86400_000)}`, { method: "DELETE" }).catch(() => {});

    if (await count(`email_hash=eq.${emailHash}`, ago(86400_000)) >= PER_EMAIL_PER_DAY)
      return fail(429, "email-limit", "We've already emailed that address today. Please check your inbox and spam folder.");
    if (await count(`ip_hash=eq.${ipHash}`, ago(3600_000)) >= PER_IP_PER_HOUR)
      return fail(429, "ip-limit", "Too many requests from this connection. Please try again in an hour.");
    if (await count("id=gt.0", ago(86400_000)) >= s.daily_cap)
      return fail(429, "cap", "We've sent as many as we can for today. Please try again tomorrow.");

    // Claim a slot first, then re-count so two requests at once can't both squeeze under the cap.
    const [row] = await db("donate_requests", { method: "POST", prefer: "return=representation", body: JSON.stringify({ email_hash: emailHash, ip_hash: ipHash }) });
    if (await count("id=gt.0", ago(86400_000)) > s.daily_cap) {
      await db(`donate_requests?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed", error: "daily cap" }) });
      return fail(429, "cap", "We've sent as many as we can for today. Please try again tomorrow.");
    }
    try {
      const { html, text } = buildEmail(s);
      await sendResend({ from: FROM, reply_to: REPLY_TO, to: [email], subject: "Bank details for Federalise Europe", html, text }, key);
      await db(`donate_requests?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "sent" }) });
      return json({ ok: true });
    } catch (e) {
      console.error(e);
      await db(`donate_requests?id=eq.${row.id}`, { method: "PATCH", body: JSON.stringify({ status: "failed", error: String(e).slice(0, 300) }) }).catch(() => {});
      return fail(502, "send-failed", "We couldn't send the email just now.");
    }
  } catch (e) {
    console.error(e);
    return fail(500, "send-failed", "Something went wrong.");
  }
});
