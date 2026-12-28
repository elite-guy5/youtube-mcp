import { authenticate } from '@google-cloud/local-auth';
import { promises as fs } from 'fs';
import { Auth, google } from 'googleapis';
import path from 'path';

// Use googleapis' own bundled google-auth-library. local-auth and the top-level
// google-auth-library dependency ship different versions, and googleapis silently
// drops auth clients from other versions (requests go out unauthenticated).
type OAuth2Client = Auth.OAuth2Client;
import { AuthConfig, AuthenticationError, clientKeys, TokenData, TokenExpiredError } from './types.js';

export class AuthManager {
  private readonly AUTH_DIR = path.join(process.cwd(), 'src', 'auth');
  private readonly CREDENTIALS_PATH = path.join(this.AUTH_DIR, 'credentials.json');
  private readonly TOKEN_PATH: string;
  private readonly SCOPES: string[];
  private readonly allowInteractive: boolean;
  private readonly authorizationHint: string;
  private readonly DEFAULT_SCOPES = [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
    'https://www.googleapis.com/auth/youtubepartner'
  ];

  private authClient: OAuth2Client | null = null;

  constructor(options: { tokenFilename?: string; scopes?: string[]; allowInteractive?: boolean; authorizationHint?: string } = {}) {
    this.TOKEN_PATH = path.join(this.AUTH_DIR, options.tokenFilename ?? 'token.json');
    this.SCOPES = options.scopes ?? this.DEFAULT_SCOPES;
    this.allowInteractive = options.allowInteractive ?? true;
    this.authorizationHint = options.authorizationHint ?? 'Authorization is required.';
  }

  async getAuthClient(): Promise<OAuth2Client> {
    // Return cached client if available and valid
    if (this.authClient) {
      try {
        await this.refreshTokenIfNeeded(this.authClient);
        return this.authClient;
      } catch (error) {
        console.error('Cached auth client invalid, creating new one...');
        this.authClient = null;
      }
    }

    try {
      // Try to load existing token
      const content = await fs.readFile(this.TOKEN_PATH, 'utf8');
      const tokenData: TokenData = JSON.parse(content);
      
      // Load credentials to get client_id and client_secret
      const credentialsContent = await fs.readFile(this.CREDENTIALS_PATH, 'utf8');
      const credentials: AuthConfig = JSON.parse(credentialsContent);
      
      // Create OAuth2Client with proper credentials
      this.authClient = new google.auth.OAuth2(
        clientKeys(credentials).client_id,
        clientKeys(credentials).client_secret,
        clientKeys(credentials).redirect_uris[0]
      );
      
      // Set the stored tokens
      this.authClient.setCredentials({
        access_token: tokenData.access_token,
        refresh_token: tokenData.refresh_token,
        expiry_date: tokenData.expiry_date
      });
      
      // Refresh token if needed
      await this.refreshTokenIfNeeded(this.authClient);
      
      return this.authClient;
    } catch (error) {
      // If no token exists or loading fails, trigger authentication
      this.authClient = null;
      if (!this.allowInteractive) {
        throw new AuthenticationError(this.authorizationHint);
      }
      console.error('No valid token found, initiating authentication flow...');
      return await this.authenticate();
    }
  }

  async authenticate(): Promise<OAuth2Client> {
    try {
      // Check if credentials file exists
      try {
        await fs.access(this.CREDENTIALS_PATH);
      } catch {
        throw new AuthenticationError(
          `Credentials file not found at ${this.CREDENTIALS_PATH}. ` +
          'Please place your Google OAuth credentials in src/auth/credentials.json'
        );
      }

      console.error('Auth manager CREDENTIALS_PATH', this.CREDENTIALS_PATH);

      // Trigger OAuth flow using local-auth
      const localClient = await authenticate({
        scopes: this.SCOPES,
        keyfilePath: this.CREDENTIALS_PATH,
      });

      // Copy tokens into a client googleapis recognizes
      const credentialsContent = await fs.readFile(this.CREDENTIALS_PATH, 'utf8');
      const credentials: AuthConfig = JSON.parse(credentialsContent);
      const client = new google.auth.OAuth2(
        clientKeys(credentials).client_id,
        clientKeys(credentials).client_secret,
        clientKeys(credentials).redirect_uris[0]
      );
      client.setCredentials(localClient.credentials as Auth.Credentials);

      this.authClient = client;
      await this.saveToken(client);
      console.error('Authentication successful! Tokens saved.');

      return client;
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }
      throw new AuthenticationError(`Authentication failed: ${error}`);
    }
  }

  private async refreshTokenIfNeeded(auth: OAuth2Client): Promise<void> {
    try {
      // Check if token is expired or about to expire (within 5 minutes)
      const now = Date.now();
      const expiryDate = auth.credentials.expiry_date;
      const fiveMinutesFromNow = now + (5 * 60 * 1000);

      if (!expiryDate || expiryDate <= fiveMinutesFromNow) {
        console.error('Token expired or expiring soon, refreshing...');
        
        // Ensure we have a refresh token
        if (!auth.credentials.refresh_token) {
          console.error('No refresh token available');
          throw new TokenExpiredError('No refresh token available');
        }
        
        const { credentials } = await auth.refreshAccessToken();
        auth.setCredentials(credentials);
        
        // Update stored token with new access token
        await this.updateStoredToken(auth);
        
        console.error('Token refreshed successfully');
      }
    } catch (error) {
      // Log only the message: the full Google error includes the refresh token
      console.error('Token refresh failed:', error instanceof Error ? error.message : 'unknown error');
      // Clear the cached client so we don't keep using invalid tokens
      this.authClient = null;
      throw new TokenExpiredError('Token refresh failed - please re-authenticate');
    }
  }

  private async saveToken(client: OAuth2Client): Promise<void> {
    try {
      // Read credentials to get client_id and client_secret
      const credentialsContent = await fs.readFile(this.CREDENTIALS_PATH, 'utf8');
      const credentials: AuthConfig = JSON.parse(credentialsContent);

      const tokenData: TokenData = {
        type: 'authorized_user',
        client_id: clientKeys(credentials).client_id,
        client_secret: clientKeys(credentials).client_secret,
        refresh_token: client.credentials.refresh_token!,
        access_token: client.credentials.access_token || undefined,
        expiry_date: client.credentials.expiry_date || undefined
      };

      await fs.writeFile(this.TOKEN_PATH, JSON.stringify(tokenData, null, 2), { mode: 0o600 });
      
      // Set restrictive permissions on token file
      await fs.chmod(this.TOKEN_PATH, 0o600);
    } catch (error) {
      throw new AuthenticationError(`Failed to save token: ${error}`);
    }
  }

  private async updateStoredToken(auth: OAuth2Client): Promise<void> {
    try {
      const content = await fs.readFile(this.TOKEN_PATH, 'utf8');
      const tokenData: TokenData = JSON.parse(content);
      
      // Update with new access token and expiry
      tokenData.access_token = auth.credentials.access_token || undefined;
      tokenData.expiry_date = auth.credentials.expiry_date || undefined;
      
      await fs.writeFile(this.TOKEN_PATH, JSON.stringify(tokenData, null, 2), { mode: 0o600 });
    } catch (error) {
      throw new AuthenticationError(`Failed to update stored token: ${error}`);
    }
  }

  async revokeToken(): Promise<void> {
    try {
      const auth = await this.getAuthClient();
      await auth.revokeCredentials();
      
      // Clear cached client
      this.authClient = null;
      
      // Remove stored token file
      try {
        await fs.unlink(this.TOKEN_PATH);
        console.error('Token revoked and removed successfully');
      } catch (error) {
        console.warn('Failed to remove token file:', error);
      }
    } catch (error) {
      throw new AuthenticationError(`Failed to revoke token: ${error}`);
    }
  }

  async isAuthenticated(): Promise<boolean> {
    try {
      const auth = await this.getAuthClient();
      return !!auth.credentials.access_token;
    } catch {
      return false;
    }
  }
}
/** Separate opt-in credential; normal analytics scopes and token remain unchanged. */
export function createCommentAuthManager(): AuthManager {
  return new AuthManager({
    tokenFilename: 'token-comments.json',
    scopes: ['https://www.googleapis.com/auth/youtube.force-ssl'],
    allowInteractive: false,
    authorizationHint: 'Comment authorization is required. The owner must run npm run authorize:comments and approve the YouTube permissions in Google.'
  });
}

const UPLOAD_TOKEN = /^token-uploads-(UC[A-Za-z0-9_-]{22})\.json$/;

/** Separate opt-in credential for each channel that may be uploaded to or edited. */
export function createUploadAuthManager(channelId: string): AuthManager {
  const tokenFilename = `token-uploads-${channelId}.json`;
  if (!UPLOAD_TOKEN.test(tokenFilename)) throw new AuthenticationError('Invalid channel ID.');
  return new AuthManager({
    tokenFilename,
    scopes: [
      'https://www.googleapis.com/auth/youtube.upload',
      'https://www.googleapis.com/auth/youtube.force-ssl',
      'https://www.googleapis.com/auth/youtube.readonly'
    ],
    allowInteractive: false,
    authorizationHint: `Upload authorization is required for this channel. The owner must run npm run authorize:uploads -- ${channelId} and approve the YouTube permissions in Google.`
  });
}

export async function listUploadChannels(): Promise<string[]> {
  const files = await fs.readdir(path.join(process.cwd(), 'src', 'auth'));
  return files.flatMap(file => UPLOAD_TOKEN.exec(file)?.[1] ?? []).sort();
}
