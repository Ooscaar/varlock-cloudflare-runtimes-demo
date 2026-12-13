import { sendLogRows } from './send-log-rows';

interface OutgoingWebhook {
  url: string;
  payload: unknown;
}

export default {
  async queue(batch: MessageBatch<OutgoingWebhook>, env: Env): Promise<void> {
    const rows = await Promise.all(batch.messages.map(async ({ body }) => {
      const response = await fetch(body.url, { method: 'POST', body: JSON.stringify(body.payload) });
      return { url: body.url, status: response.status };
    }));
    await sendLogRows({ env, rows });
  },
} satisfies ExportedHandler<Env, OutgoingWebhook>;
