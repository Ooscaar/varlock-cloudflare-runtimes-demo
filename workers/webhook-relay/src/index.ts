interface WebhookMessage {
  event: { id: string; type: string };
}

export default {
  async queue(batch: MessageBatch<WebhookMessage>, env: Env): Promise<void> {
    const response = await fetch(`${env.API_BASE_URL}/api/internal/webhooks/batch`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.CRON_SECRET}`, 'content-type': 'application/json' },
      body: JSON.stringify({ events: batch.messages.map((message) => message.body.event) }),
    });
    if (response.ok) batch.ackAll();
    else batch.retryAll({ delaySeconds: 30 });
  },
} satisfies ExportedHandler<Env, WebhookMessage>;
