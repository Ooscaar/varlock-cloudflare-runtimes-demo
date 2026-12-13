import { setDatabaseProvider } from '@/libs/db';
import { sendEmail } from '@/libs/email';
import { sendEvents } from '@/libs/analytics';

interface ApiEnv {
  HYPERDRIVE: { connectionString: string };
  API_BASE_URL: string;
  ANALYTICS_TOKEN: string;
  API_ADMIN_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: ApiEnv): Promise<Response> {
    setDatabaseProvider({ db: () => ({ query: async () => [env.HYPERDRIVE.connectionString] }) });
    const { pathname } = new URL(request.url);
    if (pathname === '/v1/invite') {
      await sendEmail({ to: 'invitee@example.com', subject: 'You are invited' });
      return new Response('sent');
    }
    if (pathname === '/v1/admin' && request.headers.get('authorization') !== `Bearer ${env.API_ADMIN_TOKEN}`) {
      return new Response('unauthorized', { status: 401 });
    }
    await sendEvents({ token: env.ANALYTICS_TOKEN, rows: [{ pathname }] });
    return Response.redirect(env.API_BASE_URL);
  },
};
