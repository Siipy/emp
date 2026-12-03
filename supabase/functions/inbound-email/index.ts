// inbound-email: Resend calls this for every email received at either domain
// (privacy@, hello@, or any other address).
//
// For every message it:
//   1. checks the webhook signature, so only Resend can call it;
//   2. stores the full message in public.inbound_emails FIRST, so nothing is lost;
//   3. forwards it to your own inbox (FORWARD_TO), with Reply-To set to the sender;
//   4. for privacy@ only: sends the sender an acknowledgement with a reference number
//      and the one-month deadline (skipped for auto-replies, bounces and mailing lists,
//      and at most once a day per sender, so two auto-responders can't loop).
// If forwarding fails it answers 500, and Resend retries later. Retries are safe:
// each step is recorded and never repeated once it has succeeded.
//
// Secrets: RESEND_API_KEY, RESEND_WEBHOOK_SECRET (whsec_…, from the Resend webhook page),
//          FORWARD_TO (the inbox you read, e.g. your Gmail address)
// JWT verification must be OFF for this function (Resend can't sign in).

const DOMAINS: Record<string, { campaign: string; name: string; site: string }> = {
  "endmarginalpricing.org": { campaign: "end-marginal-pricing", name: "End Marginal Pricing", site: "endmarginalpricing.org" },
  "federalise.eu": { campaign: "federalise-europe", name: "Federalise Europe", site: "federalise.eu" },
};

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
const patch = (id: string, v: Record<string, unknown>) =>
  db(`inbound_emails?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(v) });

const RESEND = "https://api.resend.com";
const rkey = () => Deno.env.get("RESEND_API_KEY")!;
async function resendSend(payload: unknown) {
  const r = await fetch(`${RESEND}/emails`, {
    method: "POST", headers: { Authorization: `Bearer ${rkey()}`, "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 300)}`);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Svix-style signature check (what Resend webhooks use).
async function verify(raw: string, h: Headers): Promise<boolean> {
  const secret = Deno.env.get("RESEND_WEBHOOK_SECRET") || "";
  const id = h.get("svix-id"), ts = h.get("svix-timestamp"), sigs = h.get("svix-signature");
  if (!secret || !id || !ts || !sigs) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const keyBytes = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${raw}`)));
  const expected = btoa(String.fromCharCode(...mac));
  return sigs.split(" ").some((s) => {
    const v = s.split(",")[1] || "";
    if (v.length !== expected.length) return false;
    let d = 0; for (let i = 0; i < v.length; i++) d |= v.charCodeAt(i) ^ expected.charCodeAt(i);
    return d === 0;
  });
}

function shouldAcknowledge(from: string, headers: Record<string, string>, auth: Record<string, string> | null) {
  const hv = (k: string) => (headers[k] || "").toLowerCase();
  if (hv("auto-submitted") && hv("auto-submitted") !== "no") return false;
  if (/bulk|list|junk|auto_reply/.test(hv("precedence"))) return false;
  if (hv("list-id") || hv("list-unsubscribe") || hv("x-autoreply") || hv("x-autorespond")) return false;
  if (/^(no-?reply|mailer-daemon|postmaster|bounces?|notifications?)[@+.-]/i.test(from)) return false;
  if (Object.keys(DOMAINS).some((d) => from.toLowerCase().endsWith("@" + d))) return false;
  if (auth && auth.spf === "fail" && auth.dkim === "fail") return false; // probably forged sender
  return true;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  const raw = await req.text();
  if (!(await verify(raw, req.headers))) return new Response("bad signature", { status: 401 });
  const evt = JSON.parse(raw);
  if (evt.type !== "email.received") return new Response("ignored");
  const d = evt.data || {};

  // Which of our addresses was it sent to?
  const candidates: string[] = [...(d.to || []), ...(d.received_for || []), ...(d.cc || [])].map((a: string) =>
    (a.match(/<([^>]+)>/)?.[1] || a).trim().toLowerCase());
  const toAddress = candidates.find((a) => DOMAINS[a.split("@")[1]]) || candidates[0] || "unknown";
  const dom = DOMAINS[toAddress.split("@")[1]];
  // The Resend account is shared with other sites (the photography business), and Resend sends
  // every received email to every webhook. Mail that isn't for one of our domains: do nothing.
  // (No recipients at all: we can't tell, so it's kept rather than risk losing a privacy request.)
  if (!dom && candidates.length) return new Response("not for this inbox");
  const isPrivacy = toAddress.startsWith("privacy@");

  try {
    // 1. Store first (idempotent on Resend's email id).
    let [row] = await db(`inbound_emails?resend_email_id=eq.${encodeURIComponent(d.email_id)}&select=*`);
    if (!row) {
      const now = new Date();
      [row] = await db("inbound_emails?on_conflict=resend_email_id", {
        method: "POST", prefer: "return=representation,resolution=merge-duplicates",
        body: JSON.stringify({
          resend_email_id: d.email_id, campaign: dom?.campaign ?? null, to_address: toAddress,
          from_address: String(d.from || "").toLowerCase(), subject: d.subject ?? null, message_id: d.message_id ?? null,
          attachments: (d.attachments || []).map((a: { filename?: string; content_type?: string }) => ({ filename: a.filename, content_type: a.content_type })),
          is_privacy: isPrivacy, received_at: now.toISOString(),
          due_at: isPrivacy ? new Date(now.getTime() + 30 * 864e5).toISOString() : null,
        }),
      });
    }

    // 2. Fetch the body and headers (the webhook only carries metadata).
    let full: Record<string, any> | null = null;
    if ((!row.text_body && !row.html_body) || (isPrivacy && !row.acknowledged_at)) {
      const r = await fetch(`${RESEND}/emails/receiving/${encodeURIComponent(d.email_id)}`, { headers: { Authorization: `Bearer ${rkey()}` } });
      if (r.ok) {
        full = await r.json();
        const hdr = Object.fromEntries(Object.entries(full!.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
        [row] = await db(`inbound_emails?id=eq.${row.id}`, {
          method: "PATCH", prefer: "return=representation",
          body: JSON.stringify({
            text_body: full!.text ?? null, html_body: full!.html ?? null,
            from_header: hdr["from"] || null, reply_to: (full!.reply_to || [])[0] || null,
          }),
        });
        row._headers = hdr; row._auth = full!.authentication || null;
      } else {
        await patch(row.id, { last_error: `fetch body ${r.status}` });
      }
    }

    const from = row.from_address;
    const name = dom?.name || "Campaign";
    const subject = row.subject || "(no subject)";
    const ref = row.id.slice(0, 8).toUpperCase();
    const errors: string[] = [];

    // 3. Forward to the real inbox.
    if (!row.forwarded_at) {
      try {
        const to = Deno.env.get("FORWARD_TO");
        if (!to) throw new Error("FORWARD_TO secret is not set");
        const tag = isPrivacy ? `[Privacy request ${ref}]` : `[${toAddress}]`;
        const meta = `From: ${row.from_header || from}\nTo: ${toAddress}\nReceived: ${new Date(row.received_at).toUTCString()}` +
          (isPrivacy ? `\nRespond by: ${new Date(row.due_at).toDateString()} (one month, UK GDPR)` : "") +
          (row.attachments?.length ? `\nAttachments (open in Resend → Receiving): ${row.attachments.map((a: any) => a.filename).join(", ")}` : "") +
          `\nReply from the admin dashboard so it goes out from ${toAddress}: https://endmarginalpricing.org/admin/#inbox`;
        const body = row.html_body
          ? `<pre style="font-family:Arial,sans-serif;font-size:13px;background:#f4f4f4;padding:12px;white-space:pre-wrap">${esc(meta)}</pre><hr>${row.html_body}`
          : `<pre style="font-family:Arial,sans-serif;font-size:13px;background:#f4f4f4;padding:12px;white-space:pre-wrap">${esc(meta)}</pre><hr><pre style="white-space:pre-wrap;font-family:Arial,sans-serif">${esc(row.text_body || "(no text — open it in the dashboard)")}</pre>`;
        await resendSend({
          from: `${name} inbox <${toAddress.includes("@") && dom ? toAddress : "privacy@endmarginalpricing.org"}>`,
          to: [to], reply_to: row.reply_to || from, subject: `${tag} ${subject}`,
          html: body, text: `${meta}\n\n${row.text_body || ""}`,
        });
        await patch(row.id, { forwarded_at: new Date().toISOString() });
      } catch (e) { errors.push(String(e)); }
    }

    // 4. Acknowledge privacy requests.
    if (isPrivacy && dom && !row.acknowledged_at && row._headers !== undefined) {
      const recent = await db(`inbound_emails?select=id&from_address=eq.${encodeURIComponent(from)}&acknowledged_at=gt.${new Date(Date.now() - 864e5).toISOString()}`);
      if (!recent.length && shouldAcknowledge(from, row._headers, row._auth)) {
        try {
          const due = new Date(row.due_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
          const text = `Hello,\n\nThanks for writing to ${name}. This is an automatic reply to confirm we've received your message about your personal data.\n\nYour reference: ${ref}\nReceived: ${new Date(row.received_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}\n\nWe'll reply within one month, by ${due} at the latest, as UK data protection law requires. If we need to confirm your identity or need more time for a complex request, we'll tell you before then.\n\nYou don't need to do anything else. If you want to add something, reply to this email and keep the reference in the subject.\n\nIf you only want to stop our emails, the unsubscribe link at the bottom of any of our emails deletes your details straight away.\n\n${name}\nhttps://${dom.site}/privacy.html`;
          await resendSend({
            from: `${name} Privacy <${toAddress}>`, to: [row.reply_to || from],
            subject: `We've received your request [${ref}]`,
            text, html: `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6;color:#111;max-width:560px">${esc(text).replace(/\n/g, "<br>")}</div>`,
            headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All", ...(row.message_id ? { "In-Reply-To": row.message_id, References: row.message_id } : {}) },
          });
          await patch(row.id, { acknowledged_at: new Date().toISOString() });
        } catch (e) { errors.push(String(e)); }
      }
    }

    if (errors.length) {
      await patch(row.id, { last_error: errors.join(" | ").slice(0, 1000) });
      console.error(errors);
      return new Response("stored, but forwarding failed; please retry", { status: 500 });
    }
    return new Response("ok");
  } catch (e) {
    console.error(e);
    return new Response("error", { status: 500 }); // Resend will retry
  }
});
