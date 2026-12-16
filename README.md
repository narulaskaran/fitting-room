# Fitting Room

A browser-based 3D outfit preview. Read a product listing, review a size suggestion, and try the garment on a generated mannequin or compatible avatar. The local demo works without personal data; configured instances keep data outside the checkout.

## Quick start

Requires Docker Compose 2.24 or newer.

```sh
git clone <repository-url> fitting-room
cd fitting-room
docker compose up -d --build
```

Open [http://localhost:8764](http://localhost:8764). The product reader and mannequin work immediately. To use model-assisted features, configure a provider or sign in to Codex. See [Model setup](docs/model-setup.md).

To run without Docker, use Node.js 24.

```sh
npm ci
npm start
```

Then open [http://127.0.0.1:4173](http://127.0.0.1:4173). For development commands, see [Development](docs/development.md).

## Everyday workflow

1. Paste a product link into **Thinking of buying something?**. If a store blocks reading, paste chart text or use **Try a photo** with a screenshot.
2. Review **Your size** for the suggestion, confidence and explanation. Adjust measurements or fit preference inline.
3. Choose a listing photo and select **Try on**. Use **Compare** to pin a look, and find checked items in **Considering**.
4. After trying a garment in real life, use **Fit check** to record feedback. Saved checks can improve later suggestions for that brand and update the preview proportions.
5. Use **My fit** to manage measurements, fit history and optional clothing notes.

For detailed controls and sizing behavior, see [Using the studio](docs/workflow.md).

## Data and privacy

The demo stores data in the current browser. A configured instance uses `FITTING_ROOM_DATA` for private files and the SQLite database. Keep that directory outside the checkout. The app has no authentication, so keep it on loopback unless you restrict network access. See [Data and deployment](docs/deployment.md) for storage, backups, networking and migration details.

Model-assisted features send relevant listing text, notes or photos to the configured provider. See [Model setup](docs/model-setup.md).

## Documentation

- [Using the studio](docs/workflow.md)
- [Model setup](docs/model-setup.md)
- [Data and deployment](docs/deployment.md)
- [Development](docs/development.md)
