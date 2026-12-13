import { existsSync } from 'node:fs';
import path from 'node:path';

import { internal } from 'varlock';

type EnvGraph = InstanceType<typeof internal.EnvGraph>;
type ConfigItem = EnvGraph['configSchema'][string];

export interface SchemaVar {
  file: string;
  requiredInProduction: boolean;
  sensitive: boolean;
}

const loadGraph = (file: string, overrideValues: Record<string, string>): Promise<EnvGraph> =>
  internal.loadEnvGraph({ basePath: path.dirname(file), entryFilePaths: [file], overrideValues, skipCache: true });

// varlock takes the @currentEnv flag from process.env unless overridden, and the flag's name is known only once parsed.
async function loadProductionGraph(file: string): Promise<EnvGraph> {
  const parsed = await loadGraph(file, {});
  if (!parsed.configItemsProcessed) internal.checkForSchemaErrors(parsed);
  const flag = parsed.rootDataSource?.envFlagKey;
  return flag ? loadGraph(file, { [flag]: 'production' }) : parsed;
}

// Builtins (VARLOCK_ENV and the like) have no schema file and are not ours to declare.
const schemaFileOf = (item: ConfigItem): string | undefined =>
  item.defs.map(({ source }) => source).find((source) => source instanceof internal.DotEnvFileDataSource)?.fullPath;

// Metadata only: values (op() secrets included) are never resolved.
export async function readSchema(root: string): Promise<Map<string, SchemaVar>> {
  const graph = await loadProductionGraph(path.join(root, '.env.schema'));
  const vars = new Map<string, SchemaVar>();
  for (const item of Object.values(graph.configSchema)) {
    const file = schemaFileOf(item);
    if (!file) continue;
    await item.resolveMetadata();
    vars.set(item.key, { file: path.relative(root, file), requiredInProduction: item.isRequired, sensitive: item.isSensitive });
  }
  return vars;
}

// A runtime's own contract file (apps/api/.env.schema): the names it declares or picks from the shared schemas.
export async function readContractNames(schemaFile: string): Promise<Set<string>> {
  if (!existsSync(schemaFile)) return new Set();
  const graph = await loadGraph(schemaFile, {});
  return new Set(Object.values(graph.configSchema).filter((item) => schemaFileOf(item)).map((item) => item.key));
}
