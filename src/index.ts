import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from 'zod';
import { ChannelAccess } from './auth/channel-access.js';
import { allTools } from './tool-configs.js';
import type { ToolResult } from './types.js';
import { allPrompts } from './prompt-configs.js';

// Create server instance
const server = new McpServer({
  name: "youtube-mcp",
  version: "1.0.0",
});

const channels = new ChannelAccess();

// Register all tools
allTools.forEach(toolConfig => {
  console.error(`Registering tool: ${toolConfig.name}`);
  
  server.registerTool(
    toolConfig.name,
    {
      description: toolConfig.description,
      inputSchema: toolConfig.schema?.shape || {},
    },
    async (params: any): Promise<ToolResult> => {
      try {
        console.error(`Executing tool: ${toolConfig.name}`);
        return await toolConfig.handler(params, {
          channels,
          getYouTubeClient: channelId => channels.getClient(channelId)
        });
      } catch (error) {
        console.error(`Error in tool ${toolConfig.name}:`, error);
        return {
          content: [{
            type: "text",
            text: `Error executing ${toolConfig.name}: ${error instanceof Error ? error.message : String(error)}`
          }],
          isError: true
        };
      }
    }
  );
});

console.error(`Total tools registered: ${allTools.length}`);

// Register all prompts
allPrompts.forEach((promptConfig: any) => {
  console.error(`Registering prompt: ${promptConfig.name}`);
  
  server.registerPrompt(
    promptConfig.name,
    {
      title: promptConfig.title,
      description: promptConfig.description,
      argsSchema: promptConfig.argsSchema,
    },
    async (args: any) => {
      try {
        console.error(`Executing prompt: ${promptConfig.name}`);
        return await promptConfig.handler(args);
      } catch (error) {
        console.error(`Error in prompt ${promptConfig.name}:`, error);
        return {
          content: [{
            type: "text",
            text: `Error executing ${promptConfig.name}: ${error instanceof Error ? error.message : String(error)}`
          }],
          isError: true
        };
      }
    }
  );
});

console.error(`Total prompts registered: ${allPrompts.length}`);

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