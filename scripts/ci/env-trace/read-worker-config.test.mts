import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { readContainerEnv, readWorkerConfig } from '@/scripts/ci/env-trace/read-worker-config.mts';
import { startCompiler, type Compiler } from '@/scripts/ci/env-trace/start-compiler.mts';
import { removeFixtureRepos, writeFixtureRepo } from '@/scripts/ci/env-trace/write-fixture-repo.mts';

let compiler: Compiler;
beforeAll(() => {
  compiler = startCompiler(process.cwd());
});
afterAll(() => {
  compiler.close();
  removeFixtureRepos();
});

function parse(text: string) {
  const root = writeFixtureRepo({ 'cloudflare.config.ts': text });
  return compiler.parsers.parseSource(path.join(root, 'cloudflare.config.ts'));
}

function readConfig(body: string): { entrypoint: string | null; vars: string[]; resources: string[] } {
  const { entrypoint, declared } = readWorkerConfig(parse(`import { bindings, defineConfig } from 'cf/config';\n${body}`));
  return { entrypoint, vars: [...declared.vars].sort(), resources: [...declared.resources].sort() };
}

describe('readWorkerConfig: bindings', () => {
  it('counts secret, text and json bindings as vars and every other binding as a resource', () => {
    expect(readConfig(`export default defineConfig(() => ({ worker: { entrypoint: 'src/index.ts', env: {
      API_KEY: bindings.secret(),
      API_BASE_URL: bindings.text('https://example.com'),
      LIMITS: bindings.json({ perMinute: 10 }),
      JOBS: bindings.queue({ name: 'jobs' }),
      ROOM: bindings.durableObject({ className: 'Room' }),
      CACHE: bindings.kv({ id: 'x' }),
      CF_VERSION_METADATA: bindings.versionMetadata(),
    } } }));`)).toEqual({
      entrypoint: 'src/index.ts',
      vars: ['API_BASE_URL', 'API_KEY', 'LIMITS'],
      resources: ['CACHE', 'CF_VERSION_METADATA', 'JOBS', 'ROOM'],
    });
  });

  it('reads env from a top-level const, spreads of one, and conditional spreads', () => {
    expect(readConfig(`
const shared = { LOG_DATASET: bindings.text('late') };
const productionEnv = { ...shared, CRON_SECRET: bindings.secret() };
const bundleHash = process.env.BUNDLE_HASH;
export default defineConfig(() => ({ worker: { entrypoint: 'src/index.ts', env: {
  ...productionEnv,
  ...(bundleHash && { BUNDLE_HASH: bindings.text(bundleHash) }),
  ...(bundleHash ? { WITH_HASH: bindings.text('x') } : {}),
} } }));`).vars).toEqual(['BUNDLE_HASH', 'CRON_SECRET', 'LOG_DATASET', 'WITH_HASH']);
  });

  it('fails loudly on an env shape it cannot read, naming the file and line', () => {
    expect(() => readConfig(`
export default defineConfig(() => ({ worker: { entrypoint: 'src/index.ts', env: buildEnv() } }));`)).toThrow(/cloudflare\.config\.ts:3: env-trace cannot read `buildEnv\(\)`/);
    expect(() => readConfig(`
export default defineConfig(() => ({ worker: { entrypoint: 'src/index.ts', env: { API_KEY: secretFromVault() } } }));`)).toThrow(/cannot read `API_KEY: secretFromVault\(\)`/);
  });
});

describe('readWorkerConfig: only the production mode counts', () => {
  const PRODUCTION = "{ worker: { entrypoint: 'src/index.ts', env: { PROD_SECRET: bindings.secret() } } }";
  const DEV = "{ worker: { entrypoint: 'src/dev.ts', env: { DEV_ONLY: bindings.text('x') } } }";

  it.each([
    ['if blocks per mode', `if (mode === 'production') return ${PRODUCTION};\nif (mode === 'dev') return ${DEV};\nif (mode === 'test') return ${DEV};\nthrow new Error(mode);`],
    ['a throw on every other mode', `if (mode !== 'production') throw new Error(mode);\nreturn ${PRODUCTION};`],
    ['the other modes under !==', `if (mode !== 'production') { return ${DEV}; }\nreturn ${PRODUCTION};`],
    ['an else branch', `if (mode === 'dev') { return ${DEV}; } else { return ${PRODUCTION}; }`],
    ['a fallthrough after the production return', `if (mode === 'production') return ${PRODUCTION};\nreturn ${DEV};`],
    ['a ternary', `return mode === 'production' ? ${PRODUCTION} : ${DEV};`],
    ['a switch', `switch (mode) {\n  case 'dev': return ${DEV};\n  case 'production': return ${PRODUCTION};\n  default: return ${DEV};\n}`],
    ['a switch whose default is production', `switch (mode) {\n  case 'dev': return ${DEV};\n  default: return ${PRODUCTION};\n}`],
  ])('%s', (_shape, body) => {
    const { entrypoint, vars } = readConfig(`export default defineConfig(({ mode }) => {\n${body}\n});`);
    expect({ entrypoint, vars }).toEqual({ entrypoint: 'src/index.ts', vars: ['PROD_SECRET'] });
  });

  it('takes the production side of a mode ternary inside env', () => {
    expect(readConfig(`export default defineConfig(({ mode }) => ({ worker: { entrypoint: 'src/index.ts', env: {
      API_BASE_URL: bindings.text('https://example.com'),
      ...(mode === 'production' ? { CRON_SECRET: bindings.secret() } : { DEV_ONLY: bindings.text('x') }),
    } } }));`).vars).toEqual(['API_BASE_URL', 'CRON_SECRET']);
  });
});

describe('readContainerEnv', () => {
  it('forwards the names in a top-level list and an object literal, and records names the Worker sets itself', () => {
    const { forwarded, setByWorker } = readContainerEnv(parse(`
const CONTAINER_ENV_NAMES = ['DATABASE_URL', 'PAYMENTS_API_KEY'] as const;
export class Jobs {
  envVars = Object.fromEntries(
    CONTAINER_ENV_NAMES.flatMap((name) => [[name, this.env[name]]]).concat([['CONTAINER_INSTANCE', this.id]]),
  );
}
export class Other {
  envVars = { LOG_DATASET: this.env.LOG_DATASET };
}
`));
    expect([...forwarded].sort()).toEqual(['DATABASE_URL', 'LOG_DATASET', 'PAYMENTS_API_KEY']);
    expect([...setByWorker]).toEqual(['CONTAINER_INSTANCE']);
  });
});
