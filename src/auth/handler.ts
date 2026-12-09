import { AuthorizationError, CimdFetchError, authorizationErrorRedirect } from "@cloudflare/workers-oauth-provider";
import { SCOPE, WRITE_SCOPE } from "../api-handler";
import { readConfig } from "../config";
import { FreeAgentClient } from "../freeagent/client";
import { parseFreeAgentEnv } from "../freeagent/env";
import { REPO_URL } from "../version";
import { checkAccess, normaliseEmail } from "./allowlist";
import { errorPage, renderConsent } from "./consent";
import { buildFreeAgentAuthorizeUrl, exchangeCode } from "./freeagent-oauth";
import { userIdFor, type Env, type GrantProps } from "./types";

export interface HandlerDeps {
  fetch?: typeof fetch;
  now?: () => number;
}

export interface DefaultHandler {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response>;
}

export const PRIVACY_URL = `${REPO_URL}/blob/main/docs/privacy.md`;

const START_AGAIN = "This sign-in link is invalid, has expired or was opened in another browser. Start connecting again from your app.";
const UPSTREAM_FAILED = "FreeAgent sign-in could not be completed. Try connecting again in a few minutes.";

function text(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" },
  });
}

function redirect(location: string, headers = new Headers()): Response {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  return new Response(null, { status: 302, headers });
}

// Library validation failures are rendered locally unless the library says a redirect to the client is safe.
// Anything else (a bug, a KV outage) is rethrown and surfaces as a 500.
function authorizationFailure(error: unknown): Response {
  if (error instanceof AuthorizationError && error.redirectTo) return redirect(error.redirectTo);
  if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
    return errorPage(400, "Cannot continue", START_AGAIN);
  }
  throw error;
}

export function createDefaultHandler(deps: HandlerDeps = {}): DefaultHandler {
  const fetchFn: typeof fetch = deps.fetch ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? Date.now;

  async function showConsent(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    try {
      const authRequest = await oauth.parseAuthRequest(request);
      // describeConsent first: a failed client lookup leaves nothing in KV.
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return renderConsent({
        clientName: details.clientName,
        clientDomain: details.clientDomain,
        redirectHost: details.redirectHost,
        redirectIsLoopback: details.redirectIsLoopback,
        formAction: "/authorize",
        handle: consent.handle,
        privacyUrl: PRIVACY_URL,
        offerWrite: readConfig(env).writeEnabled,
        headers: consent.headers,
      });
    } catch (error) {
      return authorizationFailure(error);
    }
  }

  async function submitConsent(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return errorPage(400, "Cannot continue", START_AGAIN);
    }
    const handle = form.get("handle");
    const decision = form.get("decision");
    // A missing field means read-only; anything other than read or write is refused.
    const access = form.get("access") ?? "read";
    if (typeof handle !== "string" || handle === "") return errorPage(400, "Cannot continue", START_AGAIN);

    try {
      if (decision === "deny") {
        // The library's headers carry the redirect back to the client and clear the consent cookie.
        const denied = await oauth.denyConsent(request, handle);
        return redirect(denied.redirectTo, denied.headers);
      }
      if (decision !== "approve") return errorPage(400, "Cannot continue", START_AGAIN);
      if (access !== "read" && access !== "write") return errorPage(400, "Cannot continue", START_AGAIN);
      // The approved request comes from server-side storage, bound to this browser's cookie; the form only names it.
      // Always an explicit scope: the client's requested scope never decides what the grant may do.
      const scope = access === "write" && readConfig(env).writeEnabled ? [SCOPE, WRITE_SCOPE] : [SCOPE];
      const approved = await oauth.approveConsent(request, handle, { scope });
      const upstream = await oauth.beginUpstream(approved.request, { headers: approved.headers });
      return redirect(buildFreeAgentAuthorizeUrl(env, upstream.state), upstream.headers);
    } catch (error) {
      return authorizationFailure(error);
    }
  }

  async function callback(request: Request, env: Env): Promise<Response> {
    const oauth = env.OAUTH_PROVIDER;
    let resumed: Awaited<ReturnType<typeof oauth.finishUpstream>>;
    try {
      // Single use, and refused unless this browser holds the matching binding cookie.
      resumed = await oauth.finishUpstream(request);
    } catch (error) {
      return authorizationFailure(error);
    }
    const { request: original, headers } = resumed;
    const params = new URL(request.url).searchParams;

    if (params.get("error") !== null) {
      return redirect(authorizationErrorRedirect(original, "access_denied"), headers);
    }
    const code = params.get("code");
    if (code === null || code === "") return errorPage(400, "Cannot continue", START_AGAIN, headers);

    let tokens;
    try {
      tokens = await exchangeCode(env, code, fetchFn, now);
    } catch {
      return errorPage(502, "FreeAgent sign-in failed", UPSTREAM_FAILED, headers);
    }

    let email: string;
    let userUrl: string;
    try {
      const client = new FreeAgentClient({
        accessToken: tokens.accessToken,
        env: parseFreeAgentEnv(env.FREEAGENT_ENV),
        fetch: fetchFn,
      });
      const me = await client.get<{ user?: { url?: unknown; email?: unknown } }>("/users/me");
      if (typeof me?.user?.email !== "string" || typeof me.user.url !== "string") throw new Error("bad user");
      email = normaliseEmail(me.user.email);
      userUrl = me.user.url;
      if (email === "" || userUrl === "") throw new Error("bad user");
    } catch {
      return errorPage(502, "FreeAgent sign-in failed", UPSTREAM_FAILED, headers);
    }

    if (!checkAccess(env, email).allowed) {
      return errorPage(
        403,
        "Account not permitted",
        "This FreeAgent account is not permitted on this deployment. Ask the person who runs this server for access.",
        headers,
      );
    }

    // The switch is checked again: it may have been turned off since the consent page was approved.
    const access: GrantProps["access"] =
      original.scope.includes(WRITE_SCOPE) && readConfig(env).writeEnabled ? "write" : "read";
    const props: GrantProps = {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      email,
      userUrl,
      access,
      grantVersion: 1,
    };
    let redirectTo: string;
    try {
      ({ redirectTo } = await oauth.completeAuthorization({
        request: original,
        // Opaque: the library puts userId inside tokens and KV keys, so it must not be the email.
        userId: await userIdFor(userUrl),
        // Metadata is stored unencrypted, so it names only the FreeAgent environment, never the user.
        metadata: { label: `FreeAgent ${parseFreeAgentEnv(env.FREEAGENT_ENV)}` },
        scope: access === "write" ? [SCOPE, WRITE_SCOPE] : [SCOPE],
        props,
      }));
    } catch (error) {
      return authorizationFailure(error);
    }
    return redirect(redirectTo, headers);
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (pathname === "/" && request.method === "GET") {
        return text(200, `mcp-for-freeagent: an unofficial MCP server for the FreeAgent API.\nSee ${REPO_URL}\n`);
      }
      if (pathname === "/authorize") {
        if (request.method === "GET") return showConsent(request, env);
        if (request.method === "POST") return submitConsent(request, env);
        return text(405, "Method not allowed\n");
      }
      if (pathname === "/callback" && request.method === "GET") return callback(request, env);
      return text(404, "Not found\n");
    },
  };
}

export const defaultHandler = createDefaultHandler();
