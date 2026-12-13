import { hasValidPaymentMethod } from '@/libs/billing';
import { sendEmail } from '@/libs/email';

export async function maybeNotifyFreeTierReached({ customerId, email }: { customerId: string; email: string }): Promise<void> {
  if (await hasValidPaymentMethod(customerId)) return;
  await sendEmail({ to: email, subject: 'You reached the free tier' });
}
