# End Marginal Pricing

Campaign site arguing that Britain's electricity price should be decoupled from gas, so renewables get cheaper.

Plain static site for GitHub Pages: no build step, no dependencies.

```
index.html          the homepage
who-sets-the-price/ the one-minute game: stage.js draws the power stations, run.js is the game, days.js replays real days
assets/style.css    styles
assets/main.js      live mix, merit-order animation, MP lookup, sign-up form
what-is-marginal-pricing.html, cheapest-power/   articles, linked from the homepage
price-cap/          energy price cap explainer. The parts between "cap:" comments change with every cap
sitemap.xml         public pages for search engines (add new articles here)
privacy.html        privacy policy
unsubscribe.html    unsubscribe / delete
admin/              private admin dashboard (see Membership)
```

## Run locally

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Data and services

- **Live generation mix:** [NESO Carbon Intensity API](https://carbonintensity.org.uk/) (`/generation`), refreshed every 5 minutes. If it can't be reached, the page shows an example mix and says so.
- **Real days in the price game:** `who-sets-the-price/days.json`, a fixed file built from NESO and Low Carbon Contracts Company downloads. To add newer days, follow the steps at the top of `tools/build-price-days.py`, then update the dates and totals written in `who-sets-the-price/index.html`.
- **Find your MP:** [UK Parliament Members API](https://members-api.parliament.uk/). Falls back to a WriteToThem link.
- **Membership:** saved to Supabase. See "Membership" below.

## Membership

```
supabase/schema.sql   shared members table (one list per campaign) + the only two functions sites may call
assets/config.js      Supabase project URL, publishable key and campaign slug (public by design)
assets/supabase.js    tiny fetch client, no library
privacy.html          privacy policy
unsubscribe.html      one-click unsubscribe that deletes the member's record
```

**Setup, once:** in Supabase open SQL Editor, paste `supabase/schema.sql`, Run. Then put the Project URL and publishable key in `assets/config.js`. Until both are set, the form says sign-ups open soon and saves nothing.

**How it's locked down:** row-level security is on with no policies, and the public key has no table access at all. It can only call `join_campaign` (adds a member; silently ignores duplicates so it never reveals who has signed up) and `remove_star` (deletes the member holding a secret unsubscribe token), plus a few counts. Never put the secret / service_role key in this repo.

**Shared with other campaigns:** one Supabase project holds every campaign's list. Each row has a `campaign` (this site is `end-marginal-pricing`); someone on two lists has two rows, each with its own consent and unsubscribe token. To add a campaign, add it to the `insert into public.campaigns` lines at the bottom of `schema.sql` and re-run it.

**Seeing the list:** Supabase dashboard → Table Editor → `members`, filter `campaign` = `end-marginal-pricing`. Export to CSV from there.

**Sending emails and the privacy inbox:** use the admin dashboard at `/admin/` (both campaigns). One-time setup: [`supabase/EMAIL-SETUP.md`](supabase/EMAIL-SETUP.md).

```
admin/index.html                    the dashboard (login, members, helpers, contributions review queue, write/preview/test/send, welcome email, sent log, inbox)
supabase/contributions.sql          drafts and translations from federalise.eu/contributor/: review queue, jobs, locked-down functions (run after helpers.sql)
supabase/admin.sql                  admin allowlist, send log, inbox tables (run after schema.sql)
supabase/welcome.sql                automatic welcome email: editable text, per-member status, trigger (run after admin.sql)
supabase/country.sql                member country: from Cloudflare's cf-ipcountry header at sign-up (Federalise Europe only), admin editing, breakdown (run after admin.sql; re-run after schema.sql)
supabase/region.sql                 optional UK region at sign-up, public region map function, admin breakdown (run once, after schema.sql)
supabase/referrals.sql              invite links: each member's own code, who joined through it, invite_count() (run once; the same block is in schema.sql and country.sql)
supabase/leaderboard.sql            referral badges and an opt-in top-inviters board for Federalise Europe (run once, after referrals.sql)
supabase/star-signup.sql            star or member sign-ups for Federalise Europe, confirmation and removal links (see supabase/STAR-SIGNUP.md)
supabase/limits.sql                 how many sign-ups, volunteer offers and removal emails one connection can send, and a daily limit on the visit counter (run last)
supabase/functions/admin-email      preview, test send, send to list, reply, welcome emails (holds the Resend key)
supabase/functions/inbound-email    Resend webhook: stores, forwards and acknowledges every email received
supabase/functions/unsubscribe      one-click unsubscribe for the List-Unsubscribe header
```

**Invite links:** after joining, the thank-you panel's Share, WhatsApp and Copy link buttons share `endmarginalpricing.org/?r=<code>`, a code made in the new member's browser. Friends who join from it are counted for them, and `?mine=<code>` shows the member that count. Needs `supabase/referrals.sql` (run once; Federalise Europe uses the same thing). Until it's run, sign-ups work as before: the site notices and falls back. The hero also has a Join button and shows the member count once it passes 50.

**Member country:** for Federalise Europe, `join_campaign()` stores the two-letter country code Cloudflare puts on the sign-up request (`cf-ipcountry`). The IP address is never stored. The Overview tab shows the breakdown and the Members tab lets an admin set a country by hand. Before recording it for another campaign, add that campaign's slug in `join_campaign()` (in both `schema.sql` and `country.sql`) and update that site's privacy policy.

**Limits:** `supabase/limits.sql` sets how much one connection can send through the forms, for every campaign. Over the limit, the site says it didn't work and to try again later. Signing people up at a stall or a talk, all on the same Wi-Fi? Raise the limit for the day: the lines to run are at the top of the file. The privacy policies mention the one-way code this keeps for a day, so update them if you change what it stores.

Every email carries the member's link to `unsubscribe.html?t=<unsubscribe_token>` and a one-click List-Unsubscribe header; both delete the member.

**Privacy and imprint:** `privacy.html` must stay true. If you add analytics, cookies, a new supplier or new fields, update it first.

## Publishing

Settings → Pages → Deploy from branch → `main` / root. For a custom domain, add a `CNAME` file containing the domain.

## Facts used

Every statistic on the page links to its source in the footer. Keep it that way: don't add claims without a public source.

## Analytics (all four sites)

Cookie-free visitor statistics for endmarginalpricing.org, federalise.eu, ascotphotography.uk and dylanalcoy.com, all stored in this Supabase project. Dashboard: `/admin/analytics.html` (same login as the campaign admin).

```
supabase/analytics.sql   tables, the three track_* functions the sites call, analytics_report() for the dashboard
assets/analytics.js      the tracking script; identical copies live in FDRU/assets/, aap/ and web2site/
admin/analytics.html     the dashboard
```

**Setup, once:** run `supabase/analytics.sql` in the SQL Editor (after `admin.sql`). Until then the script's calls fail silently and the sites work as normal.

**What it records:** page, title, external referrer, utm tags, country (Cloudflare's `cf-ipcountry`), device, browser, OS, language, time the page was on screen, scroll depth, and events: sign-ups, enquiries, shares, outbound/email/phone clicks, downloads and form submits. Nothing is stored on the visitor's device. A visitor is a hash of IP + user agent with a salt that is replaced daily, and the IP is never stored. Rows older than 25 months are deleted.

**Custom events:** mark an element with `data-track="Event name"` (any `data-track-*` attribute becomes a detail, `data-track-goal` makes it a conversion), or call `window.track("Name", { key: "value" }, true)` from code. Add `?notrack` to a URL and that page view is not counted (one page at a time).

## HQ: the phone dashboard

`admin/app/` is a private dashboard for Dylan's phone covering every site: who's on the sites now, visitors today, new members per list, enquiries waiting (Ascot and dylanalcoy.com), the campaign inbox, privacy requests, unpaid invoices and upcoming shoots.

Open **https://endmarginalpricing.org/admin/app/** in Chrome on Android, sign in, then **⋮ → Install app**. It opens full screen from its own icon.

```
admin/app/index.html            layout and styles
admin/app/app.js                sign-in and every screen (no library, no build step)
admin/app/sw.js                 keeps the app shell available offline; never caches data
admin/app/manifest.webmanifest  name and icons for "Install app"
```

It reads from two Supabase projects with your own admin sign-in: this one (members, emails, analytics) and the dylanalcoy.com one (enquiries, chats, projects). One form tries the same email and password on both; if they differ, add the second from the account screen. It only ever uses the public publishable keys, and each project's row-level security decides what it can see. The campaign sign-in is shared with `/admin/`. The only change it can make is marking an enquiry replied, closed or waiting.

## Member map

`map/` shows where members are, by UK region (12 areas: England's nine, Wales, Scotland, Northern Ireland). The sign-up form has an optional region dropdown. Only a region code is stored, never a postcode.

- **Switch on:** run `supabase/region.sql` once in the Supabase SQL Editor. Until then sign-ups work as before and the map stays hidden.
- **Privacy:** the public function returns only regions with 5+ members, counts from before the current hour, nudged by -1/0/+1 hourly. Unsubscribing deletes the region with the rest of the record.
- **Test without data:** open `/map/?demo-map` or `/?demo-map` for example numbers.
- **Boundaries:** `assets/uk-map.js` is generated by `tools/build-uk-map.py` from ONS region boundaries (Open Government Licence). Needs `shapely`.
