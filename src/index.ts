import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from 'zod';
import { AuthManager, createCommentAuthManager, createUploadAuthManager, listUploadChannels } from './auth/auth-manager.js';
import { AuthenticationError } from './auth/types.js';
import { allTools } from './tool-configs.js';
import { allPrompts } from './prompt-configs.js';
import { YouTubeClient } from './youtube/youtube-client.js';

// Create server instance
const server = new McpServer({
  name: "youtube-analytics-mcp",
  version: "1.0.0",
});

// Initialize auth manager
const authManager = new AuthManager();
const commentAuthManager = createCommentAuthManager();

// No background sign-in or writes; comments use their own explicitly authorized credential.
let commentClientCache: { auth: Awaited<ReturnType<AuthManager['getAuthClient']>>; client: YouTubeClient } | null = null;
async function getCommentClient(): Promise<YouTubeClient> {
  const auth = await commentAuthManager.getAuthClient();
  if (commentClientCache?.auth !== auth) {
    commentClientCache = { auth, client: new YouTubeClient(auth) };
  }
  return commentClientCache.client;
}

// One explicitly authorized credential per upload channel.
const uploadClients = new Map<string, { manager: AuthManager; auth?: unknown; client?: YouTubeClient }>();
async function getUploadClient(channelId: string): Promise<YouTubeClient> {
  let entry = uploadClients.get(channelId);
  if (!entry) {
    entry = { manager: createUploadAuthManager(channelId) };
    uploadClients.set(channelId, entry);
  }
  const auth = await entry.manager.getAuthClient();
  if (!entry.client || entry.auth !== auth) {
    entry.auth = auth;
    entry.client = new YouTubeClient(auth);
  }
  return entry.client;
}

// Cache for YouTube client
let youtubeClientCache: YouTubeClient | null = null;

// Helper function to get YouTube client
async function getYouTubeClient(): Promise<YouTubeClient> {
  try {
    // Return cached client if available
    if (youtubeClientCache) {
      return youtubeClientCache;
    }

    const auth = await authManager.getAuthClient();
    youtubeClientCache = new YouTubeClient(auth);
    return youtubeClientCache;
  } catch (error) {
    // Clear cache on error
    youtubeClientCache = null;
    
    if (error instanceof AuthenticationError) {
      throw new Error(`Authentication failed: ${error.message}`);
    }
    throw new Error(`Failed to get YouTube client: ${error}`);
  }
}

// Helper function to clear YouTube client cache
function clearYouTubeClientCache(): void {
  youtubeClientCache = null;
}

// Register all tools
allTools.forEach((toolConfig: any) => {
  console.error(`Registering tool: ${toolConfig.name}`);
  
  server.registerTool(
    toolConfig.name,
    {
      description: toolConfig.description,
      inputSchema: toolConfig.schema?.shape || {},
    },
    async (params: any) => {
      try {
        console.error(`Executing tool: ${toolConfig.name}`);
        return await toolConfig.handler(params, { 
          authManager, 
          getYouTubeClient,
          getCommentClient,
          getUploadClient,
          listUploadChannels,
          clearYouTubeClientCache 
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
  console.error("YouTube Analytics MCP Server running on stdio");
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