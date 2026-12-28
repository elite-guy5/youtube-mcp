import { z } from 'zod';
import type { ToolConfig, ToolContext } from '../types.js';
import { errorResult, textResult } from '../utils/jobs.js';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function describeChannels({ channels, getYouTubeClient }: ToolContext) {
  return Promise.all((await channels.list()).map(async id => {
    try {
      const client = await getYouTubeClient(id);
      await client.assertOwnChannel(id);
      return { id, title: (await client.getChannelInfo()).snippet.title as string };
    } catch (error) {
      return { id, error: message(error) };
    }
  }));
}

export const authTools: ToolConfig[] = [
  {
    name: 'channels',
    description: 'List the authorized YouTube channels by ID and name. Use an ID from here as the channel ID in other tools.',
    category: 'authentication',
    schema: z.object({}),
    handler: async (_, context) => {
      try {
        const channels = await describeChannels(context);
        return textResult(channels.length > 0
          ? JSON.stringify(channels)
          : 'No YouTube channel is authorized. The channel owner must run: npm run authorize');
      } catch (error) {
        return errorResult(`Error: ${message(error)}`);
      }
    }
  },
  {
    name: 'check_auth_status',
    description: 'Check whether the sign-in for each authorized YouTube channel works',
    category: 'authentication',
    schema: z.object({}),
    handler: async (_, context) => {
      try {
        const channels = await describeChannels(context);
        const working = channels.some(channel => !('error' in channel));
        return textResult([
          `Authentication Status: ${working ? 'Authenticated' : 'Not Authenticated'}`,
          ...channels.map(channel => `${channel.id}: ${'error' in channel ? channel.error : `OK (${channel.title})`}`)
        ].join('\n'));
      } catch (error) {
        return errorResult(`Error checking auth status: ${message(error)}`);
      }
    }
  },
  {
    name: 'revoke_auth',
    description: "Revoke Google access for one YouTube channel and remove its saved sign-in. Every tool stops working for that channel until the owner authorizes it again.",
    category: 'authentication',
    schema: z.object({ channelId: z.string().describe('Channel ID to revoke, from the channels tool') }),
    handler: async ({ channelId }, { channels }) => {
      try {
        await channels.revoke(channelId);
        return textResult(`Access revoked for channel ${channelId}. To use it again, the owner must run: npm run authorize`);
      } catch (error) {
        return errorResult(`Error revoking auth: ${message(error)}`);
      }
    }
  }
];
