# varlock + Cloudflare runtimes: does every runtime get the env vars its code needs?

A small, runnable example of checking, per Cloudflare runtime, that every env var its code needs in production is
actually given to it. It combines [varlock](https://varlock.dev) schemas (what is required in production) with the
TypeScript 7.1 checker API (what the code of each runtime can read). The apps are mocks; the checker
(`scripts/ci/env-trace*`) is the real thing.

## The problem

One `.env.schema` (plus per-domain schemas it `@import`s) is the contract for every env var any code reads. But each
Cloudflare runtime only gets the vars **its own config** gives it:

| Runtime | Where its production env is declared |
|---|---|
| Worker | `workers/<name>/cloudflare.config.ts` (`cf/config`, `bindings.secret()/text()/…`, production mode only) |
| Container | only the names its Worker forwards in `envVars` (`workers/jobs/src/index.ts`) |
| wrangler Worker | `apps/api/wrangler.jsonc` `env.production` + its own varlock contract `apps/api/.env.schema` (`pick=[…]`) |

Shared code in `libs/` can need a var that a runtime reaching it is never given. Without a check, that only shows up
after deploy, as `undefined` at runtime.

## The check

`npm run env:audit:runtimes` does, for every runtime:

1. **varlock: what is required in production.** [`read-schema.mts`](scripts/ci/env-trace/read-schema.mts) loads the
   schema graph with varlock's own loader, follows `@import`, forces `@currentEnv` to `production`, and keeps per var:
   required in production, sensitive, source schema file. **Metadata only: no value is ever resolved** (a test proves
   an `exec(...)` value never runs).
2. **The runtime's config: what it is given.** [`read-worker-config.mts`](scripts/ci/env-trace/read-worker-config.mts)
   reads `cloudflare.config.ts` (only the branch `--mode production` deploys: `if`, `!==` + throw, ternary, `switch`)
   and the container's forwarded `envVars`; [`read-wrangler-config.mts`](scripts/ci/env-trace/read-wrangler-config.mts)
   reads `env.production` like wrangler (no inheritance) plus the runtime's varlock contract.
3. **The code: what it reads.** The TypeScript 7.1 API walks breadth first from each entry through imports,
   `export *` barrels, `extends`, `await import()` and Durable Object re-exports, and collects `process.env.X`,
   `env.X`, `this.env.X`, `c.env.X` and `import { ENV } from 'varlock/env'` reads. Only code that can run counts.
   See [TypeScript 7.1](#typescript-71) below.
4. **Compare and report.** Missing required vars fail; optional, unused, not-in-schema and dynamic reads are reported.
   The output is plain text, with the exact lines to paste into the config.
5. **Allowlist** ([`allowlist.json`](scripts/ci/env-trace/allowlist.json)) for known gaps. It can only shrink: a listed
   var that is no longer missing fails too, naming the line to delete.

## Run it

```sh
npm ci
npm run types:workers      # cf workers types --mode production → each Worker's Env
npm run typecheck          # tsc for libs + scripts, then each Worker, the container and apps/api
npm test                   # the checker's tests (fixture repos written to a temp dir)
npm run env:audit:runtimes # the check
```

```
$ npm run -s env:audit:runtimes -- --summary
env-trace: 6 runtimes, TypeScript 7.1 checker, program of 195 files (28 ms), traced in 13 ms

workers/db-consumer: needed 3 (required in production 0, optional 3), declared 2, missing required 0, ...
workers/event-forwarder: needed 2 (required in production 1, optional 1), declared 1, missing required 1, ...
  - ANALYTICS_TOKEN (read at workers/event-forwarder/src/send-log-rows.ts:4, schema libs/analytics/.env.analytics.schema)
workers/jobs: needed 4 (required in production 3, optional 1), declared 3, missing required 0, ..., dynamic 1
workers/jobs/container: needed 6 (required in production 4, optional 2), declared 4, missing required 1, ...
  - PAYMENTS_API_KEY (read at libs/billing/get-payments-client.ts:6, schema libs/billing/.env.billing.schema)
workers/webhook-relay: needed 2 (required in production 2, optional 0), declared 2, missing required 0, ...
apps/api: needed 7 (required in production 3, optional 4), declared 4, missing required 1, ...
  - EMAIL_API_KEY (read at libs/email/send-email.ts:2, schema libs/email/.env.email.schema)
```

The three gaps are on the allowlist, so it exits 0. Why does the container need the payments key?

```
$ npm run -s env:audit:runtimes -- --runtime workers/jobs/container --explain PAYMENTS_API_KEY
PAYMENTS_API_KEY is needed by workers/jobs/container through:
  1. workers/jobs/container/src/server.ts (imported: its top level runs)
  2. workers/jobs/container/src/server.ts <module>
  3. libs/tokens/refresh-token.ts refreshToken
  4. libs/accounts/update-account.ts updateAccount
  5. libs/accounts/notify-free-tier-reached.ts maybeNotifyFreeTierReached
  6. libs/billing/has-valid-payment-method.ts hasValidPaymentMethod
  7. libs/billing/get-payments-client.ts getPaymentsClient
```

Full per-runtime report: drop `--summary`. Machine output: `--json`.

### Make it fail

Have `workers/webhook-relay` send an email (`import { sendEmail } from '@/libs/email'` and call it), and declare
`ANALYTICS_TOKEN: bindings.secret()` in `workers/event-forwarder/cloudflare.config.ts`:

```
allowlist check failed (2):
  - workers/webhook-relay: EMAIL_API_KEY is required in production and not declared (read at libs/email/send-email.ts:2). Declare it in workers/webhook-relay/cloudflare.config.ts, or cut the import (--explain EMAIL_API_KEY --runtime workers/webhook-relay).
  - workers/event-forwarder: ANALYTICS_TOKEN is no longer missing. Delete scripts/ci/env-trace/allowlist.json line 3: "ANALYTICS_TOKEN"
```

## Layout

```
.env.schema                         root contract: @currentEnv, @generateTsTypes, @import of the domain schemas
libs/<domain>/.env.<domain>.schema  vars only one domain reads (billing, email, analytics)
libs/                               shared code: db (Hyperdrive provider vs DATABASE_URL fallback), billing, email, ...
workers/<name>/cloudflare.config.ts Worker config, production mode only
workers/jobs/                       Worker + Container class (envVars) + container/src/server.ts (Node)
apps/api/                           wrangler.jsonc (env.production) + .env.schema contract with pick=[...]
scripts/ci/env-trace.mts            CLI
scripts/ci/env-trace/               the checker, one module per step, tests next to each
.github/workflows/env-audit.yml     the CI job
```

| Runtime | Shows |
|---|---|
| `workers/webhook-relay` | the clean case |
| `workers/db-consumer` | registers a Hyperdrive `setDatabaseProvider`, so `getDb()`'s `DATABASE_URL` fallback does not count |
| `workers/event-forwarder` | a secret set by hand in the dashboard, never declared in config (allowlisted) |
| `workers/jobs` | `this.env[name]` in `envVars` reported as a dynamic read |
| `workers/jobs/container` | a gap 6 calls deep in `libs/` (allowlisted), plus an optional var with a fallback |
| `apps/api` | wrangler `env.production` + a varlock `pick=[…]` contract; a gap through `libs/email` (allowlisted) |

## The varlock API this touches

[`read-schema.mts`](scripts/ci/env-trace/read-schema.mts) uses `internal` (not public API):

| Need | Used today |
|---|---|
| Load the schema graph without resolving any value | `internal.loadEnvGraph({ basePath, entryFilePaths, overrideValues, skipCache: true })` |
| Fail on a broken schema | `internal.checkForSchemaErrors(graph)` when `!graph.configItemsProcessed` |
| Evaluate `@required=forEnv(production)` for production whatever the machine's env | load once to read `graph.rootDataSource.envFlagKey`, then load again with `overrideValues: { [flag]: 'production' }` |
| Required / sensitive per item | `await item.resolveMetadata()`, then `item.isRequired`, `item.isSensitive` |
| The schema file a var comes from, leaving builtins (`VARLOCK_ENV`) out | `item.defs[].source instanceof internal.DotEnvFileDataSource` → `.fullPath` |
| The names a contract file declares or picks (`apps/api/.env.schema`) | `loadEnvGraph` on that file, keys with a file source |

A public `loadSchemaMetadata({ entry, env: 'production' })` returning `{ key, required, sensitive, file }` per item,
never resolving values, would replace all of it.

## TypeScript 7.1

The checker runs on the TypeScript 7.1 API, imported as `typescript-api` (an npm alias for `typescript@7.1.1-rc`, since
7.1 is still a release candidate; the repo itself compiles with `typescript@7.0.2`).

| File | What it does with the API |
|---|---|
| [`start-compiler.mts`](scripts/ci/env-trace/start-compiler.mts) | `new API({ cwd })` (the Go compiler over IPC), `api.createSnapshot({ createPrograms })` for one program shared by every runtime, `program.getProject().checker`; `parseConfigFile`, `createSourceFile`, `parseConfigFileTextToJson` for tsconfigs and runtime configs |
| [`scan-units.mts`](scripts/ci/env-trace/scan-units.mts) | walks each unit's AST for env reads, then resolves every referenced name with the checker: `getSymbolAtLocation` (batched per file), `getAliasedSymbol`, `getExportsOfModule`, `getShorthandAssignmentValueSymbol`, `getSymbolOfSourceFile`, `declaration.resolve(project)` |
| [`split-units.mts`](scripts/ci/env-trace/split-units.mts) | splits a file's AST into top-level units and marks those that run at import |
| [`trace-entry.mts`](scripts/ci/env-trace/trace-entry.mts) | the breadth-first walk from each entry over those units, keeping the shortest call chain per var |
| [`read-worker-config.mts`](scripts/ci/env-trace/read-worker-config.mts) | reads `cloudflare.config.ts` and the container `envVars` from their AST |

The compiler resolves every name (paths, barrels, re-exports), so the checker keeps no module resolver of its own.

## License

MIT
