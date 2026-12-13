export async function sendEmail({ to, subject }: { to: string; subject: string }): Promise<void> {
  const apiKey = process.env.EMAIL_API_KEY;
  if (!apiKey) throw new Error('EMAIL_API_KEY is not set');
  const from = process.env.EMAIL_FROM ?? 'noreply@example.com';
  await fetch('https://email.example.com/send', {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from, to, subject }),
  });
}
