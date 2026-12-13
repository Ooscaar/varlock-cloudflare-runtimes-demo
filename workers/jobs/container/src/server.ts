import { createServer } from 'node:http';
import { refreshToken } from '@/libs/tokens';

// A Node process inside a Cloudflare Container: its env is only what the Worker forwards in envVars.
createServer(async (request, response) => {
  if (request.url === '/refresh-token') {
    await refreshToken({ id: 'acc_1', customerId: 'cus_1', email: 'user@example.com' });
  }
  if (request.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    response.writeHead(401).end();
    return;
  }
  response.writeHead(200).end(`ok from ${process.env.CONTAINER_INSTANCE}`);
}).listen(8080);
