# arbor-sync
Personal tool: pull a student's own assignments from Arbor into a clean view.
Runs on YOUR computer (the Arbor site needs a real login).

    npm install && npx playwright install chromium
    npm run login                       # sign in manually once; saves state.json
    npm run discover -- <assignments-page-url>
    # share out/page.png (and tell me which out/json-*.json look relevant) -> I'll write scrape.js

Keep state.json private: it is equivalent to being logged in as him.
