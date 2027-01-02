# Development

Use Node.js 24. Install dependencies with `npm ci`. Run `npm test` to build TypeScript and run the test suite, or `npm run typecheck` for type checking. The browser test is skipped unless `FITTING_ROOM_CHROMIUM` points to a Chromium or headless shell binary. Set `FITTING_ROOM_CHROMIUM_NO_SANDBOX=1` only where Chromium's sandbox cannot start; the test loads nothing but its own local server. Run `npm run build` after TypeScript edits; refresh the browser and restart Node after server changes. `npm start` builds and serves the demo at http://127.0.0.1:4173; set `PORT` to choose another port. Python is only needed for model generation.

Code map:

- `src/shared/types.ts`, `html.ts`, `options.ts` and `sizing.ts`: shared types, formatting, option checks and chart normalization/recommendations.
- `src/client/app.ts`: sidebar and studio wiring; `modals.ts`, `looks.ts`, `photos.ts`, `fitcheck.ts`, `body.ts`, `shared-list.ts` and `dom.ts`: modals, the list view, photo sampling, fit checks and measurement inputs.
- `src/client/viewer.ts`: Three.js rendering, garment deformation and comparisons.
- `src/client/fit.ts`: manual chart evaluation; `storage.ts`: browser storage and migration through `/api/store`.
- `src/server/product.ts`: listing fetch and parsing; `charts.ts`: size table parsing; `agent.ts`: model integration.
- `src/server/store.ts`: private SQLite database; `notes.ts`: notes hashing and distillation.
- `src/server/service/`: shared clothing list. `schema.ts`: input validation; `core.ts`: transactions, revisions, receipts and activity; `items.ts`: list records; `operations.ts`: the command table; `http.ts`: `/api/v1`, `/mcp` and the studio's own `/api/studio`; `access.ts`: whether agents are let in; `offers.ts`, `watches.ts` and `checker.ts`: price checks; `deliveries.ts` and `webhooks.ts`: notifications.
- `src/server/agent-access.ts`: the command that turns agent access on or off.
- `src/server/list-review.ts` and `service/review.ts`: the reviewed move of older records onto the shared list.
- `src/server/serve.ts`: static assets and `/api/product`, `/api/fitcheck`, `/api/store`, `/api/notes` and `/api/image` routes.

`python3 generate.py` rebuilds the generic mannequin. `python3 variants.py` rebuilds collar, placket, buttons and exposed limbs. Regeneration requires NumPy, SciPy, Pillow and trimesh. Sleeve and shorts draw ranges depend on garment grid dimensions.
