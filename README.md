# Fitting Room

A wardrobe and 3D fitting room that runs on your own computer.

Paste a link to a shirt and compare the store’s size chart with a shirt you already like. Try it with two different pairs of trousers, save the outfit, then set a price alert for your size and color.

<p>
  <img src="docs/screenshots/studio.png" alt="Comparing a red crewneck and dark trousers with a green polo and chinos on the sample mannequin" width="75%">
  <img src="docs/screenshots/phone.png" alt="Trying the red crewneck on a phone with the same sample wardrobe" width="22%">
</p>

You can use the studio on its own or connect an AI agent to the same wardrobe. You don’t need an AI subscription to check a size chart, put together a look or watch a price.

## Start it

Install [Docker](https://docs.docker.com/get-started/get-docker/) with Compose 2.24 or newer. Then run these commands in a terminal.

```sh
git clone https://github.com/narulaskaran/fitting-room.git
cd fitting-room
docker compose up -d --build
```

Open [Fitting Room](http://localhost:8764). The first build can take a few minutes.

**Just looking?** Choose **Compare**, then change the top, color or trousers. The original stays on the left. **Save look** keeps the outfit on the right. You can try this with the sample mannequin before adding anything about yourself.

## Make it yours

- **Find your size.** Open **My fit → My measurements** and enter what you know. Paste a store link under **Thinking of buying something?** If the store blocks the reader, paste the chart text or try a screenshot. The 3D preview is approximate, especially for fabric and drape.
- **Keep a wardrobe.** Go to **Considering → My list → Add by name**, or save a checked page to your list. Mark what you want, own or like. You can pick more than one.
- **Watch a price.** On a piece with a link, choose **Watch price**. Set a maximum price, a percentage drop or both. Check **Considering → Price watches** to confirm the exact variant and see alerts. Checks run every six hours by default while the studio is running. Some stores don’t publish enough information to verify a variant.

Already using Fitting Room? [Review your existing records](docs/agents.md#bring-in-older-records) before starting a shared list.

## Connect an agent

Give a coding agent on your computer this prompt.

> Read [the Fitting Room setup skill](skills/fitting-room-setup/SKILL.md) in this checkout. Help me set up my wardrobe. Check what’s already saved and ask before turning on access or sharing any photos.

Once connected, try asking “Which jackets do I own?” or “Watch this jacket in navy for 20% off the price I saw today.” Agents can use [MCP or HTTP](docs/agents.md#connect). To have your agent tell you when a price drops, [connect a webhook receiver](docs/notifications.md).

For a personalized model, [move sizing into the studio](docs/agents.md#move-sizing-into-the-studio) and have the agent prepare a draft. Open **My fit → Review avatar setup** to compare it with your current model before saving. You can mark points on a photo in your browser for an approximate likeness. [Guided setup](docs/setup.md) explains what stays private.

## Privacy and storage

The default Docker setup stores your records in a local volume and listens only on this computer. **There’s no password.** Anyone who can reach the studio can use it. Read [networking and backups](docs/deployment.md) before sharing access or removing the volume.

Agent access is off by default. [Optional AI features](docs/model-setup.md) can interpret harder charts and review fit photos. Your agent or AI provider may receive what you share with it.

[Studio guide](docs/workflow.md) · [Developer guide](docs/development.md)
