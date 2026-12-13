# Fitting Room

A browser-based, single-user 3D outfit preview with size comparisons and a local fit log. The default demo uses a generated mannequin. All runtime dependencies and assets are local after installation.

## Quick start

Use Node.js 24. From the project root run

```sh
npm ci
npm test
npm start
```

Open [the demo](http://127.0.0.1:4173/). Set `PORT` to run another instance. Browser changes appear after refreshing the page. Restart Node after server changes. Python is only needed for model generation.

## Trying an outfit

- Select a silhouette, color, pattern, size and cut. Use the garment, face or reset buttons to change framing. Drag to orbit, scroll or pinch to zoom, and right-drag or two-finger drag to pan.
- **Try a photo** accepts a local image, a pasted screenshot or a drop. Tap to sample a color. Drag over a fabric repeat, chest graphic or torso panel to project it onto the template. Select a region without background or sleeves. Product links are bookmarks. A known product identifier in the link or name can recall a fit record. The app does not visit stores.
- **Compare** pins the left outfit and allows edits on the right. Both views rotate together. The camera downloads a PNG of the preview. The GLB link downloads the original model.
- **My fit** distinguishes historical evidence from starting sizes. A past verdict is specific to one item and size. **Record fit** adds browser-local feedback for future use.
- **Check size chart** compares body dimensions against inclusive retailer ranges, or flat garment measurements against a favorite of the same shape. Use matching units and measurement points. A complete row is required for a match. The garment comparison minimizes summed absolute differences. Use the displayed size labels for previewing a chart row.
- The model uses approximate proportions. Changes to cut, size and garment dimensions are bounded visual adjustments on fixed templates. Body measurements are used for chart comparisons only. Shoes use a shared sneaker shape. Fabric stretch, pressure, movement and tailoring require an actual try-on.

## Data and deployment

The demo listens on loopback. For a personal instance, set `FITTING_ROOM_DATA` to a private directory with a compatible `portrait.glb` and optional `fit.json`. The model needs this project's mesh names, topology and coordinate system. The server streams the selected avatar from `/portrait.glb` and never lists the directory. Keep private files outside Git. Use separate ports for separate profiles because the browser stores fit records and measurements in local storage and saved looks, samples and charts in IndexedDB by origin.

The private service optionally supports `FITTING_ROOM_TAILSCALE=1` on Linux. It also binds to the Tailscale IPv4 address and allows devices from the same Tailscale user at startup. Restart the service after devices change. This is a personal development setup. Before offering a public service, add user isolation, authentication, upload and deletion policies, and a general avatar creation workflow. Review redistribution rights for assets and dependencies before release.

## Development

- `public/app.js` handles the wardrobe, photo sampling, local fit log and saved looks.
- `public/viewer.js` manages Three.js rendering, garment deformation and synchronized comparisons.
- `public/fit.js` evaluates size charts. Run `npm test` to check matching and fit history behavior.
- `serve.mjs` serves an explicit set of files, with an optional private profile.
- `python3 generate.py` rebuilds the generic mannequin. `python3 variants.py` rebuilds the collar, placket, buttons and exposed limbs. Install NumPy, SciPy, Pillow and trimesh for regeneration. The sleeve and shorts draw ranges depend on the garment grid dimensions.

## Personal reconstruction

`python3 generate.py --personal /path/to/private-directory` builds the personalized GLB in that directory. This experimental generator is calibrated to a specific photo set. It requires front/profile/rear references (`reference.png`, `clothes.png`), facial landmarks (`face.txt`, `shape.txt`), texture coordinates (`projection.txt`) and `build/front.png`. Keep all of these files private.

The optional scripts `landmarks.py` and `fit.py` run from the private data directory and require MediaPipe with a face landmarker model in `build/face.task`. The latter takes five ordered images and has hard-coded crop coordinates. Recalibrate before fitting a different person. The mesh uses a fixed pose with hands in pockets and is intended for viewing. It is not watertight.
