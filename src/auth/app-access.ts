import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { OAuthServerProvider, AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import type { OAuthClientInformationFull, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { Response } from 'express';

const ACCESS_SECONDS = 60 * 60;
const CODE_MS = 5 * 60 * 1000;
const REQUEST_MS = 30 * 60 * 1000;
const MAX_APPS = 100;
const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];

type Token = { clientId: string; kind: 'access' | 'refresh'; expiresAt?: number };
type State = { apps: Record<string, OAuthClientInformationFull>; tokens: Record<string, Token> };

/** One app waiting for the owner's answer on the /connect page. */
export type ConnectRequest = {
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  expiresAt: number;
  /** Settles when the Google sign-in started from the page ends. Holds the error text, if any. */
  signIn?: Promise<string | undefined>;
  /** Where the owner was sent, repeated if they click twice. */
  answered?: string;
};

const secret = () => randomBytes(32).toString('base64url');
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export function isLoopback(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === 'http:' && LOOPBACK.includes(hostname);
}

/**
 * Lets apps on this computer sign in to this server. It is separate from ChannelAccess: an app gets
 * its own token here and never sees a Google one. Tokens are saved as hashes, so a restart keeps
 * apps signed in.
 */
export class AppAccess implements OAuthServerProvider {
  private readonly state: State;
  private readonly requests = new Map<string, ConnectRequest>();
  private readonly codes = new Map<string, ConnectRequest>();

  constructor(private readonly file: string) {
    this.state = this.load();
  }

  readonly clientsStore = {
    getClient: (id: string) => Object.hasOwn(this.state.apps, id) ? this.state.apps[id] : undefined,
    // Anyone who can reach this port may register, including a web page. Loopback-only redirects
    // keep the sign-in code on this computer.
    registerClient: (client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>) => {
      const app = client as OAuthClientInformationFull;
      if (app.redirect_uris.length === 0 || !app.redirect_uris.every(isLoopback)) {
        console.error(`Refused app ${JSON.stringify(app.client_name)}: redirect to ${app.redirect_uris.map(uri => new URL(uri).origin).join(', ')}`);
        throw new InvalidClientMetadataError('Only apps on this computer can sign in, so redirect_uris must be http://127.0.0.1 or http://localhost.');
      }
      const signedIn = new Set(Object.values(this.state.tokens).map(token => token.clientId));
      const idle = Object.keys(this.state.apps).filter(id => !signedIn.has(id));
      for (const id of idle.slice(0, Math.max(0, idle.length - MAX_APPS + 1))) delete this.state.apps[id];
      this.state.apps[app.client_id] = app;
      this.save();
      return app;
    }
  };

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    for (const [id, request] of this.requests) if (request.expiresAt < Date.now()) this.requests.delete(id);
    const id = secret();
    this.requests.set(id, { client, params, expiresAt: Date.now() + REQUEST_MS });
    res.redirect(302, `/connect/${id}`);
  }

  /** The unguessable ID in the page address is what proves a click came from that page. */
  getRequest(id: string): ConnectRequest | undefined {
    const request = this.requests.get(id);
    return request && request.expiresAt > Date.now() ? request : undefined;
  }

  /** Ends the request and returns the address that takes the owner back to the app. */
  answer(id: string, allowed: boolean): string {
    const request = this.requests.get(id)!;
    if (request.answered) return request.answered;
    const url = new URL(request.params.redirectUri);
    if (allowed) {
      const code = secret();
      this.codes.set(code, { ...request, expiresAt: Date.now() + CODE_MS });
      url.searchParams.set('code', code);
    } else {
      url.searchParams.set('error', 'access_denied');
    }
    if (request.params.state !== undefined) url.searchParams.set('state', request.params.state);
    return request.answered = url.href;
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    return this.findCode(client, code).params.codeChallenge;
  }

  async exchangeAuthorizationCode(client: OAuthClientInformationFull, code: string, _verifier?: string, redirectUri?: string): Promise<OAuthTokens> {
    const { params } = this.findCode(client, code);
    this.codes.delete(code);
    if (redirectUri !== undefined && redirectUri !== params.redirectUri) throw new InvalidGrantError('redirect_uri does not match');
    const refreshToken = secret();
    this.state.tokens[hash(refreshToken)] = { clientId: client.client_id, kind: 'refresh' };
    return this.issue(client.client_id, refreshToken);
  }

  // The refresh token is kept, not replaced: one app can run several sessions that share it, and
  // replacing it would sign the others out.
  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string): Promise<OAuthTokens> {
    const token = this.find(refreshToken, 'refresh');
    if (token?.clientId !== client.client_id) throw new InvalidGrantError('Unknown refresh token');
    return this.issue(client.client_id, refreshToken);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const found = this.find(token, 'access');
    if (!found?.expiresAt || found.expiresAt < Date.now() / 1000) throw new InvalidTokenError('Sign in again');
    return { token, clientId: found.clientId, scopes: [], expiresAt: found.expiresAt };
  }

  /** Signs the whole app out, whichever of its tokens is given. */
  async revokeToken(client: OAuthClientInformationFull, { token }: { token: string }): Promise<void> {
    if (this.find(token)?.clientId !== client.client_id) return;
    for (const [key, { clientId }] of Object.entries(this.state.tokens)) {
      if (clientId === client.client_id) delete this.state.tokens[key];
    }
    this.save();
  }

  private findCode(client: OAuthClientInformationFull, code: string): ConnectRequest {
    const found = this.codes.get(code);
    if (!found || found.expiresAt < Date.now() || found.client.client_id !== client.client_id) {
      throw new InvalidGrantError('The sign-in code is not valid or has expired');
    }
    return found;
  }

  private find(token: string, kind?: Token['kind']): Token | undefined {
    const key = hash(token);
    const found = Object.hasOwn(this.state.tokens, key) ? this.state.tokens[key] : undefined;
    return !kind || found?.kind === kind ? found : undefined;
  }

  private issue(clientId: string, refreshToken: string): OAuthTokens {
    const now = Math.floor(Date.now() / 1000);
    for (const [key, { expiresAt }] of Object.entries(this.state.tokens)) {
      if (expiresAt && expiresAt < now) delete this.state.tokens[key];
    }
    const accessToken = secret();
    this.state.tokens[hash(accessToken)] = { clientId, kind: 'access', expiresAt: now + ACCESS_SECONDS };
    this.save();
    return { access_token: accessToken, token_type: 'bearer', expires_in: ACCESS_SECONDS, refresh_token: refreshToken };
  }

  private load(): State {
    let content: string;
    try {
      content = readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { apps: {}, tokens: {} };
      throw error;
    }
    return JSON.parse(content);
  }

  private save(): void {
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    chmodSync(temporary, 0o600);
    renameSync(temporary, this.file);
  }
}
