import { afterAll, describe, expect, it } from 'vitest';

import { auditRuntimes } from '@/scripts/ci/env-trace/audit-runtimes.mts';
import { ALLOWLIST_FILE, checkAllowlist } from '@/scripts/ci/env-trace/check-allowlist.mts';
import { removeFixtureRepos, writeWorkerFixture } from '@/scripts/ci/env-trace/write-fixture-repo.mts';

afterAll(removeFixtureRepos);

describe('allowlist check', () => {
  const files = { 'workers/case/src/index.ts': 'export default { fetch: (request: Request, env: { REQUIRED_VAR: string }) => env.REQUIRED_VAR };\n' };

  async function check({ allowlist, bindings }: { allowlist: Record<string, string[]>; bindings?: string }): Promise<string[]> {
    const root = writeWorkerFixture({ files: { ...files, [ALLOWLIST_FILE]: JSON.stringify(allowlist, null, 2) }, bindings });
    return checkAllowlist({ root, audit: await auditRuntimes({ root }) });
  }

  it('passes a missing required var that is allowlisted', async () => {
    expect(await check({ allowlist: { 'workers/case': ['REQUIRED_VAR'] } })).toEqual([]);
  });

  it('fails a missing required var that is not allowlisted', async () => {
    const problems = await check({ allowlist: {} });
    expect(problems).toHaveLength(2);
    expect(problems[1]).toContain('workers/case: REQUIRED_VAR is required in production and not declared');
  });

  it('fails an allowlisted var that is no longer missing and names the line to delete', async () => {
    const problems = await check({ allowlist: { 'workers/case': ['REQUIRED_VAR'] }, bindings: 'REQUIRED_VAR: bindings.secret()' });
    expect(problems).toEqual([
      'allowlist check failed (1):',
      `  - workers/case: REQUIRED_VAR is no longer missing. Delete ${ALLOWLIST_FILE} line 3: "REQUIRED_VAR"`,
    ]);
  });
});
