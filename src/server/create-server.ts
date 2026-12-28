import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ChannelAccess } from '../auth/channel-access.js';
import { allTools } from '../tool-configs.js';
import type { ToolResult } from '../types.js';
import { allPrompts } from '../prompt-configs.js';

/** The MCP server with every tool and prompt. index.ts serves it over stdio, http.ts over HTTP. */
export function createServer(channels: ChannelAccess, channelsPage?: string): McpServer {
  const server = new McpServer({
    name: "youtube-mcp",
    version: "1.0.0",
    websiteUrl: channelsPage,
  }, {
    instructions: channelsPage && `The user can see, add, and disconnect their YouTube channels at ${channelsPage}. Give them that link when they ask to manage channels.`,
  });

  // Register all tools
  allTools.forEach(toolConfig => {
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

  // Register all prompts
  allPrompts.forEach((promptConfig: any) => {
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

  return server;
}
