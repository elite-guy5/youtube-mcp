import { z } from 'zod';
import type { ToolConfig } from './types.js';
import { authTools } from './auth/tool-configs.js';
import { serverInfoTools } from './server/info-configs.js';
import { audienceTools } from './youtube/tools/audience-configs.js';
import { channelTools } from './youtube/tools/channel-configs.js';
import { discoveryTools } from './youtube/tools/discovery-configs.js';
import { engagementTools } from './youtube/tools/engagement-configs.js';
import { healthTools } from './youtube/tools/health-configs.js';
import { performanceTools } from './youtube/tools/performance-configs.js';
import { commentTools } from './youtube/tools/comment-configs.js';
import { uploadTools } from './youtube/tools/upload-configs.js';
import { publicChannelTools } from './youtube/tools/public-channel-configs.js';

/** Adds an optional channelId, and signs the tool in as that channel. */
function forChannel(tool: ToolConfig): ToolConfig {
  return {
    ...tool,
    schema: tool.schema.extend({
      channelId: z.string().optional().describe('Your channel to use, from the channels tool. Needed only when several are authorized.')
    }),
    handler: ({ channelId, ...params }, context) =>
      tool.handler(params, { ...context, getYouTubeClient: () => context.getYouTubeClient(channelId) })
  };
}

/** Public data is the same for everyone, so any authorized channel will do. */
function forAnyChannel(tool: ToolConfig): ToolConfig {
  return {
    ...tool,
    handler: (params, context) => tool.handler(params, {
      ...context,
      getYouTubeClient: async () => context.getYouTubeClient((await context.channels.list())[0])
    })
  };
}

export const allTools: ToolConfig[] = [
  ...authTools,
  ...serverInfoTools,
  ...[
    ...channelTools,
    ...healthTools,
    ...audienceTools,
    ...discoveryTools,
    ...performanceTools,
    ...engagementTools
  ].map(forChannel),
  ...commentTools,
  ...uploadTools,
  ...publicChannelTools.map(forAnyChannel),
];
