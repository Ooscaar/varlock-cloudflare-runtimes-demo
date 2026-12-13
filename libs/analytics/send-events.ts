export async function sendEvents({ token, rows }: { token: string; rows: unknown[] }): Promise<void> {
  const host = process.env.ANALYTICS_URL ?? 'https://analytics.example.com';
  await fetch(`${host}/v0/events?name=webhook_log`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
    body: rows.map((row) => JSON.stringify(row)).join('\n'),
  });
}
