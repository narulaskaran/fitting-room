# Fitting Room

A browser-based, single-user 3D outfit preview for deciding what to buy. Paste a product link and the studio reads the listing's photos, size chart and fit notes, suggests your size and dresses the 3D model in it. Fit checks (photos of you wearing a piece) teach it how clothes actually fit you. The default demo uses a generated mannequin.

## Run it with Docker

Use Docker Compose 2.24 or newer. Copy the clone URL from the repository’s **Code** menu and substitute it below.

```sh
git clone <repository-url> fitting-room
cd fitting-room
cp .env.example .env  # optional
docker compose up -d --build
```

Open [Fitting Room](http://localhost:8764). The mannequin and basic product reader work immediately. To change the local port, set `FITTING_ROOM_PORT` in `.env` and run `docker compose up -d` again.

For model-assisted reading, fit checks and clothing notes, optionally sign in once and refresh the page.

```sh
docker compose run --rm fitting-room codex login --device-auth
```

See [Model backend](#model-backend) for API keys. The Compose volume `fitting-room-data` holds server data and the Codex login under `/data`. To back it up, create a private directory outside the checkout and copy the contents into it. Protect the backup like a password. Stop the service before copying the volume. For a live database-only backup, use the SQLite CLI’s `.backup` command on `studio.db`. Running `docker compose down -v` deletes the volume.

```sh
mkdir -m 700 ../studio-backup
docker compose stop fitting-room
docker compose cp fitting-room:/data/. ../studio-backup/
docker compose start fitting-room
```

To use a [compatible avatar](#data-and-deployment), copy it from outside the checkout, restart the service and reload the page.

```sh
docker compose cp ../portrait.glb fitting-room:/data/portrait.glb
docker compose restart fitting-room
```

For [clothing notes](#optional-clothing-notes), run `docker compose cp ../notes/. fitting-room:/data/notes/` with Markdown or text files, then choose **My fit → Re-read notes** or run the following command.

```sh
curl -X POST -H 'X-Studio: 1' http://localhost:8764/api/notes
```

## Run the demo with Node.js

Use Node.js 24. From the project root run

```sh
npm ci
npm test
npm start
```

Open [the demo](http://127.0.0.1:4173/). Set `PORT` to run another instance. Run `npm run build` after TypeScript edits, then refresh the browser (and restart Node after server changes). Python is only needed for model generation.

## Checking a product before you buy

1. Paste a product link into **Thinking of buying something?**, or paste or drop a link anywhere on the page.
2. The server reads the page: structured product data, Shopify product JSON, Open Graph tags, size tables (including linked size-guide pages) and fit notes such as "runs small" or the model's height and size. A model then reads charts that are not plain tables, classifies the garment and picks the right shape.
3. **Your size** shows the suggestion, its confidence and why. It uses the store's body chart first, then garment measurements against your measurements and preferred room, then waist or shoe-size conventions, your fit history for that brand, and finally typical menswear ranges (marked as a rough estimate). Add or change measurements and the fit preference inline.
4. Pick a photo from the listing. The garment color is sampled automatically; tap or drag to resample or project fabric. **Try on** dresses the model in the suggested size.
5. Every checked product is kept in **Considering**, with a live size suggestion, link and refresh.

Stores that block automated readers (for example J.Crew) show a box for pasting the size chart text instead. A screenshot also works through **Try a photo**.

## Fit checks: teaching the studio how clothes fit you

**Fit check** (sidebar footer or My fit → My measurements) takes up to four photos of you wearing a piece, the size worn and how it feels. The model compares visible cues (shoulder seams, pulling, hem and sleeve position) with that garment's measurements from its listing and your earlier fit checks, then returns per-area fit, body measurement estimates with ranges and reasons, size advice and refined 3D proportions.

Saving a fit check:

- adds estimates that fill any measurement you have not entered (entered values always win),
- learns how much room you like in chest and waist, which future garment-chart suggestions use,
- records a try-on in My fit, so later listings from that brand cite it,
- optionally reshapes the 3D body (height, shoulders, chest, waist and hip, within ±15%).

The proportions can also be set by hand or matched to your measurements under My fit → My measurements. With the demo mannequin, entering measurements reshapes it automatically until you adjust it yourself.

## Model backend

Basic page reading works without a model. In `auto` mode the server looks for Codex with a saved login, then an Anthropic API key or auth token, then a separately installed Claude Code CLI. The Docker image includes Codex. Photo analysis requires Codex or the Anthropic API. Enabled model features send relevant listing text, notes or photos to the provider.

For an OpenAI API key, export `OPENAI_API_KEY` in your shell and pipe it into the one-time login. Setting the variable alone does not log Codex in.

```sh
printenv OPENAI_API_KEY | docker compose run --rm -T fitting-room codex login --with-api-key
```

For Anthropic, set `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` in `.env` and run `docker compose up -d`. Use `FITTING_ROOM_AI=api` to prefer it over an existing Codex login.

- `FITTING_ROOM_AI` accepts `auto`, `codex`, `api`, `claude` or `off`.
- `FITTING_ROOM_MODEL` overrides the default model (`gpt-6.3-astra` for Codex, `claude-opus-5-5` for Claude). `FITTING_ROOM_EFFORT` defaults to `low`.
- `FITTING_ROOM_CODEX` and `FITTING_ROOM_CLAUDE` override CLI discovery. `CODEX_HOME` defaults to `~/.codex` outside Docker and `/data/codex` in the image.

Each Codex run happens in an empty temporary directory with a read-only sandbox and is not persisted. A product page takes about 5 to 20 seconds and a fit check about 15 to 30 seconds.

## Optional clothing notes

Put free-form notes about how clothes fit you (sizes by brand, items you kept or returned, style preferences, a wishlist) as Markdown or text files in `notes/` inside the private data directory, or point `FITTING_ROOM_NOTES_DIR` elsewhere. Keep them outside the checkout. Set `FITTING_ROOM_NOTES_LABEL` to name the source in the UI (default "your notes") or `FITTING_ROOM_NOTES=0` to turn this off. Without a data directory the server skips notes.

Fitting Room never fetches notes itself; whatever writes them pushes them in. At startup, on **My fit → Re-read notes**, and on `POST /api/notes` (with the `X-Studio: 1` header, so a job that updates the files can ask for ingestion), the server hashes the files. When they change, the configured model distills them into a structured profile: usual sizes, brand rules, item verdicts, build notes, style preferences and wishlist. The private data directory holds the last successful result in `notes-profile.json`, which stays available when the model is unreachable. The server merges this history in memory and leaves `fit.json` untouched.

Product reads with a profile include a style check. Explicit brand rules can suggest a size when stronger measurement evidence is missing. Unconfirmed purchases are excluded from sizing. Fit checks receive build notes and same-brand history. The Considering panel lists the wishlist: **Add** reads a linked product and **Find it** searches for one. Wishlist links are never fetched automatically.

## Trying an outfit

- Select a silhouette, color, pattern, size and cut. Use the garment, face or reset buttons to change framing. Drag to orbit, scroll or pinch to zoom, and right-drag or two-finger drag to pan.
- **Try a photo** accepts a local image, a pasted screenshot or a drop. Tap to sample a color. Drag over a fabric repeat, chest graphic or torso panel to project it onto the template. Select a region without background or sleeves. A known product identifier in the link or name can recall a fit record.
- **Compare** pins the left outfit and allows edits on the right. Both views rotate together. The camera downloads a PNG of the preview. The GLB link downloads the original model.
- **My fit** distinguishes historical evidence from starting sizes. A past verdict is specific to one item and size. **Record fit** adds feedback for future use.
- **Check size chart** compares body dimensions against inclusive retailer ranges, or flat garment measurements against a favorite of the same shape. Use matching units and measurement points. A complete row is required for a match. The garment comparison minimizes summed absolute differences. Use the displayed size labels for previewing a chart row.
- The model uses approximate proportions. Changes to cut, size and garment dimensions are bounded visual adjustments on fixed templates. Body measurements are used for chart comparisons only. Shoes use a shared sneaker shape. Fabric stretch, pressure, movement and tailoring require an actual try-on.

## Data and deployment

The demo listens on loopback. For a personal instance, set `FITTING_ROOM_DATA` to a private directory with optional `portrait.glb` and `fit.json` files. The model needs this project's mesh names, topology and coordinate system. The server streams the selected avatar from `/portrait.glb` and never lists the directory. Keep private files outside Git.

With `FITTING_ROOM_DATA` set, the studio saves looks, considered products, fit checks (including small photo thumbnails), try-ons, measurements, garment references and body proportions in `studio.db` in that directory. All browsers reaching the same instance share these records. Reload to see changes from another device. Use a separate data directory and origin for each profile.

After upgrading, open the studio once at each address and in each browser you used previously. The studio imports that origin’s existing records and leaves the browser copies intact. Newer records win conflicts, and the server keeps its version on a tie. Without a data directory, the demo saves only in the current browser’s local storage and IndexedDB.

The server fetches only public internet addresses on standard ports, so a pasted link cannot reach this machine or the local network. `/api/image` proxies listing photos for color sampling under the same rule. The server sends full fit-check photos to the model provider for analysis and retains only thumbnails when you save a check.

### Advanced networking

The app has no authentication. Keep the default loopback publication unless you trust everyone who can reach the service. For LAN access, replace `127.0.0.1` in the Compose port mapping with the host’s LAN address, set `FITTING_ROOM_ALLOWED_HOSTS` in `.env` to the comma-separated names or addresses clients use, and run `docker compose up -d`. A bare host allows any port. Include a port to restrict that entry. Host validation does not authenticate clients. Restrict access with a firewall.

Node binds to loopback by default. The image sets `FITTING_ROOM_HOST=0.0.0.0` to accept bridge traffic from any source. Avoid host networking with that setting. On Linux, a private Node deployment with a data directory and the Tailscale CLI can set `FITTING_ROOM_TAILSCALE=1` to bind only loopback and the Tailscale IPv4 address and allow devices belonging to the same user. Restart after devices change.

## Development

- `src/shared/types.ts`, `src/shared/html.ts` and `src/shared/sizing.ts` hold shared domain types, formatting helpers and size-chart normalization/recommendations. They run in both Node and the browser. Run `npm test` (builds TypeScript and runs all tests) or `npm run typecheck`.
- `src/client/app.ts` handles the wardrobe sidebar and top-level studio wiring; `src/client/modals.ts`, `src/client/photos.ts`, `src/client/fitcheck.ts`, `src/client/body.ts` and `src/client/dom.ts` handle modals, photo color sampling, fit checks and measurement inputs.
- `src/client/viewer.ts` manages Three.js rendering, garment deformation and synchronized comparisons.
- `src/client/fit.ts` evaluates size charts entered by hand. `src/client/storage.ts` handles browser storage and migration through `/api/store`.
- `src/server/product.ts` fetches and parses listings. `src/server/agent.ts` runs the model for page reading and fit checks.
- `src/server/store.ts` manages the private SQLite database. `src/server/notes.ts` hashes and distills clothing notes.
- `src/server/serve.ts` serves static assets, compiled client modules and the `/api/product`, `/api/fitcheck`, `/api/store`, `/api/notes` and `/api/image` routes, with an optional private profile.
- `python3 generate.py` rebuilds the generic mannequin. `python3 variants.py` rebuilds the collar, placket, buttons and exposed limbs. Install NumPy, SciPy, Pillow and trimesh for regeneration. The sleeve and shorts draw ranges depend on the garment grid dimensions.

## Personal reconstruction

`python3 generate.py --personal /path/to/private-directory` builds the personalized GLB in that directory. This experimental generator is calibrated to a specific photo set. It requires front/profile/rear references (`reference.png`, `clothes.png`), facial landmarks (`face.txt`, `shape.txt`), texture coordinates (`projection.txt`) and `build/front.png`. Keep all of these files private.

The optional scripts `landmarks.py` and `fit.py` run from the private data directory and require MediaPipe with a face landmarker model in `build/face.task`. The latter takes five ordered images and has hard-coded crop coordinates. Recalibrate before fitting a different person. The mesh uses a fixed pose with hands in pockets and is intended for viewing. It is not watertight.
