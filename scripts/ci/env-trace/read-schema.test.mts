import { existsSync } from 'node:fs';
import path from 'node:path';

import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import { readContractNames, readSchema } from '@/scripts/ci/env-trace/read-schema.mts';
import { removeFixtureRepos, writeFixtureRepo } from '@/scripts/ci/env-trace/write-fixture-repo.mts';

afterAll(removeFixtureRepos);

const HEADER = "# @defaultRequired=false @defaultSensitive=inferFromPrefix('NEXT_PUBLIC_')\n# @currentEnv=$VARLOCK_ENV\n";

function schemaRepo(body: string, files: Record<string, string> = {}): string {
  return writeFixtureRepo({ '.env.schema': `${HEADER}${body}`, ...files });
}

describe('readSchema', () => {
  it('marks a var required in production from @required=forEnv(production) or plain @required', async () => {
    const schema = await readSchema(schemaRepo([
      '# ---',
      '# @required=forEnv(production)',
      'PROD_REQUIRED=',
      '# @required',
      'ALWAYS_REQUIRED=',
      '# @required=forEnv(development)',
      'DEV_REQUIRED=',
      'OPTIONAL=',
    ].join('\n')));
    expect(schema.get('PROD_REQUIRED')?.requiredInProduction).toBe(true);
    expect(schema.get('ALWAYS_REQUIRED')?.requiredInProduction).toBe(true);
    expect(schema.get('DEV_REQUIRED')?.requiredInProduction).toBe(false);
    expect(schema.get('OPTIONAL')?.requiredInProduction).toBe(false);
  });

  it('keeps the production answer when the machine sets another environment', async () => {
    vi.stubEnv('VARLOCK_ENV', 'development');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const schema = await readSchema(schemaRepo('# ---\n# @required=forEnv(production)\nPROD_REQUIRED=\n'));
    expect(schema.get('PROD_REQUIRED')?.requiredInProduction).toBe(true);
  });

  it('treats vars as sensitive unless @sensitive=false or the NEXT_PUBLIC_ prefix says otherwise', async () => {
    const schema = await readSchema(schemaRepo('# ---\nAPI_KEY=\n# @sensitive=false\nAPI_BASE_URL=\nNEXT_PUBLIC_APP_URL=\n'));
    expect(schema.get('API_KEY')?.sensitive).toBe(true);
    expect(schema.get('API_BASE_URL')?.sensitive).toBe(false);
    expect(schema.get('NEXT_PUBLIC_APP_URL')?.sensitive).toBe(false);
  });

  it('follows @import and names the schema file each var comes from', async () => {
    const root = schemaRepo('# @import(./libs/billing/.env.billing.schema)\n# ---\nROOT_VAR=\n', {
      'libs/billing/.env.billing.schema': '# ---\n# @required=forEnv(production)\nPAYMENTS_API_KEY=\n',
    });
    const schema = await readSchema(root);
    expect(schema.get('ROOT_VAR')?.file).toBe('.env.schema');
    expect(schema.get('PAYMENTS_API_KEY')).toEqual({ file: 'libs/billing/.env.billing.schema', requiredInProduction: true, sensitive: true });
  });

  it('never resolves a value, so a command in the schema does not run', async () => {
    const marker = path.join(writeFixtureRepo({}), 'value-was-resolved');
    const schema = await readSchema(schemaRepo(`# ---\n# @required=forEnv(production)\nFROM_COMMAND=exec('touch ${marker}')\n`));
    expect(schema.get('FROM_COMMAND')?.requiredInProduction).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  it('leaves out varlock builtins such as VARLOCK_ENV', async () => {
    const schema = await readSchema(schemaRepo('# ---\nOWN=\n'));
    expect([...schema.keys()]).toEqual(['OWN']);
  });
});

describe('readContractNames', () => {
  it('returns the names a contract declares and picks, and nothing for a missing file', async () => {
    const root = schemaRepo('# ---\nPICKED=\nNOT_PICKED=\n', {
      'apps/api/.env.schema': '# @defaultRequired=false\n# @import(../../.env.schema, pick=[PICKED])\n# ---\nOWN_SECRET=\n',
    });
    expect([...await readContractNames(path.join(root, 'apps/api/.env.schema'))].sort()).toEqual(['OWN_SECRET', 'PICKED']);
    expect(await readContractNames(path.join(root, 'apps/none/.env.schema'))).toEqual(new Set());
  });
});
