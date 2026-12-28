
export interface OAuthClientKeys {
    client_id: string;
    project_id: string;
    auth_uri: string;
    token_uri: string;
    auth_provider_x509_cert_url: string;
    client_secret: string;
    redirect_uris: string[];
  }

  // Google issues "web" (Web application) or "installed" (Desktop app) client files
  export interface AuthConfig {
    web?: OAuthClientKeys;
    installed?: OAuthClientKeys;
  }

  export function clientKeys(config: AuthConfig): OAuthClientKeys {
    const keys = config.installed ?? config.web;
    if (!keys) {
      throw new AuthenticationError('credentials.json has no "installed" or "web" client section');
    }
    return keys;
  }
  
  // Error types
  export class AuthenticationError extends Error {
    constructor(message: string, public account?: string) {
      super(message);
      this.name = 'AuthenticationError';
    }
  }
  
  export class QuotaExceededError extends Error {
    constructor(quotaType: string) {
      super(`YouTube API quota exceeded: ${quotaType}`);
      this.name = 'QuotaExceededError';
    }
  }
  
  export class RateLimitError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'RateLimitError';
    }
  }