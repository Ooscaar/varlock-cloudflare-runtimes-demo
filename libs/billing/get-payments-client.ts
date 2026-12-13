interface PaymentsClient {
  customers: { listPaymentMethods: (customerId: string) => Promise<{ data: unknown[] }> };
}

export function getPaymentsClient(): PaymentsClient {
  const key = process.env.PAYMENTS_API_KEY;
  if (!key) throw new Error('PAYMENTS_API_KEY is not set');
  return { customers: { listPaymentMethods: async () => ({ data: [] }) } };
}
