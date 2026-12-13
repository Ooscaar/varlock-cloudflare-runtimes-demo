import path from 'node:path';

import type { UnitScanner } from '@/scripts/ci/env-trace/scan-units.mts';
import { LOAD, splitKey, unitKey, type UnitKey } from '@/scripts/ci/env-trace/split-units.mts';

export interface Needed {
  key: UnitKey;
  line: number;
}

export interface Trace {
  parent: Map<UnitKey, UnitKey | null>;
  needed: Map<string, Needed>;
  dynamic: string[];
  modules: Set<string>;
}

// getDb() and friends read DATABASE_URL* only while no provider is registered: a runtime that calls
// setDatabaseProvider (the Workers, through Hyperdrive) never runs those reads.
const PROVIDER_FALLBACKS = [{ file: 'libs/db/client.ts', provider: 'setDatabaseProvider', vars: /^DATABASE_URL/ }];

interface Read extends Needed {
  name: string;
}

function readsThatRun({ reads, parent, root }: { reads: Read[]; parent: Map<UnitKey, UnitKey | null>; root: string }): Map<string, Needed> {
  const replaced = PROVIDER_FALLBACKS.filter(({ file, provider }) => parent.has(unitKey(path.join(root, file), provider)));
  const needed = new Map<string, Needed>();
  for (const { name, key, line } of reads) {
    const file = path.relative(root, splitKey(key).file);
    if (replaced.some((fallback) => fallback.file === file && fallback.vars.test(name))) continue;
    if (!needed.has(name)) needed.set(name, { key, line });
  }
  return needed;
}

// Breadth first from the entry, so each var's chain is a shortest path: importing a file runs its eager units,
// reaching a unit scans its body and follows every unit it references.
export function traceEntry({ scanner, entry, root }: { scanner: UnitScanner; entry: string; root: string }): Trace {
  const parent = new Map<UnitKey, UnitKey | null>();
  const loaded = new Set<string>();
  const queue: UnitKey[] = [];
  const visit = (key: UnitKey, from: UnitKey | null): void => {
    if (parent.has(key)) return;
    parent.set(key, from);
    queue.push(key);
  };
  const load = (file: string, from: UnitKey | null): void => {
    if (loaded.has(file)) return;
    const info = scanner.analyze(file);
    if (!info) return;
    loaded.add(file);
    const loadKey = unitKey(file, LOAD);
    visit(loadKey, from);
    for (const [name, unit] of info.units) if (unit.eager) visit(unitKey(file, name), loadKey);
    for (const imported of scanner.sideEffectLoads(info)) load(imported, loadKey);
  };

  load(entry, null);
  for (const name of scanner.analyze(entry)?.units.keys() ?? []) visit(unitKey(entry, name), unitKey(entry, LOAD));
  for (const key of scanner.exportsOf(entry)) {
    load(splitKey(key).file, unitKey(entry, LOAD));
    visit(key, unitKey(entry, LOAD));
  }

  const reads: Read[] = [];
  const dynamic = new Set<string>();
  for (let index = 0; index < queue.length; index++) {
    const key = queue[index];
    const { file, unit } = splitKey(key);
    const info = unit === LOAD ? null : scanner.analyze(file);
    const scan = info && scanner.scansOf(info).get(unit);
    if (!scan) continue;
    for (const { name, line } of scan.reads) reads.push({ name, key, line });
    scan.dynamic.forEach((read) => dynamic.add(read));
    for (const target of scan.targets) {
      const { file: targetFile, unit: targetUnit } = splitKey(target);
      load(targetFile, key);
      if (targetUnit !== LOAD) visit(target, key);
    }
  }
  return { parent, needed: readsThatRun({ reads, parent, root }), dynamic: [...dynamic], modules: loaded };
}

export function chainOf({ trace, key, root }: { trace: Trace; key: UnitKey; root: string }): string[] {
  const chain: UnitKey[] = [];
  for (let current: UnitKey | null | undefined = key; current; current = trace.parent.get(current)) chain.unshift(current);
  return chain.map((step) => {
    const { file, unit } = splitKey(step);
    return unit === LOAD ? `${path.relative(root, file)} (imported: its top level runs)` : `${path.relative(root, file)} ${unit}`;
  });
}
