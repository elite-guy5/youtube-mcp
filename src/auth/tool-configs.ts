import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ToolConfig, ToolContext } from '../types.js';
import { errorResult, jobKey, jobs, textResult } from '../utils/jobs.js';
import { AUTHORIZE } from './channel-access.js';
import { openBrowser } from './sign-in.js';

const EARLY_RETURN_MS = 30 * 1000;
const HARD_TIMEOUT_MS = 16 * 60 * 1000; // sign-in itself gives up after 15 minutes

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
    name: 'authorize_channel',
    description: "Add a YouTube channel, or renew its sign-in. Opens Google's sign-in in the browser of the computer running this server; the user picks the channel and approves there. Use it when the user asks to add or reconnect a channel. Call it once per channel.",
    category: 'authentication',
    schema: z.object({}),
    handler: async (_, { channels }) => {
      let link = '';
      return jobs.run({
        key: jobKey({ tool: 'authorize_channel', id: randomUUID() }),
        earlyReturnMs: EARLY_RETURN_MS,
        hardTimeoutMs: HARD_TIMEOUT_MS,
        note: () => `Waiting for the user to approve in the browser. If it did not open, they can visit: ${link}`
      }, async () => {
        const channel = await channels.authorize(url => {
          link = url;
          openBrowser(url);
        });
        return textResult(`Authorized ${channel.title} (${channel.id}). Every tool can use it now.`);
      });
    }
  },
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
          : `No YouTube channel is authorized. ${AUTHORIZE}`);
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
        return textResult(`Access revoked for channel ${channelId}. To use it again: ${AUTHORIZE}`);
      } catch (error) {
        return errorResult(`Error revoking auth: ${message(error)}`);
      }
    }
  }
];
