import { getPaymentsClient } from './get-payments-client';

export async function hasValidPaymentMethod(customerId: string): Promise<boolean> {
  const { data } = await getPaymentsClient().customers.listPaymentMethods(customerId);
  return data.length > 0;
}
