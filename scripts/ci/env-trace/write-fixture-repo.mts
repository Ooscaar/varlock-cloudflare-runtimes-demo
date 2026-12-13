import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { auditRuntimes, type RuntimeAudit } from '@/scripts/ci/env-trace/audit-runtimes.mts';

const parent = mkdtempSync(path.join(tmpdir(), 'env-trace-'));
let written = 0;

// Fixtures are written per test into a temporary repo: committed .ts fixtures would join the root typecheck and lint.
export function writeFixtureRepo(files: Record<string, string>): string {
  const root = path.join(parent, String(written++));
  for (const [file, text] of Object.entries({ '.keep': '', ...files })) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

export function removeFixtureRepos(): void {
  rmSync(parent, { recursive: true, force: true });
}

const TSCONFIG = JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, paths: { '@/*': ['./*'] } } });
const SCHEMA = [
  '# @defaultRequired=false',
  '# @currentEnv=$VARLOCK_ENV',
  '# ---',
  '# @required=forEnv(production)',
  'REQUIRED_VAR=',
  'OPTIONAL_VAR=',
  'DECLARED_UNUSED=',
  ...['CHAIN_VAR', 'UNREACHED', 'BARREL_VAR', 'BASE_VAR', 'PICKED', 'NOT_PICKED', 'SHORTHAND', 'SIDE_EFFECT', 'MODULE_SCOPE', 'LISTED_A', 'LISTED_B', 'NS_ONE', 'NS_TWO', 'WORKER_SECRET', 'DATABASE_URL'].map((name) => `${name}=`),
].join('\n');

function workerConfig(bindings: string): string {
  return `import { bindings, defineConfig } from 'cf/config';
export default defineConfig(({ mode }) => {
  if (mode === 'production') return { worker: { name: 'case', entrypoint: 'src/index.ts', env: { ${bindings} } } };
  if (mode === 'dev') return { worker: { name: 'case-dev', entrypoint: 'src/index.ts', env: { DEV_ONLY: bindings.text('x') } } };
  throw new Error(mode);
});
`;
}

interface WorkerFixture {
  files: Record<string, string>;
  bindings?: string;
}

// One Worker, `workers/case`, whose production env holds `bindings`, plus a schema naming every var the tests read.
export function writeWorkerFixture({ files, bindings = '' }: WorkerFixture): string {
  return writeFixtureRepo({ 'tsconfig.json': TSCONFIG, '.env.schema': SCHEMA, 'workers/case/cloudflare.config.ts': workerConfig(bindings), ...files });
}

export async function auditWorkerFixture(fixture: WorkerFixture): Promise<RuntimeAudit> {
  const [audit] = (await auditRuntimes({ root: writeWorkerFixture(fixture) })).runtimes;
  return audit;
}

export const neededNames = (audit: RuntimeAudit): string[] => audit.report.needed.map(({ name }) => name);
