import { chmod, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Auth, google } from 'googleapis';
import { YouTubeClient } from '../youtube/youtube-client.js';
import { signIn } from './sign-in.js';
import { type AuthConfig, AuthenticationError, clientKeys } from './types.js';

const TOKEN_FILE = /^token-(UC[A-Za-z0-9_-]{22})\.json$/;
/** Told to whoever hits a missing or rejected sign-in. */
export const AUTHORIZE = 'Sign in with the authorize_channel tool.';

type Entry = { refreshToken: string; auth: Auth.OAuth2Client; client: YouTubeClient };

/**
 * One Google sign-in per channel, saved as token-<channel-ID>.json and used by every tool.
 * Only `authorize`, which needs the owner's approval in the browser, creates one.
 */
export class ChannelAccess {
  private readonly entries = new Map<string, Entry>();
  private signingIn?: AbortController;

  constructor(private readonly dir = path.join(process.cwd(), 'src', 'auth')) {}

  async list(): Promise<string[]> {
    return (await readdir(this.dir)).flatMap(file => TOKEN_FILE.exec(file)?.[1] ?? []).sort();
  }

  /** The channel to use. It may be left out only when exactly one is authorized. */
  async resolve(channelId?: string): Promise<string> {
    if (channelId) return channelId;
    const ids = await this.list();
    if (ids.length === 0) throw new AuthenticationError(`No YouTube channel is authorized. ${AUTHORIZE}`);
    if (ids.length > 1) {
      throw new AuthenticationError(`Several channels are authorized, so channelId is required: ${ids.join(', ')}. Call channels for their names.`);
    }
    return ids[0];
  }

  async getClient(channelId?: string): Promise<YouTubeClient> {
    return (await this.getEntry(await this.resolve(channelId))).client;
  }

  /** Signs a channel in through the browser and saves it. A newer call replaces one still waiting. */
  async authorize(open: (url: string) => void, returnTo?: string): Promise<{ id: string; title: string }> {
    this.signingIn?.abort();
    const current = this.signingIn = new AbortController();
    const { keys, isDesktop } = await this.loadKeys();
    const auth = await signIn(keys, { isDesktop, open, returnTo, signal: current.signal });
    const channel = await new YouTubeClient(auth).getChannelInfo();
    await this.save(channel.id, auth.credentials.refresh_token!);
    return { id: channel.id, title: channel.snippet.title };
  }

  async save(channelId: string, refreshToken: string): Promise<void> {
    const file = this.tokenPath(channelId);
    await mkdir(this.dir, { recursive: true });
    await writeFile(file, JSON.stringify({ refresh_token: refreshToken }, null, 2), { mode: 0o600 });
    await chmod(file, 0o600); // mode above does not apply to an existing file
  }

  /** Revokes access at Google and removes the saved sign-in. */
  async revoke(channelId: string): Promise<void> {
    const refreshToken = await this.readToken(channelId);
    try {
      await new google.auth.OAuth2().revokeToken(refreshToken);
    } catch (error: any) {
      // 400 means Google no longer knows the token, so only the file is left to remove.
      if (error?.response?.status !== 400) throw new AuthenticationError(`Google did not revoke access: ${error?.message}`);
    }
    this.entries.delete(channelId);
    await unlink(this.tokenPath(channelId));
  }

  async loadKeys() {
    const file = path.join(this.dir, 'credentials.json');
    const content = await readFile(file, 'utf8').catch(() => {
      throw new AuthenticationError(`Google OAuth credentials were not found at ${file}.`);
    });
    const config: AuthConfig = JSON.parse(content);
    return { keys: clientKeys(config), isDesktop: Boolean(config.installed) };
  }

  // The file is read every time, so authorizing or removing a channel needs no restart.
  private async getEntry(channelId: string): Promise<Entry> {
    const refreshToken = await this.readToken(channelId);
    let entry = this.entries.get(channelId);
    if (entry?.refreshToken !== refreshToken) {
      const { keys } = await this.loadKeys();
      const auth = new google.auth.OAuth2({
        clientId: keys.client_id,
        clientSecret: keys.client_secret,
        ...(keys.token_uri && { endpoints: { oauth2TokenUrl: keys.token_uri } })
      });
      auth.setCredentials({ refresh_token: refreshToken });
      entry = { refreshToken, auth, client: new YouTubeClient(auth) };
      this.entries.set(channelId, entry);
    }
    try {
      await entry.auth.getAccessToken(); // refreshes only when expired or about to be
    } catch (error) {
      // Keep only the message: the full Google error includes the refresh token.
      const reason = error instanceof Error ? error.message : 'unknown error';
      throw new AuthenticationError(reason.includes('invalid_grant')
        ? `Google no longer accepts the sign-in for channel ${channelId}. ${AUTHORIZE}`
        : `Could not refresh the sign-in for channel ${channelId}: ${reason}`);
    }
    return entry;
  }

  private tokenPath(channelId: string): string {
    const name = `token-${channelId}.json`;
    if (!TOKEN_FILE.test(name)) throw new AuthenticationError('Invalid channel ID.');
    return path.join(this.dir, name);
  }

  private async readToken(channelId: string): Promise<string> {
    const content = await readFile(this.tokenPath(channelId), 'utf8').catch(() => {
      throw new AuthenticationError(`Channel ${channelId} is not authorized. ${AUTHORIZE}`);
    });
    return JSON.parse(content).refresh_token;
  }
}
