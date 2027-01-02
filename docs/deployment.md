# Data and deployment

The demo listens on loopback. For a configured instance, set `FITTING_ROOM_DATA` to a private directory. It may contain a compatible `portrait.glb` and `fit.json`; the avatar must use this project's mesh names, topology and coordinate system. The server streams the selected avatar from `/portrait.glb` and never lists the directory. Keep private files outside Git.

With `FITTING_ROOM_DATA` set, looks, considered products, fit checks (including small photo thumbnails), try-ons, measurements, garment references and body proportions are stored in `studio.db` in that directory. Browsers reaching the same instance share these records. Use a separate directory and origin per profile. Without it, the demo saves only in current browser local storage and IndexedDB.

The Docker Compose volume `fitting-room-data` holds server data and Codex login under `/data`. Back up the volume privately and stop the service before copying. For a live database-only backup, use SQLite's `.backup` command on `studio.db`. `docker compose down -v` deletes the volume. If [notifications](notifications.md) are on, the volume and its backups also hold their signing key, unless you set one in `.env`.

```sh
mkdir -m 700 ../studio-backup
docker compose stop fitting-room
docker compose cp fitting-room:/data/. ../studio-backup/
docker compose start fitting-room
```

After upgrading, open the studio once at each address and in each browser previously used. The studio imports that origin's existing records and leaves browser copies intact. Newer records win conflicts; the server keeps its version on a tie.

To install an avatar into Docker, copy it from outside the checkout and restart:

```sh
docker compose cp ../portrait.glb fitting-room:/data/portrait.glb
docker compose restart fitting-room
```

The server fetches only public internet addresses on standard ports, so pasted links cannot reach this machine or local network. `/api/image` proxies listing photos under the same rule. [Price watches](agents.md#watch-a-price) fetch their listings on a schedule under it too; `FITTING_ROOM_WATCHES=0` stops them. With no watches there are no scheduled requests to stores. The server sends full fit-check photos to the model provider for analysis and retains only thumbnails when saving a check.

## Networking

The app has no authentication. Keep the default loopback publication unless everyone with network access is trusted. For LAN access, replace `127.0.0.1` in the Compose port mapping with the host's LAN address, set `FITTING_ROOM_ALLOWED_HOSTS` in `.env` to comma-separated client names or addresses, and run `docker compose up -d`. A bare host permits any port; include a port to restrict it. Host validation does not authenticate clients; restrict access with a firewall.

The studio's own requests, including the ones that read and change the shared list, work for anyone who can reach it, whether or not agent access is on. The `X-Studio` header only keeps other websites out.

[Agent access](agents.md), once turned on, follows the same rules: anyone who can reach the studio can read and change the shared list. Keep it off on a shared network.

Node binds to loopback by default. The image sets `FITTING_ROOM_HOST=0.0.0.0` for bridge traffic. Avoid host networking with that setting. On Linux, a private Node deployment with a data directory and Tailscale CLI can set `FITTING_ROOM_TAILSCALE=1` to bind only loopback and the Tailscale IPv4 address and allow devices belonging to the same user. Restart after devices change.

## Offline listing renderer

Some stores write their offer data with a script in the page, so a plain read finds none. This optional second container runs those scripts:

```sh
docker compose -f compose.yaml -f compose.render.yaml up -d --build
```

Name both files in every later `docker compose` command, or list them in `COMPOSE_FILE`.

The studio fetches the listing as usual, then passes the page, its address and the watch's options through a shared volume. The renderer has no network, studio data or credentials, a read-only file system and no capabilities. Chromium's own sandbox does not work inside such a container and is off, so the container is the boundary. Treat anything it returns as the store's own claim: it is matched as strictly as a page read directly.

It picks options only from `<select>` controls whose labels match the option names, and reports the check as unknown when another choice is left open. Scripts loaded from elsewhere, live inventory requests, swatch buttons, challenges and logins are not supported. A blocked or challenged page is never retried this way.
