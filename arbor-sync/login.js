// Step 1: run once. Opens a real browser; sign in yourself (SSO/MFA included).
// Your session cookies are saved to state.json (NEVER commit or share it).
import { chromium } from 'playwright';
const BASE = 'https://charters-school.uk.arbor.sc/';
const browser = await chromium.launch({ headless: false });
const ctx = await browser.newContext();
const page = await ctx.newPage();
await page.goto(BASE);
console.log('Sign in in the browser window. When you can see your dashboard, press ENTER here.');
await new Promise(r => process.stdin.once('data', r));
await ctx.storageState({ path: 'state.json' });
console.log('Saved state.json');
await browser.close();
