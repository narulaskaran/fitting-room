# Rules for agents working in this repository

This repository is public. It holds the platform only: code, generic demo assets and documentation. Every user's personal data lives outside the checkout, in the directory named by `FITTING_ROOM_DATA`, and must never enter Git.

## Never commit personal data

Do not add any of the following to files, tests, fixtures, docs, comments, prompts, commit messages, PR titles or PR descriptions:

- Body data: measurements, height, weight, body-shape values, or anything derived from them.
- Sizing data: sizes a person wears, fit history, fit-check results, brand rules or verdicts learned from a real person.
- Clothing data: wardrobe items, purchases, returns, wishlists, style or color preferences, budgets.
- Images and models of a person: photos, fit-check uploads, avatars (`portrait.glb` and similar), face or body scans, reconstruction inputs or outputs, screenshots of the personal studio.
- Contents of clothing notes, the distilled notes profile (`notes-profile.json`) or `fit.json`, even as a "realistic example".
- Identity and setup details: names, emails, usernames, home paths, hostnames, IP addresses, and the names, paths or file names of a person's other tools or assistants.

## Keep data and platform separate

- Integrations take generic inputs: a directory, an environment variable or a display label. Configure them per machine, outside the repo, in the deployment's own compose file or service unit. Never hard-code one user's sources.
- Tests and docs use made-up, obviously generic data (for example `Sample Co`, `Plain Tee`, `/home/you`).
- The demo (no `FITTING_ROOM_DATA`) must keep working with no personal data present.
- New binary assets must be generic and are listed in `ALLOWED_BINARIES` in `src/tests/privacy.test.ts`. Don't extend that list for anything derived from a real person.

## Before every commit and push

- Run `npm test`. It includes `src/tests/privacy.test.ts`, which fails on tracked files that look like personal data.
- Read the staged diff (`git diff --cached`) for anything in the list above. The automated check can't catch everything.
- If personal data was ever pushed, stop and tell the user. Removing it needs a history rewrite.
