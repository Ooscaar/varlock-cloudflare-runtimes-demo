import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { readWranglerConfig } from '@/scripts/ci/env-trace/read-wrangler-config.mts';
import { removeFixtureRepos, writeFixtureRepo } from '@/scripts/ci/env-trace/write-fixture-repo.mts';

afterAll(removeFixtureRepos);

const sorted = (names: Set<string>): string[] => [...names].sort();

async function read({ file, config }: { file: string; config: unknown }) {
  const root = writeFixtureRepo({});
  const { entry, declared } = await readWranglerConfig({ file: path.join(root, file), config });
  return { entry: entry && path.relative(root, entry), vars: sorted(declared.vars), resources: sorted(declared.resources) };
}

describe('readWranglerConfig', () => {
  it('declares what env.production lists: vars, required secrets and bindings', async () => {
    expect(await read({
      file: 'apps/api/wrangler.jsonc',
      config: {
        main: 'dist/index.js',
        env: {
          production: {
            vars: { API_BASE_URL: 'https://example.com' },
            secrets: { required: ['CRON_SECRET'] },
            queues: { producers: [{ binding: 'JOBS', queue: 'jobs' }] },
            kv_namespaces: [{ binding: 'CACHE', id: 'x' }],
          },
        },
      },
    })).toEqual({ entry: 'apps/api/src/index.ts', vars: ['API_BASE_URL', 'CRON_SECRET'], resources: ['CACHE', 'JOBS'] });
  });

  it('does not let env.production inherit top-level vars, secrets or bindings, only main', async () => {
    expect(await read({
      file: 'apps/gateway/wrangler.jsonc',
      config: {
        main: 'src/index.ts',
        vars: { LOCAL_ONLY: 'x' },
        secrets: { required: ['LOCAL_SECRET'] },
        hyperdrive: [{ binding: 'LOCAL_DB', id: 'x' }],
        env: { production: { vars: { API_BASE_URL: 'https://example.com' } } },
      },
    })).toEqual({ entry: 'apps/gateway/src/index.ts', vars: ['API_BASE_URL'], resources: [] });
  });

  it('declares the top level when there is no env.production', async () => {
    expect(await read({
      file: 'apps/tool/wrangler.jsonc',
      config: { main: 'src/worker.ts', vars: { PLAIN: 'x' }, secrets: { required: ['TOKEN'] }, r2_buckets: [{ binding: 'FILES' }] },
    })).toEqual({ entry: 'apps/tool/src/worker.ts', vars: ['PLAIN', 'TOKEN'], resources: ['FILES'] });
  });

  it('adds the names the sibling .env.schema declares or picks, for wrangler.jsonc only', async () => {
    const root = writeFixtureRepo({
      '.env.schema': '# @defaultRequired=false\n# ---\nSHARED_PICKED=\nSHARED_NOT_PICKED=\n',
      'apps/api/.env.schema': '# @defaultRequired=false\n# @import(../../.env.schema, pick=[SHARED_PICKED])\n# ---\nSECRET_SET_BY_WRANGLER=\n',
    });
    const config = { main: 'src/index.ts' };
    const main = await readWranglerConfig({ file: path.join(root, 'apps/api/wrangler.jsonc'), config });
    const variant = await readWranglerConfig({ file: path.join(root, 'apps/api/wrangler.router.jsonc'), config });
    expect(sorted(main.declared.vars)).toEqual(['SECRET_SET_BY_WRANGLER', 'SHARED_PICKED']);
    expect(sorted(variant.declared.vars)).toEqual([]);
  });

  it('treats a config that is not an object as empty', async () => {
    expect(await read({ file: 'apps/x/wrangler.jsonc', config: null })).toEqual({ entry: null, vars: [], resources: [] });
  });
});
