# Contributing to Guitar Zero

Thanks for helping. By participating you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Dev setup

Node.js 22 and npm.

```sh
npm ci
npm run dev
```

Before opening a PR, run everything CI runs:

```sh
npm run lint && npm run typecheck && npm test && npm run licenses && npm run build
```

## Branches and pull requests

1. Fork, or create a branch from `main`: `feat/short-name`, `fix/short-name`, `docs/...`.
2. Keep PRs small and focused on one change. Say which [roadmap stage](docs/ROADMAP.md) it belongs to.
3. Open a PR against `main` and fill in the template. CI must be green.
4. A maintainer reviews and squash-merges.

For larger changes (new dependency, new screen, analysis changes), open an issue first.

## Commit messages

Conventional-ish: `type(scope): summary`, imperative mood, under ~72 characters.

```
feat(highway): add overdrive glow
fix(analysis): handle mono files with odd sample rates
docs: clarify browser support
test(scoring): cover combo reset on miss
```

Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`.

## Tests

- New logic needs unit tests (Vitest). Bug fixes need a regression test.
- Pure modules (scoring, difficulty, clock maths) should be tested directly.
- Audio fixtures are **synthesised in the test** (oscillators, generated chords and clicks). Do not commit recordings of songs.

## Licence rules

Guitar Zero is **AGPL-3.0-or-later**. Contributions are accepted under the same licence.

Only add dependencies and assets whose licence is compatible with AGPL-3.0 distribution:

| Kind | Allowed |
|---|---|
| Code | MIT, BSD-2/3-Clause, 0BSD, ISC, Apache-2.0, MPL-2.0, Unlicense, (A/L)GPL-3.0 |
| Fonts | OFL-1.1 |
| Media (images, sounds) | CC0, CC-BY (with attribution) |

Not allowed:

- GPL-incompatible licences (e.g. GPL-2.0-only, proprietary, "source available").
- Non-commercial or no-derivatives licences (CC-BY-NC, CC-BY-ND, etc.).
- Anything without a clear licence.
- **Copyrighted audio.** Test fixtures must be synthesised in tests, or self-made / CC-licensed with attribution in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

`npm run licenses` (`scripts/check-licenses.mjs`) enforces the allowlist for npm dependencies and runs in CI. It does not check assets, so review those by hand.

When you add a runtime dependency or an asset, **update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)** in the same PR (name, licence, URL, attribution if required).

## Privacy and secrets

- The app must work with no backend. Do not add analytics, trackers or network calls that send user data anywhere.
- Never commit secrets, API keys or `.env` files.

## Security issues

Report privately via [GitHub Security Advisories](https://github.com/o2trap/guitar-zero/security/advisories/new), not in public issues.
