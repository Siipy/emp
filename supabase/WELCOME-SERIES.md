# Follow-up emails after the welcome email

Two short follow-ups, sent automatically after someone joins (after the welcome email):

| | When | Federalise Europe | End Marginal Pricing |
|---|---|---|---|
| Welcome | on joining | (already live) | (already live) |
| Follow-up 1 | 3 days later | "Could you add one more star?" with their own invite link | "Know someone who pays too much for power?" (starts OFF) |
| Follow-up 2 | 10 days later | "Got an hour? Or a few euros?" → /help/ and /donate/ | "Have you written to your MP yet?" (starts OFF) |

Edit the words, the days, and switch them on or off in the admin: **Follow-ups** tab.

## Which sender, and why

- **Federalise Europe → Brevo** (news@news.federalise.eu). These are not transactional, and sending them via Brevo keeps Resend's
  free 100 a day for welcomes, contributor approvals, replies and notices. Follow-ups never use more than 100 of Brevo's 300 a day
  (secret `SERIES_BREVO_CAP`), and newsletters count against the same 300, so a big newsletter can never be blocked by follow-ups
  and follow-ups pause if the day is already full.
- **End Marginal Pricing → Resend** (news@endmarginalpricing.org), because it has no Brevo domain. Capped at 40 a day
  (secret `SERIES_RESEND_CAP`), which leaves 60 for everything else.
- If `BREVO_API_KEY` isn't set, Federalise Europe falls back to Resend and the Resend cap above applies.

## Keeping it light

- Sent 15 minutes at a time, at most 20 per run, so a spike of sign-ups is spread out over the day.
- Nothing is sent for 3 days after a newsletter went to that campaign; it waits.
- At least 4 days between a person's follow-ups; a follow-up more than 5 days late is dropped.
- Only people who actually received the welcome email are included. Existing members are untouched.
- Unsubscribing deletes the member, so the series stops. Every email has the unsubscribe link and one-click header.
