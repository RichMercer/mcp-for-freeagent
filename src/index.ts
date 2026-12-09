import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { MCP_ROUTE, SCOPE, WRITE_SCOPE, apiHandler } from "./api-handler";
import { defaultHandler } from "./auth/handler";
import { tokenExchangeCallback } from "./auth/token-exchange";
import type { Env } from "./auth/types";
import { ConfigError, readConfig } from "./config";

// The main module exports only the default handler, so no other export becomes a reachable entrypoint.

const REFRESH_TOKEN_IDLE_TTL = 90 * 24 * 60 * 60;

// The provider's options need PUBLIC_URL, which only arrives with a request, so it is built on first use and
// reused for the life of the isolate while PUBLIC_URL stays the same.
let cached: { publicUrl: string; provider: OAuthProvider<Env> } | undefined;

function providerFor(publicUrl: string): OAuthProvider<Env> {
  if (cached?.publicUrl === publicUrl) return cached.provider;
  const provider = new OAuthProvider<Env>({
    apiRoute: MCP_ROUTE,
    // The library passes an OAuthResourceContext (ctx.auth) here, but types apiHandler with a plain ExecutionContext.
    apiHandler: apiHandler as unknown as ExportedHandler<Env> & Pick<Required<ExportedHandler<Env>>, "fetch">,
    defaultHandler,
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/token",
    clientRegistrationEndpoint: "/register",
    scopesSupported: [SCOPE, WRITE_SCOPE],
    requiredScopes: [SCOPE],
    resourceMetadata: {
      resource: `${publicUrl}${MCP_ROUTE}`,
      authorization_servers: [publicUrl],
      resource_name: "mcp-for-freeagent",
    },
    // A new grant lasts 90 days, and each refresh moves its expiry to 90 days after that refresh.
    refreshTokenTTL: REFRESH_TOKEN_IDLE_TTL,
    refreshTokenIdleTTL: REFRESH_TOKEN_IDLE_TTL,
    clientIdMetadataDocumentEnabled: true,
    tokenExchangeCallback,
  });
  cached = { publicUrl, provider };
  return provider;
}

function configurationError(setting: string): Response {
  // Names the setting for the operator's logs; the response itself says nothing specific.
  console.error(`mcp-for-freeagent: invalid or missing setting ${setting}`);
  return new Response("Server configuration error", {
    status: 500,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    let provider: OAuthProvider<Env>;
    try {
      provider = providerFor(readConfig(env).publicUrl);
    } catch (error) {
      // The library validates its options at construction; its messages can quote PUBLIC_URL, so are not used.
      return configurationError(error instanceof ConfigError ? error.message : "PUBLIC_URL (refused by the OAuth library)");
    }
    return provider.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
