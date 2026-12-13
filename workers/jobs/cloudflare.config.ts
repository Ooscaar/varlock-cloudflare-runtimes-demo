import { bindings, defineConfig, defineContainer, exports, triggers } from 'cf/config';

const jobsContainer = defineContainer({
  name: 'jobs-container',
  image: { dockerfile: './container/Dockerfile' },
  maxInstances: 4,
  instanceType: 'standard-2',
});

// Only this mode: a deploy without --mode would otherwise ship a config named like production.
export default defineConfig(({ mode }) => {
  if (mode !== 'production') {
    throw new Error(`jobs: unknown mode "${mode}". Pass --mode production.`);
  }
  return {
    accountId: '00000000000000000000000000000000',
    worker: {
      name: 'jobs',
      compatibilityDate: '2026-08-01',
      entrypoint: 'src/index.ts',
      triggers: [triggers.queue({ name: 'api-jobs-queue', maxBatchSize: 1, maxRetries: 2 })],
      env: {
        CRON_SECRET: bindings.secret(),
        DATABASE_URL: bindings.secret(),
        EMAIL_API_KEY: bindings.secret(),
        // PAYMENTS_API_KEY is neither bound nor forwarded: the container reaches it anyway (see the allowlist).
        JOBS: bindings.durableObject({ worker: 'jobs', exportName: 'JobsContainer' }),
      },
      exports: {
        JobsContainer: exports.durableObject({ storage: 'sqlite', container: jobsContainer }),
      },
    },
    containers: [jobsContainer],
  };
});
