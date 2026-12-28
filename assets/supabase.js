/* Tiny client for the database functions. No library needed. */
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
    // inviteCode: this member's own new code; invitedBy: the code of the link they arrived on.
    // If the database doesn't have invite links yet (supabase/referrals.sql), it answers 404
    // and the sign-up is sent again the old way, so nobody is ever turned away.
    join: (email, firstName, consentText, inviteCode, invitedBy, region) => {
      const base = { p_campaign: cfg.campaign, p_email: email, p_first_name: firstName, p_consent_text: consentText };
      const withInvite = Object.assign({ p_invite_code: inviteCode || null, p_invited_by: invitedBy || null }, base);
      const older = () => (!inviteCode && !invitedBy ? rpc("join_campaign", base)
        : rpc("join_campaign", withInvite).catch(e => { if (e.message === "http-404") return rpc("join_campaign", base); throw e; }));
      // The optional region needs supabase/region.sql. Without it (404) the sign-up goes the older way.
      if (!region) return older();
      return rpc("join_campaign", Object.assign({ p_region: region }, withInvite))
        .catch(e => { if (e.message === "http-404") return older(); throw e; });
    },
    invites: code => rpc("invite_count", { p_code: code }),
    regions: () => rpc("campaign_region_map", { p_campaign: cfg.campaign }),
    count: () => rpc("campaign_star_count", { p_campaign: cfg.campaign }),
    // remove_star() deletes the whole record, which is what the unsubscribe page promises.
    // Databases from before star-signup.sql don't have it (404); there leave_campaign() deletes.
    leave: token => rpc("remove_star", { p_token: token })
      .catch(e => { if (e.message === "http-404") return rpc("leave_campaign", { p_token: token }); throw e; })
  };
})();
