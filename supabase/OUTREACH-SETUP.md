# Branded outreach emails and inbox replies (about 5 minutes)

What changes: replies you write in the admin Inbox, and a new "New email" button in the Inbox for outreach from outreach@, now use the same branded layout as the newsletters. They still look personal: no unsubscribe footer, a light "Dylan, Federalise Europe" sign-off, the original message quoted underneath, and the From stays outreach@federalise.eu. You get a live preview while you write. Same writing syntax as "Write email": # Heading, **bold**, [button: Label](url) on its own line, {{first_name|friend}}.

Do this after the pull request is merged (merging updates the admin page by itself). Order matters.

1. **Run the SQL.** Copy all of `step-2-outreach.sql`. Supabase → SQL Editor → New query → paste → Run. Safe to run twice. (Creates a small log table so a double click can't send twice and the daily limit can be counted.)
2. **Update the email function.** Copy all of `step-1-admin-email-function.ts`. Supabase → Edge Functions → admin-email → Code → select all, delete, paste → Deploy updates.
3. Open endmarginalpricing.org/admin → **Inbox**. Open a message and start typing a reply: the preview appears underneath. Or click **New email** to write to someone new from outreach@.

Limits: all one-to-one emails (replies + new outreach) go through Resend and share a cap of 40 per rolling 24 hours, so they can't use up Resend's free 100 a day. To change it, add an Edge Function secret `ONE_TO_ONE_CAP` (e.g. 60).

No new secrets, DNS or Auth settings. Newsletters still use Brevo and are unchanged.
