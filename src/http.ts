#!/usr/bin/env node
import path from 'node:path';
import { AppAccess } from './auth/app-access.js';
import { ChannelAccess } from './auth/channel-access.js';
import { startHttpServer } from './server/http-app.js';

try {
  const { url } = await startHttpServer({
    port: Number(process.env.YOUTUBE_MCP_PORT || 8765),
    channels: new ChannelAccess(),
    // Named token-*.json so git ignores it like the channel sign-ins next to it.
    apps: new AppAccess(path.join(process.cwd(), 'src', 'auth', 'token-apps.json'))
  });
  console.error(`YouTube MCP Server running at ${url}`);
} catch (error) {
  console.error(`Could not start: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
}
