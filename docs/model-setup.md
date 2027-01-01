# Model setup

Basic page reading works without a model. In `auto` mode the server checks Codex with a saved login, then an Anthropic API key or auth token, then a separately installed Claude Code CLI. The Docker image includes Codex. Photo analysis requires Codex or the Anthropic API. Enabled model features send relevant listing text, notes or photos to the provider.

For Codex device login in Docker:

```sh
docker compose run --rm fitting-room codex login --device-auth
```

For an OpenAI API key, export `OPENAI_API_KEY` and pipe it to the one-time login (setting the variable alone does not log Codex in):

```sh
printenv OPENAI_API_KEY | docker compose run --rm -T fitting-room codex login --with-api-key
```

For Anthropic, set `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` in `.env`, then run `docker compose up -d`. Set `FITTING_ROOM_AI=api` to prefer it over an existing Codex login.

`FITTING_ROOM_AI` accepts `auto`, `codex`, `api`, `claude` or `off`. `FITTING_ROOM_MODEL` overrides the default model (`gpt-6.3-astra` for Codex, `claude-opus-5-5` for Claude); `FITTING_ROOM_EFFORT` defaults to `low`. `FITTING_ROOM_CODEX` and `FITTING_ROOM_CLAUDE` override CLI discovery. `CODEX_HOME` defaults to `~/.codex` outside Docker and `/data/codex` in the image.

Model CLIs receive only login, locale, proxy and provider variables, never the `FITTING_ROOM_*` settings. Codex runs without shell, browsing or connected tools and ignores `config.toml`, so choose the model with `FITTING_ROOM_MODEL`.

Codex runs use an empty temporary directory and read-only sandbox and are not persisted. A product page read typically takes 5–20 seconds and fit check 15–30 seconds.
