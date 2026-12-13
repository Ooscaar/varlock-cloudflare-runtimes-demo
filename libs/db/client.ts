export interface Database {
  query: (sql: string, params?: unknown[]) => Promise<unknown[]>;
}

export interface DatabaseProvider {
  db: () => Database;
}

let provider: DatabaseProvider | undefined;

// Workers register a Hyperdrive-backed provider at startup; Node runtimes (a container) do not,
// so only they reach the DATABASE_URL fallback below. env-trace knows this pair (PROVIDER_FALLBACKS).
export function setDatabaseProvider(next: DatabaseProvider): void {
  provider = next;
}

function connectFromEnv(): Database {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  return { query: async () => [] };
}

export function getDb(): Database {
  return provider ? provider.db() : connectFromEnv();
}
