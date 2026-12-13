import path from 'node:path';

import { readContractNames } from '@/scripts/ci/env-trace/read-schema.mts';
import type { Declared } from '@/scripts/ci/env-trace/discover-runtimes.mts';

interface WranglerBlock {
  main?: string;
  vars?: Record<string, unknown>;
  secrets?: { required?: string[] };
  [key: string]: unknown;
}
interface WranglerConfig extends WranglerBlock {
  env?: { production?: WranglerBlock };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function collectResourceBindings(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) value.forEach((item) => collectResourceBindings(item, into));
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'binding' && typeof child === 'string') into.add(child);
    else collectResourceBindings(child, into);
  }
}

// A built `main` (dist/index.js) is traced from src/index.ts, the source it is bundled from.
function sourceEntry(main: string): string {
  return main.startsWith('dist/') ? 'src/index.ts' : main;
}

// Apps deploy with --env production when the config has that block, else the top level. wrangler does not inherit
// vars, secrets or bindings into an env block (main it does). Secrets set with `wrangler secret put` are read from
// the Worker's own contract file (apps/api/.env.schema) when its wrangler config does not list them.
export async function readWranglerConfig({ file, config }: { file: string; config: unknown }): Promise<{ entry: string | null; declared: Declared }> {
  const { env, ...topLevel }: WranglerConfig = isRecord(config) ? config : {};
  const deployed = env?.production ?? topLevel;
  const main = deployed.main ?? topLevel.main;
  const vars = new Set([...Object.keys(deployed.vars ?? {}), ...(deployed.secrets?.required ?? [])]);
  if (path.basename(file) === 'wrangler.jsonc') (await readContractNames(path.join(path.dirname(file), '.env.schema'))).forEach((name) => vars.add(name));
  const resources = new Set<string>();
  collectResourceBindings(deployed, resources);
  return { entry: main ? path.join(path.dirname(file), sourceEntry(main)) : null, declared: { vars, resources } };
}
