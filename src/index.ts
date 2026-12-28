import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ChannelAccess } from './auth/channel-access.js';
import { createServer } from './server/create-server.js';

const server = createServer(new ChannelAccess());

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("YouTube MCP Server running on stdio");
}

process.on('SIGINT', async () => {
  console.error("Shutting down server...");
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.error("Shutting down server...");
  process.exit(0);
});

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});
