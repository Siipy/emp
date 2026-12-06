# Email dashboard: one-time setup

The admin dashboard lives at **https://endmarginalpricing.org/admin/** and works for both campaigns
(End Marginal Pricing and Federalise Europe). It lets you see and export members, write and preview
branded emails, edit the automatic welcome email, send a test to yourself, send to a whole list, and read and answer everything sent
to privacy@ (and hello@ or any other address) on both domains.

Nothing works until the steps below are done. Allow about 45 minutes, most of it waiting for DNS.

You'll need: the Supabase dashboard, a Resend account (free to start), and IONOS DNS for both domains.

---

## 1. Database (2 minutes)

1. Supabase → **SQL Editor** → New query.
2. Paste all of `supabase/admin.sql` → **Run**. (It is safe to run again.)

## 2. Your login (3 minutes)

1. Supabase → **Authentication → Users → Add user → Create new user**. Enter your email and a long
   password, tick **Auto Confirm User**, create.
2. Supabase → **Authentication → Sign In / Providers** → turn **off** "Allow new users to sign up" → Save.
   (Even if someone did sign up, they still couldn't see anything: only accounts in the admins table can.)
3. SQL Editor → run this, with your login email:
   ```sql
   insert into public.admins (user_id) select id from auth.users where email = 'YOUR LOGIN EMAIL'
   on conflict do nothing;
   ```

## 3. Resend: verify both domains for sending (10 minutes + DNS wait)

1. Sign up at https://resend.com.
2. **Domains → Add domain** → `endmarginalpricing.org`, region **Ireland (eu-west-1)** (the privacy
   policies say EU servers).
3. Resend shows a few DNS records (a DKIM `TXT` at `resend._domainkey`, and an `MX` and a `TXT` on the
   `send` subdomain). In **IONOS → Domains & SSL → endmarginalpricing.org → DNS → Add record**, add
   each one exactly as shown. These don't affect any existing email.
4. Also add a DMARC record if you don't have one: type `TXT`, host `_dmarc`, value `v=DMARC1; p=none;`
5. Back in Resend, click **Verify DNS records**. It can take from minutes to a few hours.
6. Repeat 2–5 for `federalise.eu`.

## 4. Resend: receive email at both domains (5 minutes + DNS wait)

This replaces IONOS email for these two domains. After this, **every** message to any address on the
domain (privacy@, hello@, anything@) arrives in the dashboard **Inbox** and is forwarded to your own
inbox. If you have mail in an IONOS mailbox for these domains that you want to keep, save it first.

1. Resend → **Domains → endmarginalpricing.org** → turn on **Receiving**. It shows an `MX` record for
   the root of the domain (host `@`).
2. IONOS → that domain's **DNS**: delete the existing IONOS `MX` records (`mx00.ionos…`, `mx01.ionos…`).
   If IONOS won't let you edit them, first set the domain's email to "another provider" / "Custom MX".
   Then add Resend's `MX` record exactly as shown.
3. Click **I've added the record** in Resend and wait for Receiving to show as verified.
4. Repeat for `federalise.eu`.

## 5. Resend: API key (1 minute)

Resend → **API Keys → Create API key**, permission **Full access** (needed to read received emails),
all domains. Copy it (starts `re_`). You'll paste it in step 7.

## 6. Deploy the three functions (10 minutes)

For each folder in `supabase/functions/` (`admin-email`, `inbound-email`, `unsubscribe`):

1. Supabase → **Edge Functions → Deploy a new function → Via Editor**.
2. Name it **exactly** the folder name (e.g. `admin-email`).
3. Delete the sample code, paste the whole `index.ts` from that folder → **Deploy function**.
4. Open the function → **Details** (settings) → turn **off** "Enforce JWT verification"
   (sometimes labelled "Verify JWT with legacy secret") → Save.
   Each function checks the caller itself: your login, Resend's signature, or (for unsubscribe)
   nothing, by design.

To update a function later, open it, paste the new code, **Deploy updates**.

(If you use the Supabase CLI instead: `supabase functions deploy` from this repo. `supabase/config.toml`
already turns JWT verification off for these three.)

## 7. Webhook and secrets (5 minutes)

1. Resend → **Webhooks → Add endpoint**:
   - URL: `https://qcpxvlskszgglzvrxdsz.supabase.co/functions/v1/inbound-email`
   - Event: **email.received**
   - Create, then copy the **Signing secret** (starts `whsec_`).
2. Supabase → **Edge Functions → Secrets** (Manage secrets) → add three:

   | Name | Value |
   |---|---|
   | `RESEND_API_KEY` | the `re_…` key from step 5 |
   | `RESEND_WEBHOOK_SECRET` | the `whsec_…` secret from step 7.1 |
   | `FORWARD_TO` | the inbox you actually read (e.g. your Gmail) |

## 8. Test it (5 minutes)

1. Open https://endmarginalpricing.org/admin/ and sign in.
2. **Write email** → pick a list → write something → **Send test to me**. Check it arrives and looks right.
3. From your personal email, write to `privacy@federalise.eu`. Within a minute you should get:
   an automatic acknowledgement with a reference number, a forwarded copy in `FORWARD_TO`, and a new
   **Privacy** message in the dashboard Inbox with its one-month deadline.
4. Do the same for `privacy@endmarginalpricing.org`.

If something doesn't arrive: Supabase → Edge Functions → the function → **Logs**, and Resend → **Logs**
/ **Webhooks** (failed deliveries are retried automatically, and every message is saved in the
database before anything else happens, so a failure never loses a request).

## 9. Welcome emails (5 minutes)

Everyone who joins either campaign gets one welcome email straight away, in that campaign's
branding, with the usual unsubscribe link. Do these two steps **in this order**:

1. **Update the function.** Supabase → **Edge Functions → admin-email → Code**. Select all the code,
   delete it, paste the whole new `supabase/functions/admin-email/index.ts` → **Deploy updates**.
2. **Switch it on.** Supabase → **SQL Editor → New query** → paste all of `supabase/welcome.sql` → **Run**.
   (Safe to run again. It never overwrites welcome text you've edited.)

Then sign up on either site with your own email to check it arrives. People who joined before step 2
don't get one.

The text is edited in the dashboard's **Welcome email** tab: change it, watch the preview, **Send test
to me**, **Save**. Untick the box to stop welcome emails for a campaign. Each member's welcome status
shows in **Members**; if any weren't delivered, the Welcome email tab offers **Try the failed ones again**.

---

## Day to day

- **Sending to a list**: write, check the preview, send yourself a test, then **Send to list…** and type
  the member count to confirm. Progress shows live; the **Sent** tab keeps a log.
- **Answering**: reply from the Inbox so it goes out from privacy@ / hello@, not your personal address.
  Mark it **done** when handled. Overdue privacy requests are flagged red.
- **Erasure requests**: Members → search → **Delete**. Then reply and mark the request done.
- **Unsubscribes**: every email has a link to the site's unsubscribe page, plus a one-click unsubscribe
  header that Gmail and Yahoo show as an "Unsubscribe" button. Both delete the member straight away.
- **Volume**: Resend's free plan has a daily and monthly cap (check https://resend.com/pricing). When a
  list outgrows it, upgrade before sending, or the send will report failures for the extra emails.

## Contributor approval emails

Helpers → **Approve and email…** previews and sends a one-off "you're accepted" email (from news@federalise.eu,
with a button to federalise.eu/contributor/). It needs `supabase/approval.sql` run once, and the updated
`admin-email` function deployed (paste `supabase/functions/admin-email/index.ts` and Deploy updates). No new secrets.
