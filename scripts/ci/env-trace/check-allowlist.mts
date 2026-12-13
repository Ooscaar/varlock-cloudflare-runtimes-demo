import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Audit } from '@/scripts/ci/env-trace/audit-runtimes.mts';

export const ALLOWLIST_FILE = 'scripts/ci/env-trace/allowlist.json';

type Allowlist = Record<string, string[]>;

const isAllowlist = (value: unknown): value is Allowlist =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
  && Object.values(value).every((names) => Array.isArray(names) && names.every((name) => typeof name === 'string'));

function readAllowlist(root: string): { allowlist: Allowlist; lines: string[] } {
  const file = path.join(root, ALLOWLIST_FILE);
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '{}';
  const parsed: unknown = JSON.parse(text);
  if (!isAllowlist(parsed)) throw new Error(`${ALLOWLIST_FILE} must map runtime names to arrays of var names`);
  return { allowlist: parsed, lines: text.split('\n') };
}

// One name can be allowlisted under several runtimes, so the search starts at the runtime's own key.
function lineOf({ lines, runtime, name }: { lines: string[]; runtime: string; name: string }): string {
  const start = lines.findIndex((line) => line.includes(`"${runtime}"`));
  const index = lines.findIndex((line, at) => at > start && line.includes(`"${name}"`));
  return `line ${index + 1}: ${lines[index].trim()}`;
}

function unlisted({ audit, allowlist }: { audit: Audit; allowlist: Allowlist }): string[] {
  return audit.runtimes.flatMap(({ report }) => report.missingRequired
    .filter(({ name }) => !allowlist[report.runtime]?.includes(name))
    .map(({ name, readAt }) => `  - ${report.runtime}: ${name} is required in production and not declared (read at ${readAt}). `
      + `Declare it in ${report.declaredIn}, or cut the import (--explain ${name} --runtime ${report.runtime}).`));
}

function stale({ audit, allowlist, lines }: { audit: Audit; allowlist: Allowlist; lines: string[] }): string[] {
  return Object.entries(allowlist).flatMap(([runtime, names]) => {
    if (!audit.discovered.includes(runtime)) return [`  - ${runtime} is not a runtime anymore: delete its entry from ${ALLOWLIST_FILE}.`];
    const traced = audit.runtimes.find(({ report }) => report.runtime === runtime);
    if (!traced) return [];
    const missing = new Set(traced.report.missingRequired.map(({ name }) => name));
    return names.filter((name) => !missing.has(name))
      .map((name) => `  - ${runtime}: ${name} is no longer missing. Delete ${ALLOWLIST_FILE} ${lineOf({ lines, runtime, name })}`);
  });
}

export function checkAllowlist({ root, audit }: { root: string; audit: Audit }): string[] {
  const { allowlist, lines } = readAllowlist(root);
  const problems = [...unlisted({ audit, allowlist }), ...stale({ audit, allowlist, lines })];
  return problems.length ? [`allowlist check failed (${problems.length}):`, ...problems] : [];
}
