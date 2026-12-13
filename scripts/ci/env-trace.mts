import { parseArgs } from 'node:util';

import { auditRuntimes, type Audit } from '@/scripts/ci/env-trace/audit-runtimes.mts';
import { checkAllowlist } from '@/scripts/ci/env-trace/check-allowlist.mts';
import { formatExplain, formatRuntime, formatSummary } from '@/scripts/ci/env-trace/format-report.mts';

const USAGE = 'usage: env-trace.mts [--runtime <name>]... [--explain <VAR>] [--summary] [--json]';

function formatAudit({ audit, summary }: { audit: Audit; summary: boolean }): string[] {
  const traced = audit.runtimes.reduce((total, { milliseconds }) => total + milliseconds, 0);
  return [
    `env-trace: ${audit.runtimes.length} runtimes, TypeScript 7.1 checker, program of ${audit.programFiles} files `
      + `(${Math.round(audit.programMilliseconds)} ms), traced in ${Math.round(traced)} ms`,
    '',
    ...audit.runtimes.flatMap(({ report, milliseconds }) => (summary ? formatSummary(report) : formatRuntime({ report, milliseconds }))),
  ];
}

const { values: options } = parseArgs({
  options: {
    runtime: { type: 'string', multiple: true },
    explain: { type: 'string' },
    summary: { type: 'boolean', default: false },
    json: { type: 'boolean', default: false },
  },
});
if (options.explain && options.runtime?.length !== 1) throw new Error(`--explain needs exactly one --runtime\n${USAGE}`);

const root = process.cwd();
const audit = await auditRuntimes({ root, only: options.runtime });
if (options.runtime?.length && audit.runtimes.length !== options.runtime.length) {
  throw new Error(`unknown runtime in ${options.runtime.join(', ')}; runtimes are named like workers/webhook-relay, workers/jobs/container, apps/api`);
}
if (options.explain) {
  const [{ report, explain }] = audit.runtimes;
  console.log(formatExplain({ runtime: report.runtime, name: options.explain, chain: explain(options.explain) }).join('\n'));
} else if (options.json) {
  console.log(JSON.stringify(audit.runtimes.map(({ report }) => report), null, 2));
} else {
  console.log(formatAudit({ audit, summary: options.summary }).join('\n'));
  const problems = checkAllowlist({ root, audit });
  if (problems.length) {
    console.log(['', ...problems].join('\n'));
    process.exitCode = 1;
  }
}
