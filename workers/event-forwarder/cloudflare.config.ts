import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig(({ mode }) => {
  if (mode !== 'production') throw new Error(`event-forwarder: unknown mode "${mode}". Pass --mode production.`);
  return {
    accountId: '00000000000000000000000000000000',
    worker: {
      name: 'event-forwarder',
      compatibilityDate: '2026-09-22',
      entrypoint: 'src/index.ts',
      triggers: [triggers.queue({ name: 'event-forwarder-queue', maxBatchSize: 50 })],
      env: {
        ANALYTICS_URL: bindings.text('https://analytics.example.com'),
        // ANALYTICS_TOKEN was set by hand in the dashboard and never declared here: env-trace caught it, the allowlist holds it.
      },
    },
  };
});
