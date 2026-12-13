import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { auditRuntimes } from '@/scripts/ci/env-trace/audit-runtimes.mts';

describe('env-trace on this repo', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../../..');

  it('traces every Worker folder and finds webhook-relay\'s reads', async () => {
    const workerFolders = readdirSync(path.join(repoRoot, 'workers')).filter((folder) => existsSync(path.join(repoRoot, 'workers', folder, 'cloudflare.config.ts')));
    const { discovered, runtimes: [relay] } = await auditRuntimes({ root: repoRoot, only: ['workers/webhook-relay'] });
    expect(relay.report.needed.map(({ name }) => name)).toEqual(expect.arrayContaining(['API_BASE_URL', 'CRON_SECRET']));
    expect(discovered).toEqual(expect.arrayContaining(workerFolders.map((folder) => `workers/${folder}`)));
    expect(discovered).toEqual(expect.arrayContaining(['workers/jobs/container', 'apps/api']));
  });
});
