import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Auth, google } from 'googleapis';
import { AuthenticationError, type OAuthClientKeys } from './types.js';

/** Everything the tools need, so each channel is approved only once. */
export const SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.force-ssl'
];

const TIMEOUT_MS = 15 * 60 * 1000;

export function openBrowser(url: string): void {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  // The URL is also printed, so a missing browser is not fatal.
  spawn(command as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

/** Google accepts any loopback port for Desktop clients, but only registered URIs for Web clients. */
function redirectTarget(keys: OAuthClientKeys, isDesktop: boolean): URL {
  if (isDesktop) return new URL('http://127.0.0.1:0/');
  const uri = keys.redirect_uris?.map(value => new URL(value))
    .find(url => url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
  if (!uri) throw new AuthenticationError('The Web OAuth client needs a redirect URI such as http://localhost:3000/oauth2callback.');
  return uri;
}

/**
 * Runs Google's browser sign-in and returns an authorized client. Always asks for the account and
 * consent: that is how a second channel is picked, and how Google returns a refresh token each time.
 */
export async function signIn(
  keys: OAuthClientKeys,
  options: {
    isDesktop: boolean;
    open: (url: string) => void;
    timeoutMs?: number;
    /** Page to send the browser to afterwards, instead of a plain message. */
    returnTo?: string;
    /** Stops waiting, for example because a newer sign-in replaced this one. */
    signal?: AbortSignal;
  }
): Promise<Auth.OAuth2Client> {
  const target = redirectTarget(keys, options.isDesktop);
  const client = new google.auth.OAuth2({
    clientId: keys.client_id,
    clientSecret: keys.client_secret,
    ...(keys.token_uri && { endpoints: { oauth2TokenUrl: keys.token_uri } })
  });
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const state = randomBytes(32).toString('hex');
  const server = createServer();
  let timer: NodeJS.Timeout | undefined;

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject).listen(Number(target.port || (options.isDesktop ? 0 : 80)), target.hostname, resolve);
    });
    target.port = String((server.address() as AddressInfo).port);
    const redirectUri = options.isDesktop ? target.origin : target.href;

    const code = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new AuthenticationError('Sign-in timed out.')), options.timeoutMs ?? TIMEOUT_MS);
      const stop = () => reject(new AuthenticationError('Sign-in was stopped.'));
      if (options.signal?.aborted) return stop();
      options.signal?.addEventListener('abort', stop, { once: true });
      server.on('request', (req, res) => {
        const url = new URL(req.url ?? '/', target.origin);
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Connection', 'close');
        if (req.method !== 'GET' || url.pathname !== target.pathname || url.searchParams.get('state') !== state) {
          res.statusCode = 400;
          res.end('Not a valid sign-in response.');
          return;
        }
        const received = url.searchParams.get('code');
        if (options.returnTo) res.writeHead(302, { Location: options.returnTo });
        res.end(received ? 'Approved. You can close this tab.' : 'Sign-in was cancelled.');
        if (received) resolve(received);
        else reject(new AuthenticationError('Sign-in was cancelled.'));
      });
      options.open(client.generateAuthUrl({
        redirect_uri: redirectUri,
        access_type: 'offline',
        prompt: 'select_account consent',
        scope: SCOPES,
        state,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256' as any
      }));
    });

    const { tokens } = await client.getToken({ code, codeVerifier, redirect_uri: redirectUri });
    const granted = tokens.scope?.split(' ') ?? [];
    if (SCOPES.some(scope => !granted.includes(scope))) {
      throw new AuthenticationError('Not every YouTube permission was approved. Sign in again and tick all of them.');
    }
    if (!tokens.refresh_token) throw new AuthenticationError('Google did not return a refresh token. Sign in again.');
    client.setCredentials(tokens);
    return client;
  } finally {
    clearTimeout(timer);
    server.close();
  }
}
