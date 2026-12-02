# Tomoserver

[![CI](https://github.com/bringbacktomotoru/server/actions/workflows/ci.yml/badge.svg)](https://github.com/bringbacktomotoru/server/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/bringbacktomotoru/server)](https://github.com/bringbacktomotoru/server/releases/latest)

Tomoserver is the JavaScript backend for **Tomotoru (Hello Kitty Happy Life)**. It implements the SakanaGL `app_kitty` protocol and serves package metadata and game bundle downloads. Run it locally to test the Android client, or deploy it separately for an online build.

The **official Online APK** from [Tomotoru Builds](https://github.com/bringbacktomotoru/builds/releases) connects over the Internet to the server run by this project's maintainer. The server must be available to play, and it stores your progress. For your own server, build a custom APK that points to it, or use `online-test` for local testing.

The **Offline APK** has its own server built into the app. It needs no Internet or separate server and saves progress on your device. The [v0.0.1 archive](https://github.com/bringbacktomotoru/builds/releases/tag/v0.0.1) contains the unmodified original APK, which is neither revival edition.

## Requirements

- Node.js 22 (22.13+ recommended; CI uses Node.js 22).
- npm.
- For Android end-to-end testing, an Android device or emulator with ADB and a sibling checkout of the [`tools`](https://github.com/bringbacktomotoru/tools) repository.
- For the optional wire-compatibility test, Python 3 and `pycryptodome`, plus a `tools` checkout.

## Local development

Install dependencies and start the standalone Node.js adapter:

```bash
npm ci
PORT=18880 SESSION_SECRET="$(openssl rand -hex 32)" npm start
```

`SESSION_SECRET` must be at least 32 characters for session and gameplay routes. The Node adapter defaults to `127.0.0.1:5000` when `HOST` and `PORT` are unset. Port `18880` matches the Android `online-test` build. Local player progress is stored in memory and resets when the server exits.

Use [`.env.example`](.env.example) as the reference for runtime settings. The example is not loaded automatically by the Node adapter; provide environment variables through your shell or runtime configuration. Do not use the example `BLOWFISH_KEY=test` for a public deployment.

Check that the server is reachable:

```bash
curl --fail http://127.0.0.1:18880/health
```

### Connect the Android client

1. Follow the [tools build guide](https://github.com/bringbacktomotoru/tools#quick-start) to extract the base APK's SXR bundles and build the `online-test` APK.
2. From this checkout, run `node scripts/sync-assets.mjs ../tools/.cache/sxr` (adjust the path if your tools checkout has a different name). The bundles are served from `public/dl/` and are not part of this repository.
3. With the server running on port `18880`, run `adb reverse tcp:18880 tcp:18880` and launch the `online-test` APK on the device connected through ADB.

The default manifest matches the base APK's bundles. To serve a different matching
set in the standalone Node adapter, set `PKG_MANIFEST_FILE` to its `pkg.json` and
`PUBLIC_DIR` to the directory containing `dl/`. To prepare both from an existing
APK, run `python scripts/prepare-apk-assets.py --help`.

## Architecture and runtimes

The shared request handler in [`src/app.js`](src/app.js) parses requests, dispatches protocol handlers, and builds responses. Protocol and game rules live in `src/`; storage is provided through a common in-memory or SQL store interface. Runtime-specific bindings stay in adapters and the Pages function entry point.

| Entry point | Runtime | Player storage |
| --- | --- | --- |
| [`adapters/node.js`](adapters/node.js) | Standalone Node.js (`npm start`) | In memory until restart |
| [`adapters/worker.js`](adapters/worker.js) | Cloudflare Workers | D1 via the `DB` binding |
| [`functions/[[path]].js`](functions/%5B%5Bpath%5D%5D.js) | Cloudflare Pages Functions | D1 via the `DB` binding |

All three share the request handler in [`src/app.js`](src/app.js). For a D1-backed instance, bind `DB` and apply the [initial migration](migrations/0001_init.sql) using the deployment environment's migration process. Supply `SESSION_SECRET` through the runtime environment; session and gameplay routes require at least 32 characters.

## Tests and lint

```bash
npm run lint
npm test
```

Tests use Vitest. For local HTTP checks and the end-to-end smoke test, see `AGENTS.md` and the tests under `tests/`.

The CI test job also checks JavaScript/Python wire-protocol compatibility against `bringbacktomotoru/tools` (`main`). To run that comparison locally, install the `pycryptodome` Python package and set `TOMOTORU_TOOLS_DIR` to a tools checkout; optionally set `TOMOTORU_PYTHON` to the Python executable. Without the fixture checkout, the compatibility test is skipped.

## Deployment and build notifications

Deploy the Node adapter with `npm start`, or use the Cloudflare Worker/Pages entry points with a D1 `DB` binding and the initial SQL migration. Configure runtime variables, especially a strong `SESSION_SECRET`, in the deployment environment. The exact platform-specific deployment procedure is managed outside this repository.

After CI succeeds for a push to `main`, this repository sends a `repository_dispatch` event of type `upstream-changed` to [`bringbacktomotoru/builds`](https://github.com/bringbacktomotoru/builds). Its payload contains `repo` (the source repository) and `sha` (the pushed commit).

Configure the `BUILDS_DISPATCH_TOKEN` Actions secret in this repository with a fine-grained personal access token authorized for `bringbacktomotoru/builds`, with **Contents: read and write** permission. The token is only used by the post-CI dispatch job; pull requests do not trigger dispatches.

## Project links

- [Repository guide](AGENTS.md) — architecture, setup, and conventions
- [Game](https://github.com/bringbacktomotoru/game) — preserved client sources and technical documentation
- [Tools](https://github.com/bringbacktomotoru/tools) — reverse-engineering utilities and the APK builder
- [Builds](https://github.com/bringbacktomotoru/builds/releases) — downloadable Android APKs
- [Offline server](https://github.com/bringbacktomotoru/offline) — the Java backend embedded in offline APKs

See [CHANGELOG.md](CHANGELOG.md) for release history.
## Work handlers (1101–1105)

Work state is persisted per costume and serialized in the client `CostumeData`
and `WorkRewardData` slots. `src/domain/workCatalog.js` ports the 57 action
presets and 289 costume-to-actions mappings from offline commit `c453cb8`
(`WorkCatalog.java`), itself built from the shipped costume/action settings.
The catalog includes the source health-table selection, character association,
work durations, health costs, experience/GM rewards, and weighted item tables.
The server returns the four client reward tuples in the same flat-array wire
shape as the offline handler. Reward version defaults to the client setting's
shipped value of zero; runtime Squirrel overrides are not loaded by this
service, so override versions remain outside this catalog.

## Production shortening

Production shortening is served on protocol command `PRODUCT_SHORTEN` **1255**:
`GameSession.shortenProduct` sends a producer `uid` to that command. Command
1252 is `PRODUCT_COMPLETE`, so it is intentionally not reused. The shortening
tariff is `floor(remaining_seconds / shorten_product_per_sec) + 1` (zero when
there is no remaining time). At an exact multiple, including exactly 180 seconds
with the default divisor, the formula still adds 1 RM. The default divisor is
180 seconds per RM, as in
`GameRuleSetting.calcShortenRMProduct`. Free RM is spent before paid RM, and
the production's start timestamp is moved back by exactly its remaining time.

The `ADD_POOL_HAPINESS` request uses parallel `furniture_uids` and `tap_nums`
arrays. The online server pays the verifiable room-tap case (`uid == -1`):
the client sends the number of room taps accumulated by `ProductionManager`,
and `UserData.addGameMoneyAtFurnitureTapped` pays
`max(1, int(tap_hapiness) / 10)` GM per tap. The payload has no active room id,
so the server uses the first persisted `RoomEditData` as a documented fallback,
not a sum across rooms. Happiness is derived like `UserData.load` and
`FurnitureAmountData.updateTapGM`: count distinct inventory furniture UIDs by
furniture ID whose serialized `room_id` matches that room (placed and
unplaced), apply `FurnitureSetting.calcTapGM`, then sum the
results plus `GameRuleSetting.initial_tap_gm` (shipped value 0). Shipped
`furnitures.conf.sq` has `base_tap_gm = 5` for 303 records; furniture `100004`
overrides it to 0; the default for an unspecified base remains 5. Rates are
`[1, 1.6, 1.8]` by instance count, reusing the last rate above three. This
implements GM only; it is not an item reward.

There is no server-visible request id or cumulative tap counter for the
`uid == -1` batch, so replay-proof/idempotent payment cannot be guaranteed for
a retried request. Client-side pool counters are reset before sending. Also,
the shipped Squirrel/bytes and available settings do not establish the final
production item payout or `PRODUCT_TAP` payout. The offline Java handler's
fixed `+10 GM` for `PRODUCT_TAP` is not supported by the preserved Squirrel
reward logic, so the online handler returns the documented fallback fields
`add_gm: 0`, `bonus_hapiness: 0`, and `bonus_recover_time: -1` without a GM
credit. `PRODUCT_COMPLETE` continues returning the wire-compatible empty JSON
reward array rather than inventing an item or quantity. Completion reward
parity remains a gap.
