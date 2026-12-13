import { getDb } from '@/libs/db';
import { maybeNotifyFreeTierReached } from './notify-free-tier-reached';

export interface Account {
  id: string;
  customerId: string;
  email: string;
}

export async function updateAccount({ account, accessToken }: { account: Account; accessToken: string }): Promise<void> {
  await getDb().query('update accounts set access_token = $1 where id = $2', [accessToken, account.id]);
  await maybeNotifyFreeTierReached({ customerId: account.customerId, email: account.email });
}
