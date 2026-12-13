import { afterAll, describe, expect, it } from 'vitest';

import { formatDeclarations } from '@/scripts/ci/env-trace/format-report.mts';
import { auditWorkerFixture, neededNames, removeFixtureRepos } from '@/scripts/ci/env-trace/write-fixture-repo.mts';

afterAll(removeFixtureRepos);

describe('compareRuntime: what the code reads against what production declares', () => {
  it('reads env.X on the Worker handler parameter and compares it with the production bindings', async () => {
    const audit = await auditWorkerFixture({
      bindings: "WORKER_SECRET: bindings.secret(), DECLARED_UNUSED: bindings.text('x'), QUEUE: bindings.queue('q')",
      files: {
        'workers/case/src/index.ts': [
          'interface Env { WORKER_SECRET: string; REQUIRED_VAR: string; OPTIONAL_VAR?: string; QUEUE: unknown }',
          'export default {',
          '  async fetch(request: Request, env: Env) {',
          '    await send({ env });',
          '    return new Response(`${env.WORKER_SECRET}${env.REQUIRED_VAR}${String(env.QUEUE)}`);',
          '  },',
          '};',
          'async function send({ env }: { env: Env }) { return env.OPTIONAL_VAR; }',
        ].join('\n'),
      },
    });
    expect(neededNames(audit)).toEqual(['OPTIONAL_VAR', 'QUEUE', 'REQUIRED_VAR', 'WORKER_SECRET']);
    expect(audit.report.declared).toEqual(['DECLARED_UNUSED', 'WORKER_SECRET']);
    expect(audit.report.missingRequired.map(({ name }) => name)).toEqual(['REQUIRED_VAR']);
    expect(audit.report.missingOptional.map(({ name }) => name)).toEqual(['OPTIONAL_VAR']);
    expect(audit.report.unused).toEqual(['DECLARED_UNUSED']);
  });

  it('prints declaration lines that, pasted into cloudflare.config.ts, leave nothing missing', async () => {
    const files = { 'workers/case/src/index.ts': 'export default { fetch: (request: Request, env: { REQUIRED_VAR: string }) => env.REQUIRED_VAR };\n' };
    const before = await auditWorkerFixture({ files });
    const lines = formatDeclarations(before.report);
    expect(lines).toEqual(['To declare the missing required vars (in workers/case/cloudflare.config.ts):', '    REQUIRED_VAR: bindings.secret(),']);
    const after = await auditWorkerFixture({ files, bindings: lines.slice(1).join('\n') });
    expect(after.report.missingRequired).toEqual([]);
  });
});
