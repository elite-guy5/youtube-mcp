// Signs a channel in from a terminal. The authorize_channel tool does the same from a chat.
import { ChannelAccess } from './channel-access.js';
import { openBrowser } from './sign-in.js';

try {
  const access = new ChannelAccess();
  const channel = await access.authorize(url => {
    console.error(`Pick a channel and approve access in your browser. If it did not open, visit:\n${url}`);
    openBrowser(url);
  });
  console.error(`Authorized ${channel.title} (${channel.id}).`);
  console.error(`Channels authorized: ${(await access.list()).join(', ')}`);
} catch (error) {
  console.error(`Authorization failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
}
