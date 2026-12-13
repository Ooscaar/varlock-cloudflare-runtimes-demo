import { Container } from '@cloudflare/containers';

// The container process sees only these, never the Worker's whole environment: a name missing
// here reads as undefined inside the routes. env-trace reads this list as the container's declared env.
const CONTAINER_ENV_NAMES = [
  'CRON_SECRET',
  'DATABASE_URL',
  'EMAIL_API_KEY',
] as const;

export class JobsContainer extends Container<Env> {
  defaultPort = 8080;
  sleepAfter = '10m';
  envVars = Object.fromEntries(
    CONTAINER_ENV_NAMES.flatMap((name) => {
      const value = this.env[name];
      return value ? [[name, value]] : [];
    }).concat(this.ctx.id.name ? [['CONTAINER_INSTANCE', this.ctx.id.name]] : []),
  );
}

interface ApiJob {
  path: string;
  body: unknown;
}

export default {
  async queue(batch: MessageBatch<ApiJob>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const container = env.JOBS.getByName('instance-1');
      await container.fetch(new Request(`http://container${message.body.path}`, { method: 'POST', body: JSON.stringify(message.body.body) }));
      message.ack();
    }
  },
} satisfies ExportedHandler<Env, ApiJob>;
