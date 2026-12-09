import { insufficientScope, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp";
import { checkAccess } from "./auth/allowlist";
import { isGrantProps, type Env } from "./auth/types";
import { readConfig } from "./config";
import { FreeAgentClient } from "./freeagent/client";
import { buildMcpServer } from "./mcp";
import type { ToolContext } from "./tools/types";

export const MCP_ROUTE = "/mcp";
export const SCOPE = "read";
export const WRITE_SCOPE = "write";

// Serves /mcp once the library has verified the bearer token; ctx.props is the grant's GrantProps.
export const apiHandler = {
  async fetch(request: Request, env: Env, ctx: OAuthResourceContext<unknown>): Promise<Response> {
    // The library advertises requiredScopes but leaves enforcement to the handler.
    if (!ctx.auth.scope.includes(SCOPE)) return insufficientScope(ctx.auth, [SCOPE]);
    const props = ctx.props;
    if (!isGrantProps(props)) return invalidToken();
    // Checked on every request, so removing an email from the allowlist takes effect at the next request.
    if (!checkAccess(env, props.email).allowed) return invalidToken();
    const { publicUrl, freeAgentEnv, writeEnabled } = readConfig(env);
    // All three must hold: the deployment switch, the write scope on the grant, and write access in its props.
    const canWrite = writeEnabled && ctx.auth.scope.includes(WRITE_SCOPE) && props.access === "write";
    const token = ctx.auth.token;
    const toolCtx: ToolContext = {
      client: new FreeAgentClient({ accessToken: props.accessToken, env: freeAgentEnv }),
      env: freeAgentEnv,
      canWrite,
      userUrl: props.userUrl,
      // The token is userId:grantId:secret; unwrapToken reads both IDs from the library's own record.
      revokeOwnGrant: async () => {
        const summary = await env.OAUTH_PROVIDER.unwrapToken(token);
        // Null means the token's grant is already revoked or expired: the client is already disconnected.
        if (!summary) return;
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

function invalidToken(): Response {
  return new Response("Unauthorized", {
    status: 401,
    headers: {
      "WWW-Authenticate": 'Bearer error="invalid_token"',
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
