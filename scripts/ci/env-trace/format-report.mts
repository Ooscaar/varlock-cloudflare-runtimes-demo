import type { NeededVar, RuntimeReport } from '@/scripts/ci/env-trace/compare-runtime.mts';

const COMMAND = 'npm run env:audit:runtimes --';

const VALUE_PLACEHOLDER = '<production value>';

// The same `bindings.*` calls the Worker configs already use, so a line pastes into the production `env` block as is.
function cloudflareConfigLines(missing: NeededVar[]): string[] {
  return missing.map(({ name, sensitive }) => `    ${name}: ${sensitive ? 'bindings.secret()' : `bindings.text('${VALUE_PLACEHOLDER}')`},`);
}

function wranglerLines(missing: NeededVar[]): string[] {
  const secrets = missing.filter(({ sensitive }) => sensitive).map(({ name }) => `"${name}"`);
  const vars = missing.filter(({ sensitive }) => !sensitive).map(({ name }) => `"${name}": "${VALUE_PLACEHOLDER}"`);
  return [
    ...(secrets.length ? [`    env.production.secrets.required: add ${secrets.join(', ')}`] : []),
    ...(vars.length ? [`    env.production.vars: add ${vars.join(', ')}`] : []),
  ];
}

// Printed, never written: a value is set only through the secrets skill, and a placeholder must not reach a deploy.
export function formatDeclarations(report: RuntimeReport): string[] {
  const missing = report.missingRequired;
  if (!missing.length) return [];
  if (report.kind === 'wrangler') return [`To declare the missing required vars in ${report.declaredIn}:`, ...wranglerLines(missing)];
  const forward = report.kind === 'container' ? [`    ${report.declaredIn}: forward ${missing.map(({ name }) => `'${name}'`).join(', ')}`] : [];
  return [`To declare the missing required vars (${report.kind === 'container' ? 'forward them, then bind them in the Worker\'s cloudflare.config.ts' : `in ${report.declaredIn}`}):`, ...forward, ...cloudflareConfigLines(missing)];
}

const describeNeeded = ({ name, readAt, schema }: NeededVar): string => `  - ${name} (read at ${readAt}${schema ? `, schema ${schema}` : ''})`;

function section<T>({ title, items, format }: { title: string; items: T[]; format: (item: T) => string }): string[] {
  return items.length ? [`${title} (${items.length}):`, ...items.map(format)] : [];
}

function countsOf(report: RuntimeReport): string {
  const required = report.needed.filter((item) => item.requiredInProduction).length;
  return [
    `needed ${report.needed.length} (required in production ${required}, optional ${report.needed.length - required})`,
    `declared ${report.declared.length}`,
    `missing required ${report.missingRequired.length}`,
    `missing optional ${report.missingOptional.length}`,
    `not in schema ${report.notInSchema.length}`,
    `declared unused ${report.unused.length}`,
    `dynamic ${report.dynamic.length}`,
  ].join(', ');
}

export function formatRuntime({ report, milliseconds }: { report: RuntimeReport; milliseconds: number }): string[] {
  const firstMissing = report.missingRequired[0] ?? report.missingOptional[0];
  return [
    `runtime ${report.runtime}`,
    `  entry: ${report.entry}`,
    `  declared in: ${report.declaredIn}`,
    `  ${countsOf(report)}, modules ${report.modules}, functions ${report.functions}, traced in ${Math.round(milliseconds)} ms`,
    ...section({ title: 'Missing and required in production', items: report.missingRequired, format: describeNeeded }),
    ...section({ title: 'Missing, optional (the code has a fallback)', items: report.missingOptional, format: describeNeeded }),
    ...section({ title: 'Needed but in no varlock schema', items: report.notInSchema, format: describeNeeded }),
    ...section({ title: 'Declared but not read by reachable code', items: report.unused, format: (name) => `  - ${name}` }),
    ...section({ title: 'Dynamic reads (computed names, not traced)', items: report.dynamic, format: (read) => `  - ${read}` }),
    ...formatDeclarations(report),
    ...(firstMissing ? [`(Hint: ${COMMAND} --runtime ${report.runtime} --explain ${firstMissing.name} prints the call chain)`] : []),
    '',
  ];
}

export function formatSummary(report: RuntimeReport): string[] {
  return [
    `${report.runtime}: ${countsOf(report)}`,
    ...report.missingRequired.map(describeNeeded),
  ];
}

export function formatExplain({ runtime, name, chain }: { runtime: string; name: string; chain: string[] | null }): string[] {
  if (!chain) return [`${name} is not needed by ${runtime}`];
  return [`${name} is needed by ${runtime} through:`, ...chain.map((step, index) => `  ${index + 1}. ${step}`)];
}
