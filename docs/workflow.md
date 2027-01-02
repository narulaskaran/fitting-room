# Using the studio

## Product checks

Paste a product link into **Thinking of buying something?**, or paste or drop a link anywhere. The server reads structured product data, Shopify product JSON, Open Graph tags, size tables (including linked size-guide pages) and fit notes. When configured, a model can interpret charts that are not plain tables, classify the garment and select a preview shape.

**Your size** shows the suggestion, confidence and rationale. It prioritizes the store's body chart, then garment measurements against your measurements and preferred room, then waist or shoe-size conventions, brand fit history, and finally typical menswear ranges (marked as a rough estimate). If a store blocks automated readers, use pasted chart text or a screenshot through **Try a photo**. Checked products appear in **Considering** with a live suggestion, link and refresh.

## Your list

With a data directory, **Considering → My list** keeps pieces you want, own or like, apart from the pages you checked. **Save to list** on a checked page or **Add by name** opens an editor; nothing is ticked for you, and saving never opens the link. The first piece you save starts the list. Search and filter by Wanted, Owned and Liked, and archive what you no longer want to see. If someone else changed a piece while you were editing it, your edits are kept and you are asked to save again.

If the studio already has clothing records, [review them](agents.md#bring-in-older-records) before starting a list. The demo has no list.

## Fit checks

**Fit check** (sidebar footer or My fit → My measurements) takes up to four photos, the size worn and fit feedback. Analysis compares visible cues with garment measurements and earlier fit checks, then returns per-area fit, body measurement estimates with ranges, size advice and refined preview proportions.

Saving a check fills measurements that have not been entered (entered values win), learns preferred chest and waist room, records a brand try-on, and can optionally adjust the preview proportions. Manual adjustments and measurement matching are available under My fit → My measurements. In the demo mannequin, measurements reshape the model until manually adjusted.

## Try-on controls and limits

Select silhouette, color, pattern, size and cut. Drag to orbit, scroll or pinch to zoom, and right-drag or two-finger drag to pan. **Try a photo** accepts a local image, pasted screenshot or drop. Tap to sample a color; drag over a fabric repeat, graphic or torso panel to project it onto the template. Select a region without background or sleeves. A known product identifier in the link or name can recall a fit record.

**Compare** pins the left outfit and lets you edit the right; both views rotate together. The camera downloads a PNG, and the GLB link downloads the original model. Historical fit verdicts are specific to one item and size; **Record fit** adds feedback for future use.

**Check size chart** compares body dimensions against retailer ranges, or flat garment measurements against a favorite of the same shape. Use matching units and measurement points. A complete row is required for a match; garment comparison minimizes summed absolute differences. Use displayed size labels to preview a chart row.

The model uses approximate proportions. Cut, size and garment dimensions make bounded visual adjustments on fixed templates. Shoes use a shared sneaker shape. Fabric stretch, pressure, movement and tailoring require an actual try-on.

## Clothing notes

Optional Markdown or text notes can be kept in `notes/` in the private data directory, or supplied through `FITTING_ROOM_NOTES_DIR`. Set `FITTING_ROOM_NOTES_LABEL` to name the source (default “your notes”) or `FITTING_ROOM_NOTES=0` to disable it. Without a data directory, notes are skipped.

Fitting Room does not fetch notes itself. At startup, **My fit → Re-read notes**, or `POST /api/notes` with `X-Studio: 1`, the server hashes files and, when changed, asks the configured model to distill a structured profile. The private data directory stores the last successful profile, which remains available if the model is unreachable. Product reads can apply explicit brand rules when measurement evidence is weak; unconfirmed purchases are excluded from sizing. Fit checks receive relevant notes and brand history. Until you start your own list, the Considering panel lists wishlist links; **Add** reads a selected link and **Find it** searches for one. Wishlist links are never fetched automatically.
