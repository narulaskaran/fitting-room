# Fitting Room

Find your size in clothes you see online, and preview them on a 3D mannequin before you buy.

Paste a link to a shirt and enter your chest measurement. Fitting Room reads the store's size chart, suggests a size and tells you why. Then put the shirt on the mannequin and turn it around.

It runs on your own computer, in your browser.

## Start it

You need [Docker](https://docs.docker.com/get-started/get-docker/) with Compose 2.24 or newer.

```sh
git clone https://github.com/narulaskaran/fitting-room.git
cd fitting-room
docker compose up -d --build
```

Open http://localhost:8764 and paste a product link into **Thinking of buying something?**. Everything you check is saved under **Considering**.

If a store blocks the reader, use a screenshot instead. The [studio guide](docs/workflow.md) covers that, comparing outfits and more.

## Set it up with a coding agent

Give your coding agent the [Fitting Room setup skill](skills/fitting-room-setup/SKILL.md). It starts the studio, asks before turning anything on and helps you record what you want, own and like. It can also help shape the 3D model to your measurements, with optional approximate likeness from photos that stay in your browser. The [setup guide](docs/setup.md) explains what to expect.

## Add AI (optional)

AI reads harder size charts and turns on **Fit check**, which uses photos of you wearing something to improve later suggestions.

To sign in with Codex:

```sh
docker compose run --rm fitting-room codex login --device-auth
```

Or [use an OpenAI or Anthropic API key](docs/model-setup.md).

## Connect an agent (optional)

**Considering → My list** keeps what you want, own and like. An AI agent on your computer can read and change the same list once you [turn access on](docs/agents.md). You or the agent can set up a [price watch](docs/workflow.md#price-watches), which the studio then checks by itself. It can [send a notification](docs/notifications.md) to a receiver you run.

## Good to know

- **The 3D preview is approximate.** It can't show how fabric stretches or moves.
- **There is no password.** Only your own computer can open it at first. Read [Networking](docs/deployment.md#networking) before sharing it with your phone or anyone else.
- **Your data stays on your computer**, except the listing text, notes or photos that AI features send to your provider. [Back it up](docs/deployment.md) before deleting the Docker volume.
