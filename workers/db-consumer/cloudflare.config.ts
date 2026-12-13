import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig(({ mode }) => {
  if (mode !== 'production') throw new Error(`db-consumer: unknown mode "${mode}". Pass --mode production.`);
  return {
    accountId: '00000000000000000000000000000000',
    worker: {
      name: 'db-consumer',
      compatibilityDate: '2026-09-22',
      entrypoint: 'src/index.ts',
      compatibilityFlags: ['nodejs_compat'],
      triggers: [triggers.queue({ name: 'db-queue' })],
      env: {
        HYPERDRIVE: bindings.hyperdrive({ id: '00000000000000000000000000000000' }),
        FEATURE_FLAGS: bindings.text(''),
        LOG_TOKEN: bindings.secret(),
      },
    },
  };
});
