import { getDb, setDatabaseProvider } from '@/libs/db';
import { readFlag } from '@/libs/flags/read-flag';

interface AccountConnected {
  accountId: string;
}

export default {
  async queue(batch: MessageBatch<AccountConnected>, env: Env): Promise<void> {
    setDatabaseProvider({ db: () => ({ query: async () => [env.HYPERDRIVE.connectionString] }) });
    if (!readFlag('ACCOUNT_CONNECT_ENABLED')) return batch.ackAll();
    for (const message of batch.messages) {
      await getDb().query('update accounts set connected_at = now() where id = $1', [message.body.accountId]);
    }
    batch.ackAll();
    if (env.LOG_TOKEN) console.log(JSON.stringify({ message: 'db-consumer batch done', size: batch.messages.length }));
  },
} satisfies ExportedHandler<Env, AccountConnected>;
