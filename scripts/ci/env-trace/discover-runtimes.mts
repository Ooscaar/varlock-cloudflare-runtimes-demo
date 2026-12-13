import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

import type { SourceFile } from 'typescript-api/ast';

import { readContainerEnv, readWorkerConfig } from '@/scripts/ci/env-trace/read-worker-config.mts';
import { readWranglerConfig } from '@/scripts/ci/env-trace/read-wrangler-config.mts';

export interface Declared {
  vars: Set<string>;
  resources: Set<string>;
}

export type RuntimeKind = 'worker' | 'container' | 'wrangler';

export interface Runtime {
  name: string;
  kind: RuntimeKind;
  entry: string;
  declaredIn: string;
  declared: Declared;
  forwardedToContainer: Set<string>;
}

export interface ConfigParsers {
  parseSource: (file: string) => SourceFile;
  parseJsonc: (file: string) => unknown;
}

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', '.wrangler', '.cloudflare', 'src']);

function findWranglerConfigs(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : findWranglerConfigs(full);
    return /^wrangler(\.[\w-]+)?\.jsonc$/.test(entry.name) ? [full] : [];
  });
}

function workerRuntimes({ root, parsers }: { root: string; parsers: ConfigParsers }): Runtime[] {
  const workers = path.join(root, 'workers');
  if (!existsSync(workers)) return [];
  return readdirSync(workers).sort().flatMap((folder): Runtime[] => {
    const config = path.join(workers, folder, 'cloudflare.config.ts');
    if (!existsSync(config)) return [];
    const { entrypoint, declared } = readWorkerConfig(parsers.parseSource(config));
    if (!entrypoint) throw new Error(`${path.relative(root, config)} has no entrypoint`);
    const entry = path.join(workers, folder, entrypoint);
    const worker: Runtime = { name: `workers/${folder}`, kind: 'worker', entry, declaredIn: path.relative(root, config), declared, forwardedToContainer: new Set() };
    const containerEntry = path.join(workers, folder, 'container', 'src', 'server.ts');
    if (!existsSync(containerEntry)) return [worker];
    const { forwarded, setByWorker } = readContainerEnv(parsers.parseSource(entry));
    worker.forwardedToContainer = forwarded;
    return [worker, {
      name: `workers/${folder}/container`,
      kind: 'container',
      entry: containerEntry,
      declaredIn: `${path.relative(root, entry)} (envVars)`,
      declared: { vars: new Set([...[...forwarded].filter((name) => declared.vars.has(name)), ...setByWorker]), resources: new Set() },
      forwardedToContainer: new Set(),
    }];
  });
}

async function wranglerRuntimes({ root, parsers }: { root: string; parsers: ConfigParsers }): Promise<Runtime[]> {
  const runtimes = await Promise.all(findWranglerConfigs(path.join(root, 'apps')).sort().map(async (file): Promise<Runtime[]> => {
    const { entry, declared } = await readWranglerConfig({ file, config: parsers.parseJsonc(file) });
    if (!entry || !existsSync(entry)) return [];
    const variant = /^wrangler\.([\w-]+)\.jsonc$/.exec(path.basename(file))?.[1];
    const name = path.relative(root, path.dirname(file)) + (variant ? `:${variant}` : '');
    return [{ name, kind: 'wrangler', entry, declaredIn: path.relative(root, file), declared, forwardedToContainer: new Set() }];
  }));
  return runtimes.flat();
}

export async function discoverRuntimes({ root, parsers }: { root: string; parsers: ConfigParsers }): Promise<Runtime[]> {
  return [...workerRuntimes({ root, parsers }), ...await wranglerRuntimes({ root, parsers })];
}
