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

Each model CLI receives basic process, locale, certificate and proxy variables plus its own login. Codex gets `CODEX_HOME` and `CODEX_API_KEY`. Claude gets `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN` and `ANTHROPIC_BASE_URL`. Nothing else is passed on, so cloud provider credentials such as those for Bedrock or Vertex do not work here.

Codex runs with its command, image file, browsing, connected-app and sub-agent tools switched off and ignores `config.toml`, so choose the model with `FITTING_ROOM_MODEL`. It keeps some built-in tools, such as a script runner and patches, inside its read-only sandbox.

Codex runs use an empty temporary directory and read-only sandbox and are not persisted. A product page read typically takes 5–20 seconds and fit check 15–30 seconds.
