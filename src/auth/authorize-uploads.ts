// Run only when the channel owner is ready to grant the Google OAuth consent.
// Each channel gets its own token; the analytics and comment tokens are not touched.
import { createUploadAuthManager } from './auth-manager.js';
import { YouTubeClient } from '../youtube/youtube-client.js';

const channelId = process.argv[2];
if (!channelId || !/^UC[A-Za-z0-9_-]{22}$/.test(channelId)) {
  console.error('Usage: npm run authorize:uploads -- <expected-channel-ID>');
  process.exit(1);
}
try {
  const auth = await createUploadAuthManager(channelId).authenticate();
  await new YouTubeClient(auth).assertOwnChannel(channelId);
  if (!auth.credentials.refresh_token) {
    console.error('Google did not return a refresh token, so access will expire within about an hour. Remove this app at https://myaccount.google.com/connections and run this command again.');
    process.exitCode = 1;
  } else {
    console.error('Upload permissions authorized and channel verified. Nothing was uploaded or changed.');
  }
} catch {
  console.error('Upload authorization failed or the selected channel did not match. Check the Google account and try again.');
  process.exitCode = 1;
}
