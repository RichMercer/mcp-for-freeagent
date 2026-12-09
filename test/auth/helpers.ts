import { env as workerEnv } from "cloudflare:workers";
import { getOAuthApi, type OAuthHelpers, type OAuthProviderOptions } from "@cloudflare/workers-oauth-provider";
import type { Env, GrantProps } from "../../src/auth/types";

// The test Worker binds OAUTH_KV from wrangler.jsonc.
const testKV = (workerEnv as unknown as { OAUTH_KV: KVNamespace }).OAUTH_KV;

export const PUBLIC_URL = "https://mcp.example";
export const CLIENT_REDIRECT = "https://client.example/cb";

// The real library helpers over the test KV, so state, cookie and consent checks are the library's own.
export function realHelpers(): OAuthHelpers {
  const options = {
    apiRoute: "/mcp",
    apiHandler: { fetch: () => new Response("api") },
    defaultHandler: { fetch: () => new Response("default") },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: ["read", "write"],
    resourceMetadata: { resource: `${PUBLIC_URL}/mcp`, authorization_servers: [PUBLIC_URL] },
  } as unknown as OAuthProviderOptions<{ OAUTH_KV: KVNamespace }>;
  return getOAuthApi(options, { OAUTH_KV: testKV });
}

export function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    OAUTH_KV: testKV,
    OAUTH_PROVIDER: {} as OAuthHelpers,
    FREEAGENT_CLIENT_ID: "fa-client-id",
    FREEAGENT_CLIENT_SECRET: "fa-client-secret",
    FREEAGENT_ENV: "sandbox",
    PUBLIC_URL,
    ...overrides,
  };
}

export function grantProps(overrides: Partial<GrantProps> = {}): GrantProps {
  return {
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: 0,
    email: "me@example.com",
    userUrl: "https://api.sandbox.freeagent.com/v2/users/1",
    access: "read",
    grantVersion: 1,
    ...overrides,
  };
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// Turns a response's Set-Cookie headers into a Cookie request header value.
export function cookiesFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");
}
