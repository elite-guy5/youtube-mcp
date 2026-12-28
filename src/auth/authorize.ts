// Run by the channel owner, once per channel. Google asks which channel to use.
import { YouTubeClient } from '../youtube/youtube-client.js';
import { ChannelAccess } from './channel-access.js';
import { openBrowser, signIn } from './sign-in.js';

try {
  const access = new ChannelAccess();
  const { keys, isDesktop } = await access.loadKeys();
  const auth = await signIn(keys, {
    isDesktop,
    open: url => {
      console.error(`Pick a channel and approve access in your browser. If it did not open, visit:\n${url}`);
      openBrowser(url);
    }
  });
  const channel = await new YouTubeClient(auth).getChannelInfo();
  await access.save(channel.id, auth.credentials.refresh_token!);
  console.error(`Authorized ${channel.snippet.title} (${channel.id}).`);
  console.error(`Channels authorized: ${(await access.list()).join(', ')}`);
} catch (error) {
  console.error(`Authorization failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  process.exitCode = 1;
}
