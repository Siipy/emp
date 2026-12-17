// Step 2: reuse the saved session, visit a page, and record everything useful:
// screenshot, HTML (personal text is NOT scrubbed - review before sharing),
// and every JSON response the page fetched (often the cleanest data source).
// Usage: node discover.js <url-of-assignments-page>
import { chromium } from 'playwright';
import fs from 'node:fs';
const url = process.argv[2];
if (!url) { console.error('Usage: node discover.js <url>'); process.exit(1); }
fs.mkdirSync('out', { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'state.json' });
const page = await ctx.newPage();
let n = 0;
page.on('response', async r => {
  const ct = r.headers()['content-type'] || '';
  if (ct.includes('json')) {
    try {
      const body = await r.text();
      fs.writeFileSync(`out/json-${++n}.json`, JSON.stringify({ url: r.url(), status: r.status(), body: JSON.parse(body) }, null, 2));
      console.log('JSON:', r.status(), r.url());
    } catch {}
  }
});
await page.goto(url, { waitUntil: 'networkidle' });
console.log('Landed on:', page.url());
if (/login|signin|sso|microsoftonline|accounts\.google/i.test(page.url())) console.log('!! Session expired - run `npm run login` again.');
await page.screenshot({ path: 'out/page.png', fullPage: true });
fs.writeFileSync('out/page.html', await page.content());
await ctx.storageState({ path: 'state.json' }); // refresh cookies
await browser.close();
console.log('Wrote out/page.png, out/page.html, out/json-*.json');
