# One sign-in per channel

Goal: support several channels, with a single Google approval covering analytics, comments, and uploads for each.

- `npm run authorize` replaces `authorize:comments`, `authorize:uploads`, and the automatic analytics sign-in. Tools no longer open a browser.
- Analytics tools take an optional `channelId`, needed only when several channels are authorized. `revoke_auth` now requires one.
- `token.json`, `token-comments.json`, and `token-uploads-*.json` are no longer read. Each channel must be authorized again.
- `src/auth/sign-in.ts` replaces `@google-cloud/local-auth`, which cannot ask which account to use, always request a refresh token, or check the OAuth state.
