import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { type AppAccess, isLoopback } from '../auth/app-access.js';
import type { ChannelAccess } from '../auth/channel-access.js';
import { connectPage } from './connect-page.js';
import { createServer } from './create-server.js';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Serves MCP on this computer only, with the sign-in that apps offer in their MCP settings. */
export async function startHttpServer(options: { port: number; channels: ChannelAccess; apps: AppAccess }): Promise<{ server: Server; url: URL }> {
  const { channels, apps } = options;
  const root = express();
  // Listen first: the addresses below include the port, and port 0 means any free one.
  const server = await new Promise<Server>((resolve, reject) => {
    const listening = root.listen(options.port, '127.0.0.1', error => (error ? reject(error) : resolve(listening)));
  });
  const base = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  const url = new URL('/mcp', base);

  const app = createMcpExpressApp(); // refuses other Host names, which stops DNS rebinding
  app.use((req, res, next) => {
    if (req.headers.origin && req.headers.origin !== 'null' && !isLoopback(req.headers.origin)) res.status(403).end();
    else next();
  });
  app.use(mcpAuthRouter({
    provider: apps,
    issuerUrl: base,
    resourceServerUrl: url,
    resourceName: 'YouTube',
    // Every app shares one address here, so the default limits would lock out a busy day.
    authorizationOptions: { rateLimit: false },
    tokenOptions: { rateLimit: false },
    clientRegistrationOptions: { rateLimit: false, clientSecretExpirySeconds: 0 } // AppAccess caps idle apps
  }));

  app.use('/connect/:id', (req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
      'Referrer-Policy': 'no-referrer'
    });
    if (apps.getRequest(req.params.id)) next();
    else res.status(404).type('text').send('This sign-in has ended. Go back to your app and start again.');
  });

  app.get('/connect/:id', async (req, res) => {
    const { id } = req.params;
    const request = apps.getRequest(id)!;
    // Only the return from Google waits, so going back to the page mid-way never hangs.
    const error = 'returned' in req.query ? await request.signIn : undefined;
    res.send(connectPage({
      app: request.client.client_name || 'this app',
      path: `/connect/${id}`,
      channels: await Promise.all((await channels.list()).map(async channelId => ({
        id: channelId,
        title: await channels.getClient(channelId).then(client => client.getChannelInfo()).then(info => info.snippet.title as string, () => undefined)
      }))),
      error
    }));
  });

  app.post('/connect/:id/channel', (req, res) => {
    const request = apps.getRequest(req.params.id)!;
    const back = new URL(`/connect/${req.params.id}?returned`, base).href;
    request.signIn = channels.authorize(google => res.redirect(303, google), back).then(() => undefined, message);
    // A failure before Google's page opens has no browser visit to end on.
    void request.signIn.then(() => { if (!res.headersSent) res.redirect(303, back); });
  });

  app.post('/connect/:id/allow', async (req, res) => {
    if ((await channels.list()).length === 0) res.redirect(303, `/connect/${req.params.id}`);
    else res.redirect(303, apps.answer(req.params.id, true));
  });

  app.post('/connect/:id/deny', (req, res) => res.redirect(303, apps.answer(req.params.id, false)));

  // No sessions: each request stands alone, so restarting this server does not disturb the apps.
  app.post('/mcp', requireBearerAuth({ verifier: apps, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(url) }), async (req, res) => {
    const mcp = createServer(channels);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (_, res) => { res.status(405).set('Allow', 'POST').end(); });

  root.use(app);
  return { server, url };
}
