import { OAuthProvider, insufficientScope, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp";
import { defaultHandler } from "./auth/handler";
import { tokenExchangeCallback } from "./auth/token-exchange";
import { isGrantProps, type Env } from "./auth/types";
import { FreeAgentClient } from "./freeagent/client";
import { parseFreeAgentEnv, type FreeAgentEnv } from "./freeagent/env";
import { buildMcpServer } from "./mcp";
import type { ToolContext } from "./tools/types";

const MCP_ROUTE = "/mcp";
const SCOPE = "read";
const REFRESH_TOKEN_IDLE_TTL = 90 * 24 * 60 * 60;

interface Config {
  publicUrl: string;
  freeAgentEnv: FreeAgentEnv;
}

// Thrown for a missing or invalid setting. The message names the setting, never its value.
class ConfigError extends Error {}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(hostname);
}

function readConfig(env: Env): Config {
  if (!env.OAUTH_KV) throw new ConfigError("OAUTH_KV");
  if (typeof env.FREEAGENT_CLIENT_ID !== "string" || env.FREEAGENT_CLIENT_ID === "") {
    throw new ConfigError("FREEAGENT_CLIENT_ID");
  }
  if (typeof env.FREEAGENT_CLIENT_SECRET !== "string" || env.FREEAGENT_CLIENT_SECRET === "") {
    throw new ConfigError("FREEAGENT_CLIENT_SECRET");
  }
  let freeAgentEnv: FreeAgentEnv;
  try {
    freeAgentEnv = parseFreeAgentEnv(env.FREEAGENT_ENV);
  } catch {
    throw new ConfigError("FREEAGENT_ENV");
  }
  // Same normalisation as callbackUrl(): trailing slashes are dropped.
  const publicUrl = typeof env.PUBLIC_URL === "string" ? env.PUBLIC_URL.replace(/\/+$/, "") : "";
  let parsed: URL;
  try {
    parsed = new URL(publicUrl);
  } catch {
    throw new ConfigError("PUBLIC_URL");
  }
  const schemeOk = parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopback(parsed.hostname));
  if (!schemeOk || parsed.origin !== publicUrl) throw new ConfigError("PUBLIC_URL");
  return { publicUrl, freeAgentEnv };
}

// Serves /mcp once the library has verified the bearer token; ctx.props is the grant's GrantProps.
export const apiHandler = {
  async fetch(request: Request, env: Env, ctx: OAuthResourceContext<unknown>): Promise<Response> {
    // The library advertises requiredScopes but leaves enforcement to the handler.
    if (!ctx.auth.scope.includes(SCOPE)) return insufficientScope(ctx.auth, [SCOPE]);
    const props = ctx.props;
    if (!isGrantProps(props)) {
      return new Response(null, {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer error="invalid_token"', "Cache-Control": "no-store" },
      });
    }
    const { publicUrl, freeAgentEnv } = readConfig(env);
    const token = ctx.auth.token;
    const toolCtx: ToolContext = {
      client: new FreeAgentClient({ accessToken: props.accessToken, env: freeAgentEnv }),
      env: freeAgentEnv,
      // The token is userId:grantId:secret; unwrapToken reads both IDs from the library's own record.
      revokeOwnGrant: async () => {
        const summary = await env.OAUTH_PROVIDER.unwrapToken(token);
        if (!summary) throw new Error("grant not found");
        await env.OAUTH_PROVIDER.revokeGrant(summary.grantId, summary.userId);
      },
    };
    const handler = createMcpHandler(() => buildMcpServer(toolCtx), {
      route: MCP_ROUTE,
      allowedHostnames: [new URL(publicUrl).hostname],
    });
    return handler(request, env, ctx);
  },
};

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
    scopesSupported: [SCOPE],
    requiredScopes: [SCOPE],
    resourceMetadata: {
      resource: `${publicUrl}${MCP_ROUTE}`,
      authorization_servers: [publicUrl],
      resource_name: "mcp-for-freeagent",
    },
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
