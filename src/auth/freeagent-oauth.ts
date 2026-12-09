import { authorizeUrl, parseFreeAgentEnv, tokenUrl } from "../freeagent/env";
import { USER_AGENT } from "../version";
import type { Env } from "./types";

export interface FreeAgentTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export type UpstreamAuthErrorKind = "invalid_grant" | "temporary";

// Messages are fixed per kind: never the upstream body, a code or a token.
export class UpstreamAuthError extends Error {
  readonly kind: UpstreamAuthErrorKind;

  constructor(kind: UpstreamAuthErrorKind) {
    super(
      kind === "invalid_grant"
        ? "FreeAgent rejected the authorization. Sign in again."
        : "FreeAgent sign-in is temporarily unavailable. Try again shortly.",
    );
    this.name = "UpstreamAuthError";
    this.kind = kind;
  }
}

export function callbackUrl(env: Env): string {
  return `${env.PUBLIC_URL.replace(/\/+$/, "")}/callback`;
}

export function buildFreeAgentAuthorizeUrl(env: Env, state: string): string {
  const url = new URL(authorizeUrl(parseFreeAgentEnv(env.FREEAGENT_ENV)));
  url.searchParams.set("client_id", env.FREEAGENT_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", callbackUrl(env));
  url.searchParams.set("state", state);
  return url.toString();
}

export function exchangeCode(
  env: Env,
  code: string,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<FreeAgentTokens> {
  return tokenRequest(
    env,
    { grant_type: "authorization_code", code, redirect_uri: callbackUrl(env) },
    undefined,
    fetchFn,
    now,
  );
}

export function refreshFreeAgentTokens(
  env: Env,
  refreshToken: string,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<FreeAgentTokens> {
  return tokenRequest(env, { grant_type: "refresh_token", refresh_token: refreshToken }, refreshToken, fetchFn, now);
}

async function tokenRequest(
  env: Env,
  form: Record<string, string>,
  previousRefreshToken: string | undefined,
  fetchFn: typeof fetch,
  now: () => number,
): Promise<FreeAgentTokens> {
  let res: Response;
  try {
    res = await fetchFn(tokenUrl(parseFreeAgentEnv(env.FREEAGENT_ENV)), {
      method: "POST",
      headers: {
        Authorization: `Basic ${btoa(`${env.FREEAGENT_CLIENT_ID}:${env.FREEAGENT_CLIENT_SECRET}`)}`,
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      body: new URLSearchParams(form).toString(),
    });
  } catch {
    throw new UpstreamAuthError("temporary");
  }

  if (res.status === 400 || res.status === 401) throw new UpstreamAuthError("invalid_grant");
  if (!res.ok) throw new UpstreamAuthError("temporary");

  let body: Record<string, unknown>;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    throw new UpstreamAuthError("temporary");
  }

  const accessToken = body?.access_token;
  const expiresIn = body?.expires_in;
  const refreshToken = typeof body?.refresh_token === "string" && body.refresh_token !== "" ? body.refresh_token : previousRefreshToken;
  if (
    typeof accessToken !== "string" ||
    accessToken === "" ||
    typeof expiresIn !== "number" ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0 ||
    refreshToken === undefined
  ) {
    throw new UpstreamAuthError("temporary");
  }
  return { accessToken, refreshToken, expiresAt: now() + expiresIn * 1000 };
}
