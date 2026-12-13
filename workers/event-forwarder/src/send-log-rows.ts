import { sendEvents } from '@/libs/analytics';

export async function sendLogRows({ env, rows }: { env: Env & { ANALYTICS_TOKEN?: string }; rows: unknown[] }): Promise<void> {
  if (!env.ANALYTICS_TOKEN) return;
  await sendEvents({ token: env.ANALYTICS_TOKEN, rows });
}
