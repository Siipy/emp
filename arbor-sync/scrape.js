// Step 3: fill in after discover shows where the data lives.
// Writes assignments.json that the front-end reads.
import { chromium } from 'playwright';
import fs from 'node:fs';
const URL = process.env.ARBOR_ASSIGNMENTS_URL;
if (!URL) { console.error('Set ARBOR_ASSIGNMENTS_URL'); process.exit(1); }
const browser = await chromium.launch();
const ctx = await browser.newContext({ storageState: 'state.json' });
const page = await ctx.newPage();
await page.goto(URL, { waitUntil: 'networkidle' });
if (/login|signin|sso|microsoftonline|accounts\.google/i.test(page.url())) { console.error('Session expired - run `npm run login`'); process.exit(2); }
// TODO: replace with real selectors / JSON parsing once we've seen the page.
const items = await page.$$eval('table tr', rows => rows.map(r => [...r.cells].map(c => c.innerText.trim())));
fs.writeFileSync('assignments.json', JSON.stringify({ updated: new Date().toISOString(), items }, null, 2));
await ctx.storageState({ path: 'state.json' });
await browser.close();
console.log('Wrote assignments.json');
