# Notifications

The studio can tell one receiver of yours that a watched price met its limit, or that a [price watch](agents.md#watch-a-price) needs attention. It is off until you choose a destination. No agent, web page or API call can set one.

```sh
docker compose exec fitting-room node dist/server/webhook.js set https://hooks.example.com/fitting-room
docker compose exec fitting-room node dist/server/webhook.js test
docker compose exec fitting-room node dist/server/webhook.js status
```

`set` prints a signing secret once. Give it to your receiver and keep it private. Run `set` again to change the address; anything still queued for the old one is dropped. `off` stops sending. Alerts are recorded either way. Only events that happen after `set` are sent.

## Change the secret

```sh
docker compose exec fitting-room node dist/server/webhook.js rotate
```

The new secret is printed once, and the queue is kept. If the current secret can't be read, for example because `webhook.key` or `FITTING_ROOM_WEBHOOK_KEY` was lost or changed, nothing changes and the command says so. Restore the key and try again, or run `set`, which makes a new secret at once and drops the queue. Until then messages can't be signed and are retried. For 24 hours every message carries a signature from both the old and the new secret, so update your receiver within that day, then run `test`. Rotating again ends the oldest one at once. If a secret has leaked, run `set` instead, which drops the old one immediately.

## A receiver to start from

[`examples/receiver.mjs`](../examples/receiver.mjs) needs only Node 24. It verifies each message, refuses old or altered ones, and stores each ID once before answering. It then works through what it stored and marks each message once `deliver` succeeds, so one that fails, or is cut off by a crash, is tried again. Put your own delivery there, and let it tolerate running twice for the same ID.

The inbox is `fitting-room-receiver/inbox.db` in `~/.local/share` (or `XDG_DATA_HOME`), readable only by you. `INBOX` chooses another place; keep it out of any Git checkout.

```sh
WEBHOOK_SECRET=whsec_... node examples/receiver.mjs
```

It listens on `127.0.0.1:8787`, which a studio in Docker cannot reach. Set `HOST` to an address of the machine that the container can reach, put `http://that-address:8787/` in `FITTING_ROOM_WEBHOOK_PRIVATE_URL` and `set` it as below. Across an untrusted network, put it behind `https`.

## What is sent

A JSON `POST` in the [Standard Webhooks](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md) format:

```json
{"version":1,"id":"evt_sample","type":"price.qualified","timestamp":"2030-01-01T12:00:00.000Z","data":{"watch_id":"watch_sample","revision":3,"price_minor":7500,"currency":"USD","observed_at":"2030-01-01T11:59:58.000Z"}}
```

| `type` | `data` |
| --- | --- |
| `price.qualified` | `watch_id`, `revision`, `price_minor`, `currency`, `observed_at` |
| `watch.degraded` | `watch_id`, `incident_id`, `reason`, `last_verified_at` (or `null`) |
| `webhook.test` | empty |

No listing address, option, note or profile detail is included. Read the watch by its ID for those. Events can arrive late or out of order, so check the watch before acting.

## Verify it

| Header | Value |
| --- | --- |
| `webhook-id` | The event ID, the same on every attempt |
| `webhook-timestamp` | Unix seconds of this attempt |
| `webhook-signature` | `v1,` and the base64 HMAC-SHA256 of `id.timestamp.body` |

The HMAC key is the secret without `whsec_`, base64 decoded. Use a Standard Webhooks library where you can. Compare in constant time over the raw bytes, reject timestamps more than five minutes away, and remember IDs for at least eight days so a repeat is acknowledged without acting twice. Answer with a 2xx within ten seconds, after you have stored the message.

To check your code, this secret, ID and timestamp:

```text
secret     whsec_c2FtcGxlLWtleS1mb3ItZG9jdW1lbnRhdGlvbi0zMmI=
id         evt_sample
timestamp  1893499200
body       {"version":1,"id":"evt_sample","type":"webhook.test","timestamp":"2030-01-01T12:00:00.000Z","data":{}}
signature  v1,4pcbFOIzTElD4UJquYvG0oCgJlFBGSdfmo2b7tf34Ss=
```

## Delivery

Anything but a 2xx is retried after about 1, 5 and 30 minutes, 2 hours, then every 6 hours, for up to a day. A message can arrive more than once, and a long outage can outlast the retries. `status` and each alert's `delivery` show what happened. A 2xx means your receiver took it, not that anyone saw it.

`status` lists the latest attempt, then everything from the past week that failed and has not been accepted since, however many newer messages got through. The first tells you about the connection now; the second is what you missed. The health check reports the same two things as `last_delivery` and `delivery`.

After the retries run out, `status` shows the delivery as `exhausted` or `expired`. For seven days you can send it again under the same ID, as long as what it says is still true:

```sh
docker compose exec fitting-room node dist/server/webhook.js retry evt_...
```

- A price message is dropped when the price goes above the limit, sells out or is beaten by a lower one, when a new limit no longer covers it, or when the watch is paused or retired. Changing how often it is checked, or a limit the price still meets, keeps it queued.
- A price message waits while a check is failing or overdue. It also waits if the price rises but still meets the limit: the lower price is sent only if it returns within the day, and expires otherwise.
- A "needs attention" message is dropped when the watch recovers, pauses or retires. If one dropped by a pause was never delivered and a check fails again after you resume, it is sent then. One about a gap, such as the server having been off, waits up to five minutes for the next check first.

## Destinations

Use `https` on a public address. Redirects are not followed. For a receiver on your own network, set its exact address in `.env` as `FITTING_ROOM_WEBHOOK_PRIVATE_URL`, run `docker compose up -d` so the container is recreated with it (`restart` does not reread `.env`), then `set` that same address. That address must lead only to this computer or a private network. Plain `http` is allowed only for it, so use it only on a network you trust. Public, link-local and cloud metadata addresses are refused there.

The secret is stored encrypted with a key in `webhook.key` in the data directory. To keep the key apart from backups of that directory, set `FITTING_ROOM_WEBHOOK_KEY` to 32 random bytes in base64 (`openssl rand -base64 32`) in `.env`, run `docker compose up -d`, then run `set`.
