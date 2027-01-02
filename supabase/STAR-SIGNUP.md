# Two-choice star sign-up: how to switch it on

1. Supabase → SQL Editor → paste `star-signup.sql` → Run (safe to run again). Do this BEFORE merging the federalise.eu change, otherwise the site shows its old single button.
2. Deploy the `admin-email` function from this branch (adds the confirmation and removal emails and keeps stars out of newsletters). The `unsubscribe` function has new wording only; redeploy it too.
3. Check: add a test star (map only, no email arrives, appears on the map within the hour); add a test member (confirmation email arrives, click it, welcome email follows); unsubscribe a test member (star stays); remove a star with the Remove my star page.

Notes
- Existing members count as confirmed and keep receiving email.
- Double opt-in applies to Federalise Europe members only. Switch off: `update internal_settings set value='off' where key='double_opt_in';`
- Do not re-run `analytics.sql`, `schema.sql`, `country.sql`, `referrals.sql` or `region.sql` afterwards without re-running `star-signup.sql` (they restore older versions of join_campaign / leave_campaign).
- Someone already on the map without emails (a star, or a member who unsubscribed) is asked by email first, whether double opt-in is on or off. Their record stays as it is until they click the link, which works for 30 days. The "send me emails too" button straight after joining still adds the emails at once.
- When a record is deleted, the invite counts forget that person too. The inviter's total stays the same.
- Run `limits.sql` after `star-signup.sql`. Re-running the other files doesn't switch the limits off.
- Updating a database that already has all this: run `star-signup.sql` again, then `limits.sql`, then redeploy `admin-email`.
- Admin → Members still lists everyone; the newsletter count and send now include only confirmed members.
- Unsubscribing keeps the star for Federalise Europe only. For every other campaign it deletes the record. If `star-signup.sql` was run before that was fixed, run `unsubscribe-deletes.sql` once, then redeploy `admin-email` and `unsubscribe` for the matching email wording.
