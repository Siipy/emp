/* Tiny client for the two database functions. No library needed. */
window.empDb = (function () {
  const cfg = window.EMP_CONFIG || {};
  const ready = !!(cfg.supabaseUrl && cfg.supabaseKey && cfg.campaign);
  async function rpc(fn, args) {
    if (!ready) throw new Error("not-configured");
    const headers = { "Content-Type": "application/json", apikey: cfg.supabaseKey };
    // Legacy anon keys are JWTs and also go in Authorization; new sb_publishable_ keys don't.
    if (!cfg.supabaseKey.startsWith("sb_")) headers.Authorization = "Bearer " + cfg.supabaseKey;
    const r = await fetch(cfg.supabaseUrl.replace(/\/$/, "") + "/rest/v1/rpc/" + fn, {
      method: "POST", headers, body: JSON.stringify(args)
    });
    if (!r.ok) throw new Error("http-" + r.status);
    const t = await r.text();
    return t ? JSON.parse(t) : null;
  }
  return {
    ready,
    join: (email, firstName, consentText) => rpc("join_campaign", { p_campaign: cfg.campaign, p_email: email, p_first_name: firstName, p_consent_text: consentText }),
    leave: token => rpc("leave_campaign", { p_token: token })
  };
})();
