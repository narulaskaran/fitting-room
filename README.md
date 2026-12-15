# Fitting Room

A browser-based, single-user 3D outfit preview for deciding what to buy. Paste a product link and the studio reads the listing's photos, size chart and fit notes, suggests your size and dresses the 3D model in it. Fit checks (photos of you wearing a piece) teach it how clothes actually fit you. The default demo uses a generated mannequin.

## Quick start

Use Node.js 24. From the project root run

```sh
npm ci
npm test
npm start
```

Open [the demo](http://127.0.0.1:4173/). Set `PORT` to run another instance. Browser changes appear after refreshing the page. Restart Node after server changes. Python is only needed for model generation.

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

Page reading and fit checks call a model through a CLI on this machine. The default is the Codex CLI with `gpt-6.3-astra` at low effort, using the signed-in Codex subscription. Page reading still works without a model, with less coverage. Fit checks require one.

| Variable              | Default                           | Purpose                                                                                        |
| --------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `FITTING_ROOM_AI`     | `auto`                            | `codex`, `claude` (Claude Code CLI), `api` (Anthropic API key) or `off`. `auto` prefers Codex. |
| `FITTING_ROOM_MODEL`  | `gpt-6.3-astra` for Codex         | Model name for the chosen backend.                                                             |
| `FITTING_ROOM_EFFORT` | `low`                             | Reasoning effort.                                                                              |
| `FITTING_ROOM_CODEX`  | `~/.local/bin/codex`, then `PATH` | Path to the CLI when a service has a minimal `PATH`.                                           |

Each Codex run happens in an empty temporary directory with a read-only sandbox and is not persisted. A product page takes about 5 to 20 seconds and a fit check about 15 to 30 seconds.

## Optional clothing notes

Put free-form notes about how clothes fit you (sizes by brand, items you kept or returned, style preferences, a wishlist) as Markdown or text files in `notes/` inside the private data directory, or point `FITTING_ROOM_NOTES_DIR` elsewhere. Any tool can write them, for example a scheduled export from another assistant. Keep them outside the checkout. Set `FITTING_ROOM_NOTES_LABEL` to name the source in the UI (default "your notes") or `FITTING_ROOM_NOTES=0` to turn this off. The demo never reads notes.

Fitting Room never fetches notes itself; whatever writes them pushes them in. At startup, on **My fit → Re-read notes**, and on `POST /api/notes` (loopback, with the `X-Studio: 1` header, so a job that updates the files can ask for ingestion), the server hashes the files. When they change, the configured model distills them into a structured profile: usual sizes, brand rules, item verdicts, build notes, style preferences and wishlist. The private data directory holds the last successful result in `notes-profile.json`, which stays available when the model is unreachable. The server merges this history in memory and leaves `fit.json` untouched.

Product reads with a profile include a style check. Explicit brand rules can suggest a size when stronger measurement evidence is missing. Unconfirmed purchases are excluded from sizing. Fit checks receive build notes and same-brand history. The Considering panel lists the wishlist: **Add** reads a linked product and **Find it** searches for one. Wishlist links are never fetched automatically.

## Trying an outfit

- Select a silhouette, color, pattern, size and cut. Use the garment, face or reset buttons to change framing. Drag to orbit, scroll or pinch to zoom, and right-drag or two-finger drag to pan.
- **Try a photo** accepts a local image, a pasted screenshot or a drop. Tap to sample a color. Drag over a fabric repeat, chest graphic or torso panel to project it onto the template. Select a region without background or sleeves. A known product identifier in the link or name can recall a fit record.
- **Compare** pins the left outfit and allows edits on the right. Both views rotate together. The camera downloads a PNG of the preview. The GLB link downloads the original model.
- **My fit** distinguishes historical evidence from starting sizes. A past verdict is specific to one item and size. **Record fit** adds browser-local feedback for future use.
- **Check size chart** compares body dimensions against inclusive retailer ranges, or flat garment measurements against a favorite of the same shape. Use matching units and measurement points. A complete row is required for a match. The garment comparison minimizes summed absolute differences. Use the displayed size labels for previewing a chart row.
- The model uses approximate proportions. Changes to cut, size and garment dimensions are bounded visual adjustments on fixed templates. Body measurements are used for chart comparisons only. Shoes use a shared sneaker shape. Fabric stretch, pressure, movement and tailoring require an actual try-on.

## Data and deployment

The demo listens on loopback. For a personal instance, set `FITTING_ROOM_DATA` to a private directory with a compatible `portrait.glb` and optional `fit.json`. The model needs this project's mesh names, topology and coordinate system. The server streams the selected avatar from `/portrait.glb` and never lists the directory. Keep private files outside Git. Use separate ports for separate profiles because the browser stores fit records, measurements and body proportions in local storage, and saved looks, considered products and fit checks (with small photo thumbnails) in IndexedDB by origin.

The server fetches only public internet addresses on standard ports, so a pasted link cannot reach this machine or the local network. `/api/image` proxies listing photos for color sampling under the same rule. Fit-check photos are sent to the model provider for analysis and are not stored by the server.

The private service optionally supports `FITTING_ROOM_TAILSCALE=1` on Linux. It also binds to the Tailscale IPv4 address and allows devices from the same Tailscale user at startup. Restart the service after devices change. This is a personal development setup. Before offering a public service, add user isolation, authentication, upload and deletion policies, and a general avatar creation workflow. Review redistribution rights for assets and dependencies before release.

## Running in Docker

The `Dockerfile` builds only the server and public assets. Nothing private is baked into the image: mount the private data directory and the model login at runtime. A personal compose service looks like this:

```yaml
services:
  fitting-room:
    build: .
    image: fitting-room:local
    restart: unless-stopped
    network_mode: host # keeps the loopback/Tailscale binding and host checks
    user: '1000:1000' # the user that owns the data dir and Codex login
    environment:
      - HOME=/home/you
      - PORT=8764
      - FITTING_ROOM_DATA=/home/you/.local/share/fitting-room
      - FITTING_ROOM_TAILSCALE=1 # optional
      - FITTING_ROOM_CODEX=/home/you/.codex/packages/standalone/current/bin/codex
    volumes:
      - /home/you/.local/share/fitting-room:/home/you/.local/share/fitting-room
      - /home/you/.codex:/home/you/.codex # Codex CLI and its login; it refreshes tokens
      - /usr/bin/tailscale:/usr/bin/tailscale:ro # only with FITTING_ROOM_TAILSCALE
      - /run/tailscale/tailscaled.sock:/run/tailscale/tailscaled.sock
    tmpfs:
      - /tmp
```

Mount `.codex` at the same absolute path as on the host because the standalone Codex install links to its release by absolute path. Clothing notes, if any, go in the mounted data directory's `notes/` folder.

## Development

- `public/app.js` handles the wardrobe, photo sampling, local fit log and saved looks.
- `public/viewer.js` manages Three.js rendering, garment deformation and synchronized comparisons.
- `public/fit.js` evaluates size charts entered by hand. `public/sizing.js` normalizes extracted charts and computes suggestions, body estimates and learned ease. It runs in both Node and the browser. Run `npm test`.
- `product.mjs` fetches and parses listings. `agent.mjs` runs the model for page reading and fit checks.
- `serve.mjs` serves an explicit set of files and the `/api/product`, `/api/fitcheck` and `/api/image` routes, with an optional private profile.
- `python3 generate.py` rebuilds the generic mannequin. `python3 variants.py` rebuilds the collar, placket, buttons and exposed limbs. Install NumPy, SciPy, Pillow and trimesh for regeneration. The sleeve and shorts draw ranges depend on the garment grid dimensions.

## Personal reconstruction

`python3 generate.py --personal /path/to/private-directory` builds the personalized GLB in that directory. This experimental generator is calibrated to a specific photo set. It requires front/profile/rear references (`reference.png`, `clothes.png`), facial landmarks (`face.txt`, `shape.txt`), texture coordinates (`projection.txt`) and `build/front.png`. Keep all of these files private.

The optional scripts `landmarks.py` and `fit.py` run from the private data directory and require MediaPipe with a face landmarker model in `build/face.task`. The latter takes five ordered images and has hard-coded crop coordinates. Recalibrate before fitting a different person. The mesh uses a fixed pose with hands in pockets and is intended for viewing. It is not watertight.
