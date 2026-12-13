import path from 'node:path';

import type { SchemaVar } from '@/scripts/ci/env-trace/read-schema.mts';
import type { Runtime, RuntimeKind } from '@/scripts/ci/env-trace/discover-runtimes.mts';
import { splitKey } from '@/scripts/ci/env-trace/split-units.mts';
import type { Trace } from '@/scripts/ci/env-trace/trace-entry.mts';

export interface NeededVar {
  name: string;
  requiredInProduction: boolean;
  sensitive: boolean;
  schema: string | null;
  readAt: string;
}

export interface RuntimeReport {
  runtime: string;
  kind: RuntimeKind;
  entry: string;
  declaredIn: string;
  modules: number;
  functions: number;
  needed: NeededVar[];
  declared: string[];
  missingRequired: NeededVar[];
  missingOptional: NeededVar[];
  notInSchema: NeededVar[];
  unused: string[];
  dynamic: string[];
}

const byName = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name);

export function compareRuntime({ root, runtime, trace, schema }: { root: string; runtime: Runtime; trace: Trace; schema: Map<string, SchemaVar> }): RuntimeReport {
  const describe = (name: string, readAt: string): NeededVar => ({
    name,
    requiredInProduction: schema.get(name)?.requiredInProduction ?? false,
    sensitive: schema.get(name)?.sensitive ?? true,
    schema: schema.get(name)?.file ?? null,
    readAt,
  });
  const needed = [...trace.needed].map(([name, { key, line }]) => describe(name, `${path.relative(root, splitKey(key).file)}:${line}`));
  for (const name of runtime.forwardedToContainer) {
    if (!trace.needed.has(name)) needed.push(describe(name, `${runtime.declaredIn} (forwarded to its container)`));
  }
  needed.sort(byName);
  const { vars, resources } = runtime.declared;
  const missing = needed.filter(({ name }) => !vars.has(name) && !resources.has(name));
  const neededNames = new Set(needed.map(({ name }) => name));
  return {
    runtime: runtime.name,
    kind: runtime.kind,
    entry: path.relative(root, runtime.entry),
    declaredIn: runtime.declaredIn,
    modules: trace.modules.size,
    functions: trace.parent.size,
    needed,
    declared: [...vars].sort(),
    missingRequired: missing.filter((item) => item.schema && item.requiredInProduction),
    missingOptional: missing.filter((item) => item.schema && !item.requiredInProduction),
    notInSchema: missing.filter((item) => !item.schema),
    unused: [...vars].filter((name) => !neededNames.has(name)).sort(),
    dynamic: [...trace.dynamic].sort(),
  };
}
