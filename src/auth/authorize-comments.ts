// Run only when the channel owner is ready to grant the Google OAuth consent.
// Never remove or revoke the existing analytics token.
import { createCommentAuthManager } from './auth-manager.js';
import { YouTubeClient } from '../youtube/youtube-client.js';

const channelId = process.argv[2];
if (!channelId || !/^UC[A-Za-z0-9_-]{22}$/.test(channelId)) {
  console.error('Usage: npm run authorize:comments -- <expected-channel-ID>');
  process.exit(1);
}
try {
  const auth = await createCommentAuthManager().authenticate();
  await new YouTubeClient(auth).assertOwnChannel(channelId);
  console.error('Comment permissions authorized and channel verified. No comments were posted.');
} catch {
  console.error('Comment authorization failed or the selected channel did not match. Check the Google account and try again.');
  process.exitCode = 1;
}
