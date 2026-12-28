// unsubscribe: the one-click unsubscribe behind the List-Unsubscribe header in every
// campaign email (Gmail and Yahoo require it for bulk senders).
//
//   POST /functions/v1/unsubscribe?t=<token>&c=<campaign>   → leaves that campaign (RFC 8058):
//                                                             Federalise Europe stops the emails, others delete the record
//   GET  /functions/v1/unsubscribe?t=<token>&c=<campaign>   → sends the person to the site's
//                                                             unsubscribe page, which asks them to click
//
// JWT verification must be OFF for this function (mail providers call it without signing in).

const SITES: Record<string, string> = {
  "end-marginal-pricing": "https://endmarginalpricing.org",
  "federalise-europe": "https://federalise.eu",
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function secretKey(): string {
  try { const k = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}").default; if (k) return k; } catch { /* fall through */ }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const token = url.searchParams.get("t") || "";
  const site = SITES[url.searchParams.get("c") || ""] || SITES["end-marginal-pricing"];
  if (req.method === "GET") {
    return Response.redirect(`${site}/unsubscribe.html${UUID.test(token) ? `?t=${token}` : ""}`, 302);
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!UUID.test(token)) return new Response("Bad token", { status: 400 });
  const k = secretKey();
  const h: Record<string, string> = { apikey: k, "Content-Type": "application/json" };
  if (!k.startsWith("sb_")) h.Authorization = "Bearer " + k;
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")!.replace(/\/$/, "")}/rest/v1/rpc/leave_campaign`, {
    method: "POST", headers: h, body: JSON.stringify({ p_token: token }),
  });
  return new Response(r.ok ? "Unsubscribed. You will get no more emails." : "Something went wrong", { status: r.ok ? 200 : 500 });
});
