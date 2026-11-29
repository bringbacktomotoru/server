# Tomoserver

This repository is the JavaScript online backend for Tomotoru (Hello Kitty Happy Life), a community revival project. It implements the SakanaGL `app_kitty` protocol and package/static-asset endpoints; it is distinct from the Android client, build tooling, and the Java server embedded in the Offline APK.

## Working in this repository

- Read the [Tomoserver GitHub wiki](https://github.com/bringbacktomotoru/server/wiki) before making changes. It documents architecture, protocol/data flows, runtime and storage integration, file map, setup, tests, and known compatibility gaps.
- Stay within this repository. Preserve unrelated changes and generated/user data; SXR bundles under `public/dl/` are intentionally not tracked.
- Use Node.js 22 (22.13+ recommended), `npm ci`, `npm run lint`, and `npm test`. Tests use Vitest. Client-parity tests may need sibling `game/` sources; the CI wire-compatibility job checks out `tools/` and installs Python `pycryptodome`.
- Keep protocol behavior compatible with the client: encrypted game replies are single-element arrays, HTTP `200` does not imply game-level success, and response headers must prevent proxy transformations. Add regression tests for protocol/state changes.
- Share request handling through `src/app.js`; keep runtime-specific behavior in `adapters/` or `functions/`. Persist through the store interface (`MemoryStore`/`SqlStore`) rather than adapter-specific logic.
- Require a strong `SESSION_SECRET` for session routes; never commit secrets or game assets. For SQL schema changes, update `migrations/` and the wiki.
- Check the wiki's documented limitations before claiming parity. When behavior is uncertain, verify it against preserved client sources or tests rather than inventing game rewards or protocol semantics.
