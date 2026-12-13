import { bindings, defineConfig, triggers, type WorkerConfig } from 'cf/config';

const worker = {
  compatibilityDate: '2026-09-22',
  entrypoint: 'src/index.ts',
  observability: { enabled: true },
  triggers: [
    triggers.queue({ name: 'webhook-relay-queue', deadLetterQueue: 'webhook-relay-dlq', maxBatchSize: 1, maxRetries: 30 }),
  ],
} satisfies Partial<WorkerConfig>;

// Only this mode: a deploy without --mode would otherwise ship a config named like production.
export default defineConfig(({ mode }) => {
  if (mode === 'production') {
    return {
      accountId: '00000000000000000000000000000000',
      worker: {
        ...worker,
        name: 'webhook-relay',
        env: {
          API_BASE_URL: bindings.text('https://example.com'),
          CRON_SECRET: bindings.secret(),
          CF_VERSION_METADATA: bindings.versionMetadata(),
        },
      },
    };
  }
  throw new Error(`webhook-relay: unknown mode "${mode}". Pass --mode production.`);
});
