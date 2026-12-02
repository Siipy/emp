# End Marginal Pricing

Campaign site arguing that Britain's electricity price should be decoupled from gas, so renewables get cheaper.

Plain static site for GitHub Pages: no build step, no dependencies.

```
index.html          the homepage
assets/style.css    styles
assets/main.js      live mix, merit-order animation, MP lookup, sign-up stub
```

## Run locally

```
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Data and services

- **Live generation mix:** [NESO Carbon Intensity API](https://carbonintensity.org.uk/) (`/generation`), refreshed every 5 minutes. If it can't be reached, the page shows an example mix and says so.
- **Find your MP:** [UK Parliament Members API](https://members-api.parliament.uk/). Falls back to a WriteToThem link.
- **Membership:** the form validates but doesn't save anything yet. Hook it up to Supabase in `assets/main.js` (search for `TODO`).

## Publishing

Settings → Pages → Deploy from branch → `main` / root. For a custom domain, add a `CNAME` file containing the domain.

## Facts used

Every statistic on the page links to its source in the footer. Keep it that way: don't add claims without a public source.
