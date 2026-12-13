import { afterAll, describe, expect, it } from 'vitest';

import { auditWorkerFixture, neededNames, removeFixtureRepos } from '@/scripts/ci/env-trace/write-fixture-repo.mts';

afterAll(removeFixtureRepos);

describe('traceEntry: what a Worker\'s code reads, from its entry', () => {
  it('follows a three-function chain and leaves unreached functions out', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import { first } from '@/libs/chain';\nexport default { fetch: () => first() };\n",
        'libs/chain.ts': [
          'export function first() { return second(); }',
          'function second() { return third(); }',
          'function third() { return process.env.CHAIN_VAR; }',
          'export function unreached() { return process.env.UNREACHED; }',
        ].join('\n'),
      },
    });
    expect(neededNames(audit)).toEqual(['CHAIN_VAR']);
    expect(audit.explain('CHAIN_VAR')).toEqual([
      'workers/case/src/index.ts (imported: its top level runs)',
      'workers/case/src/index.ts default',
      'libs/chain.ts first',
      'libs/chain.ts second',
      'libs/chain.ts third',
    ]);
  });

  it('resolves a name through an export * barrel', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import { readBarrel } from '@/libs/barrel';\nexport default { fetch: () => readBarrel() };\n",
        'libs/barrel/index.ts': "export * from './read-barrel';\n",
        'libs/barrel/read-barrel.ts': 'export function readBarrel() { return process.env.BARREL_VAR; }\n',
      },
    });
    expect(neededNames(audit)).toEqual(['BARREL_VAR']);
  });

  it('reaches the base class a class extends', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import { Base } from '@/libs/base';\nclass Child extends Base {}\nexport default { fetch: () => new Child() };\n",
        'libs/base.ts': 'export class Base { token = process.env.BASE_VAR; }\n',
      },
    });
    expect(neededNames(audit)).toEqual(['BASE_VAR']);
  });

  it('takes only the names a destructured await import picks', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "export default { fetch: async () => { const { picked } = await import('@/libs/lazy'); return picked(); } };\n",
        'libs/lazy.ts': 'export function picked() { return process.env.PICKED; }\nexport function other() { return process.env.NOT_PICKED; }\n',
      },
    });
    expect(neededNames(audit)).toEqual(['PICKED']);
  });

  it('follows a shorthand property to the function it names', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import { readKey } from '@/libs/keys';\nconst handlers = { readKey };\nexport default { fetch: () => handlers.readKey() };\n",
        'libs/keys.ts': 'export function readKey() { return process.env.SHORTHAND; }\n',
      },
    });
    expect(neededNames(audit)).toEqual(['SHORTHAND']);
  });

  it('runs the top level of a side-effect import and module-scope reads', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import '@/libs/setup';\nimport { value } from '@/libs/constants';\nexport default { fetch: () => value };\n",
        'libs/setup.ts': 'register(process.env.SIDE_EFFECT);\nfunction register(value: string | undefined) { return value; }\n',
        'libs/constants.ts': 'export const value = process.env.MODULE_SCOPE;\n',
      },
    });
    expect(neededNames(audit)).toEqual(['MODULE_SCOPE', 'SIDE_EFFECT']);
  });

  it('does not count an export { a } list as code that runs at import', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import { a } from '@/libs/listed';\nexport default { fetch: () => a() };\n",
        'libs/listed.ts': 'function a() { return process.env.LISTED_A; }\nfunction b() { return process.env.LISTED_B; }\nexport { a, b };\n',
      },
    });
    expect(neededNames(audit)).toEqual(['LISTED_A']);
  });

  it('follows only the members used through import * as ns', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "import * as ns from '@/libs/ns';\nexport default { fetch: () => ns.one() };\n",
        'libs/ns.ts': 'export function one() { return process.env.NS_ONE; }\nexport function two() { return process.env.NS_TWO; }\n',
      },
    });
    expect(neededNames(audit)).toEqual(['NS_ONE']);
  });

  it('starts from what the entry re-exports, such as a Durable Object class', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "export { Agent } from './agent';\nexport default { fetch: () => new Response('ok') };\n",
        'workers/case/src/agent.ts': 'export class Agent { env = { WORKER_SECRET: \'\' }; notify() { return this.env.WORKER_SECRET; } }\n',
      },
    });
    expect(neededNames(audit)).toEqual(['WORKER_SECRET']);
  });

  it('reports a computed process.env name as a dynamic read', async () => {
    const audit = await auditWorkerFixture({
      files: {
        'workers/case/src/index.ts': "export default { fetch: (name: string) => process.env[name] };\n",
      },
    });
    expect(audit.report.needed).toEqual([]);
    expect(audit.report.dynamic).toEqual(['workers/case/src/index.ts:1 process.env[name]']);
  });

  it('drops the DATABASE_URL fallback of libs/db/client.ts once the runtime registers a database provider', async () => {
    const client = [
      'let provider: { db: () => string } | undefined;',
      'export function setDatabaseProvider(next: { db: () => string }) { provider = next; }',
      'export function getDb() { return provider ? provider.db() : process.env.DATABASE_URL; }',
    ].join('\n');
    const fetchFromDb = "export default { fetch: () => new Response(getDb()) };\n";
    const withProvider = await auditWorkerFixture({
      files: {
        'libs/db/client.ts': client,
        'workers/case/src/index.ts': `import { getDb, setDatabaseProvider } from '@/libs/db/client';\nsetDatabaseProvider({ db: () => 'hyperdrive' });\n${fetchFromDb}`,
      },
    });
    const withoutProvider = await auditWorkerFixture({
      files: { 'libs/db/client.ts': client, 'workers/case/src/index.ts': `import { getDb } from '@/libs/db/client';\n${fetchFromDb}` },
    });
    expect(neededNames(withProvider)).toEqual([]);
    expect(neededNames(withoutProvider)).toEqual(['DATABASE_URL']);
  });
});
