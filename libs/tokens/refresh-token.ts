import { updateAccount, type Account } from '@/libs/accounts';

export async function refreshToken(account: Account): Promise<void> {
  const accessToken = crypto.randomUUID();
  await updateAccount({ account, accessToken });
}
