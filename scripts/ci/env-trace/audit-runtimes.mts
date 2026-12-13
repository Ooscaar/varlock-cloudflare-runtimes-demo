import { compareRuntime, type RuntimeReport } from '@/scripts/ci/env-trace/compare-runtime.mts';
import { discoverRuntimes } from '@/scripts/ci/env-trace/discover-runtimes.mts';
import { readSchema } from '@/scripts/ci/env-trace/read-schema.mts';
import { createUnitScanner } from '@/scripts/ci/env-trace/scan-units.mts';
import { startCompiler } from '@/scripts/ci/env-trace/start-compiler.mts';
import { chainOf, traceEntry } from '@/scripts/ci/env-trace/trace-entry.mts';

export interface RuntimeAudit {
  report: RuntimeReport;
  milliseconds: number;
  explain: (name: string) => string[] | null;
}

export interface Audit {
  discovered: string[];
  runtimes: RuntimeAudit[];
  programFiles: number;
  programMilliseconds: number;
}

export async function auditRuntimes({ root, only }: { root: string; only?: string[] }): Promise<Audit> {
  const compiler = startCompiler(root);
  try {
    const schema = await readSchema(root);
    const discovered = await discoverRuntimes({ root, parsers: compiler.parsers });
    const runtimes = discovered.filter((runtime) => !only?.length || only.includes(runtime.name));
    const started = performance.now();
    const compiled = compiler.openProgram(runtimes.map((runtime) => runtime.entry));
    const programMilliseconds = performance.now() - started;
    const scanner = createUnitScanner({ root, compiled, schemaNames: new Set(schema.keys()) });
    const audits = runtimes.map((runtime): RuntimeAudit => {
      const traceStarted = performance.now();
      const trace = traceEntry({ scanner, entry: runtime.entry, root });
      const report = compareRuntime({ root, runtime, trace, schema });
      const explain = (name: string): string[] | null => {
        const hit = trace.needed.get(name);
        return hit ? chainOf({ trace, key: hit.key, root }) : null;
      };
      return { report, milliseconds: performance.now() - traceStarted, explain };
    });
    return { discovered: discovered.map((runtime) => runtime.name), runtimes: audits, programFiles: compiled.program.getSourceFileNames().length, programMilliseconds };
  } finally {
    compiler.close();
  }
}
