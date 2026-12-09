import { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { checkAccess } from "./allowlist";
import { refreshFreeAgentTokens, UpstreamAuthError } from "./freeagent-oauth";
import { isGrantProps, type Env, type GrantProps } from "./types";

// Refresh FreeAgent when its token has this long or less to run.
const REFRESH_WINDOW_MS = 300_000;
const SAFETY_MARGIN_SECONDS = 300;
const MIN_TTL_SECONDS = 60;
// Marks a grant as just refreshed, so a concurrent refresh that loses the race is not mistaken for revocation.
const REFRESH_MARKER_TTL_SECONDS = 120;

function refreshMarkerKey(grantId: string): string {
  return `refreshed:${grantId}`;
}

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
    // The allowlist is checked on every token request, so removing an email ends access at its next refresh.
    if (!checkAccess(options.env, props.email).allowed) {
      throw new OAuthError("invalid_grant", { description: "This account is no longer permitted on this server." });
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
        // Two refreshes of one grant can run at once. If the other one just succeeded, FreeAgent may have
        // rejected this request's refresh token because it was already spent: the grant itself is healthy.
        if (await recentlyRefreshed(options.env, options.grantId)) {
          throw new OAuthError("temporarily_unavailable", {
            description: "This connection was refreshed by another request. Try again.",
            statusCode: 503,
          });
        }
        // The library revokes this grant and its tokens.
        throw new OAuthError("invalid_grant", { description: "FreeAgent access was revoked. Sign in again." });
      }
      throw new OAuthError("temporarily_unavailable", {
        description: "FreeAgent is temporarily unavailable.",
        statusCode: 503,
      });
    }

    await markRefreshed(options.env, options.grantId);
    const newProps: GrantProps = {
      ...props,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
    };
    return { accessTokenProps: newProps, newProps, accessTokenTTL: accessTokenTTL(newProps.expiresAt, now()) };
  };
}

// The marker holds no secret. A failed write must not lose the new FreeAgent tokens, so it is ignored.
async function markRefreshed(env: Env, grantId: string): Promise<void> {
  try {
    await env.OAUTH_KV.put(refreshMarkerKey(grantId), "1", { expirationTtl: REFRESH_MARKER_TTL_SECONDS });
  } catch {
    // Without the marker a racing refresh falls back to the old behaviour.
  }
}

async function recentlyRefreshed(env: Env, grantId: string): Promise<boolean> {
  try {
    return (await env.OAUTH_KV.get(refreshMarkerKey(grantId))) !== null;
  } catch {
    // When unsure, do not revoke: a grant that is really dead is revoked on a later attempt.
    return true;
  }
}

export const tokenExchangeCallback = createTokenExchangeCallback();
