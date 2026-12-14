// donate-checkout: the "Give by card" button on federalise.eu/donate/.
//
//   POST { amount, currency }  →  { ok: true, url }   (redirect the visitor to url: a Stripe Checkout page)
//   amount is in whole units (e.g. 10 = €10). currency is "eur" or "gbp".
//   Errors: { ok: false, code, error }  code = bad-amount | bad-currency | closed | stripe-failed
//
// The card is entered on Stripe's own page, so no card details ever touch this site or this function.
// Nothing in the request is secret, so JWT verification must be OFF (see supabase/config.toml).
//
// Secret: STRIPE_SECRET_KEY (a Stripe secret or restricted key, set with `supabase secrets set`, never in code).
// Single file on purpose, so it can be pasted into the Supabase editor.

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, code: string, error: string) => json({ ok: false, code, error }, status);

const SITE = "https://federalise.eu";
const MIN = 2, MAX = 500;               // whole units per gift
const CURRENCIES = ["eur", "gbp"];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "bad-amount", "POST only");
  try {
    let p: Record<string, unknown> = {};
    try { p = await req.json(); } catch { return fail(400, "bad-amount", "That amount doesn't look right."); }
    const currency = String(p.currency || "eur").toLowerCase();
    if (!CURRENCIES.includes(currency)) return fail(400, "bad-currency", "Please choose euros or pounds.");
    const amount = Number(p.amount);
    if (!Number.isFinite(amount) || amount < MIN || amount > MAX)
      return fail(400, "bad-amount", `Please enter an amount between ${MIN} and ${MAX}.`);
    const cents = Math.round(amount * 100);

    const key = Deno.env.get("STRIPE_SECRET_KEY");
    if (!key) return fail(503, "closed", "Card gifts aren't open just yet.");

    const form = new URLSearchParams({
      mode: "payment",
      submit_type: "donate",
      // Gifts aren't digital products, so they can't use Managed Payments (which needs a digital-goods tax code).
      "managed_payments[enabled]": "false",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": currency,
      "line_items[0][price_data][unit_amount]": String(cents),
      "line_items[0][price_data][product_data][name]": "Gift towards Federalise Europe running costs",
      success_url: `${SITE}/donate/?thanks=1`,
      cancel_url: `${SITE}/donate/`,
      "payment_intent_data[description]": "Federalise Europe running costs gift",
    });
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    const s = await r.json().catch(() => ({}));
    if (!r.ok || !s.url) {
      console.error("stripe", r.status, JSON.stringify(s).slice(0, 300));
      return fail(502, "stripe-failed", "We couldn't start the card payment just now.");
    }
    return json({ ok: true, url: s.url });
  } catch (e) {
    console.error(e);
    return fail(500, "stripe-failed", "Something went wrong.");
  }
});
