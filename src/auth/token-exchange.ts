import { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { refreshFreeAgentTokens, UpstreamAuthError } from "./freeagent-oauth";
import { isGrantProps, type Env, type GrantProps } from "./types";

// Refresh FreeAgent when its token has this long or less to run.
const REFRESH_WINDOW_MS = 300_000;
const SAFETY_MARGIN_SECONDS = 300;
const MIN_TTL_SECONDS = 60;

export interface TokenExchangeResult {
  accessTokenProps?: GrantProps;
  newProps?: GrantProps;
  accessTokenTTL?: number;
}

export interface TokenExchangeDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

// Our access token expires a safety margin before FreeAgent's, so the client refreshes first.
export function accessTokenTTL(expiresAt: number, now: number): number {
  return Math.max(MIN_TTL_SECONDS, Math.floor((expiresAt - now) / 1000) - SAFETY_MARGIN_SECONDS);
}

export function createTokenExchangeCallback(
  deps: TokenExchangeDeps = {},
): (options: TokenExchangeCallbackOptions<Env>) => Promise<TokenExchangeResult | undefined> {
  const fetchFn: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? Date.now;

  return async (options) => {
    if (options.grantType !== GrantType.AUTHORIZATION_CODE && options.grantType !== GrantType.REFRESH_TOKEN) {
      return undefined;
    }
    const props: unknown = options.props;
    if (!isGrantProps(props)) {
      // A grant this version cannot use: revoke it so the client signs in again.
      throw new OAuthError("invalid_grant", { description: "This connection needs to be set up again." });
    }
    const at = now();

    if (options.grantType === GrantType.AUTHORIZATION_CODE || props.expiresAt - at > REFRESH_WINDOW_MS) {
      return { accessTokenTTL: accessTokenTTL(props.expiresAt, at) };
    }

    let tokens;
    try {
      tokens = await refreshFreeAgentTokens(options.env, props.refreshToken, fetchFn, now);
    } catch (error) {
      if (error instanceof UpstreamAuthError && error.kind === "invalid_grant") {
        // The library revokes this grant and its tokens.
        throw new OAuthError("invalid_grant", { description: "FreeAgent access was revoked. Sign in again." });
      }
      throw new OAuthError("temporarily_unavailable", {
        description: "FreeAgent is temporarily unavailable.",
        statusCode: 503,
      });
    }

    const newProps: GrantProps = {
      ...props,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    };
    return { accessTokenProps: newProps, newProps, accessTokenTTL: accessTokenTTL(newProps.expiresAt, now()) };
  };
}

export const tokenExchangeCallback = createTokenExchangeCallback();
