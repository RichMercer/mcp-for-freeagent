import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createDefaultHandler } from "../../src/auth/handler";
import { userIdFor, type Env, type GrantProps } from "../../src/auth/types";
import { REPO_URL } from "../../src/version";
import { CLIENT_REDIRECT, PUBLIC_URL, cookiesFrom, json, makeEnv, realHelpers } from "./helpers";

const NOW = 1_800_000_000_000;
const ctx = {} as ExecutionContext;
const TOKEN_URL = "https://api.sandbox.freeagent.com/v2/token_endpoint";
const ME_URL = "https://api.sandbox.freeagent.com/v2/users/me";

type Upstream = { token?: () => Response; me?: () => Response };

function upstream(routes: Upstream = {}) {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url === TOKEN_URL) {
      return (routes.token ?? (() => json({ access_token: "fa-access", refresh_token: "fa-refresh", expires_in: 3600 })))();
    }
    if (url === ME_URL) {
      return (
        routes.me ?? (() => json({ user: { url: "https://api.sandbox.freeagent.com/v2/users/7", email: " Me@Example.com " } }))
      )();
    }
    return new Response("not found", { status: 404 });
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

interface Setup {
  env: Env;
  oauth: OAuthHelpers;
  handler: ReturnType<typeof createDefaultHandler>;
  calls: string[];
  complete: ReturnType<typeof vi.spyOn>;
}

function setup(envOverrides: Partial<Env> = { ALLOWED_FREEAGENT_EMAILS: "me@example.com" }, routes: Upstream = {}): Setup {
  const oauth = realHelpers();
  const complete = vi.spyOn(oauth, "completeAuthorization");
  const env = makeEnv({ OAUTH_PROVIDER: oauth, ...envOverrides });
  const { fetchFn, calls } = upstream(routes);
  const handler = createDefaultHandler({ fetch: fetchFn, now: () => NOW });
  return { env, oauth, handler, calls, complete };
}

function call(s: Setup, req: Request): Promise<Response> {
  return s.handler.fetch!(req as Request<unknown, IncomingRequestCfProperties>, s.env, ctx) as Promise<Response>;
}

async function authorizeRequest(s: Setup, clientName = "Test Client", scope = "read"): Promise<Request> {
  const client = await s.oauth.createClient({
    redirectUris: [CLIENT_REDIRECT],
    clientName,
    tokenEndpointAuthMethod: "none",
  });
  const u = new URL(`${PUBLIC_URL}/authorize`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", client.clientId);
  u.searchParams.set("redirect_uri", CLIENT_REDIRECT);
  u.searchParams.set("state", "client-state");
  u.searchParams.set("scope", scope);
  u.searchParams.set("code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  u.searchParams.set("code_challenge_method", "S256");
  return new Request(u);
}

function post(form: Record<string, string>, cookie?: string): Request {
  return new Request(`${PUBLIC_URL}/authorize`, {
    method: "POST",
    body: new URLSearchParams(form),
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(cookie ? { Cookie: cookie } : {}) },
  });
}

async function showConsent(s: Setup, clientName?: string, scope?: string) {
  const res = await call(s, await authorizeRequest(s, clientName, scope));
  const html = await res.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "";
  return { res, html, handle, cookie: cookiesFrom(res) };
}

// extra is merged into the posted form, e.g. { access: "write" }; scope is what the client asked for.
async function approve(s: Setup, extra: Record<string, string> = {}, scope?: string) {
  const consent = await showConsent(s, undefined, scope);
  const res = await call(s, post({ handle: consent.handle, decision: "approve", ...extra }, consent.cookie));
  const location = res.headers.get("Location") ?? "";
  const state = location ? new URL(location).searchParams.get("state") ?? "" : "";
  return { res, location, state, cookie: cookiesFrom(res) };
}

function callback(params: Record<string, string>, cookie?: string): Request {
  const u = new URL(`${PUBLIC_URL}/callback`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return new Request(u, { headers: cookie ? { Cookie: cookie } : {} });
}

describe("GET /", () => {
  it("returns short plain text pointing to the repository", async () => {
    const s = setup();
    const res = await call(s, new Request(`${PUBLIC_URL}/`));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/plain");
    expect(await res.text()).toContain(REPO_URL);
  });

  it("returns 404 for unknown paths", async () => {
    const s = setup();
    expect((await call(s, new Request(`${PUBLIC_URL}/nope`))).status).toBe(404);
  });
});

describe("GET /authorize", () => {
  it("renders the consent page with the client name, a handle, a binding cookie and framing protection", async () => {
    const s = setup();
    const { res, html, handle, cookie } = await showConsent(s, "<b>Evil</b>");
    expect(res.status).toBe(200);
    expect(html).toContain("&lt;b&gt;Evil&lt;/b&gt;");
    expect(handle).not.toBe("");
    expect(cookie).toMatch(/^__Host-/);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(s.calls).toHaveLength(0);
  });

  it("renders an unknown client locally with 400 and never redirects", async () => {
    const s = setup();
    const u = new URL(`${PUBLIC_URL}/authorize`);
    u.searchParams.set("response_type", "code");
    u.searchParams.set("client_id", "missing");
    u.searchParams.set("redirect_uri", "https://attacker.example/cb");
    const res = await call(s, new Request(u));
    expect(res.status).toBe(400);
    expect(res.headers.get("Location")).toBeNull();
  });
});

describe("POST /authorize", () => {
  it("approving redirects to FreeAgent with a fresh state and sets the upstream binding cookie", async () => {
    const s = setup();
    const { res, location, state, cookie } = await approve(s);
    expect(res.status).toBe(302);
    const url = new URL(location);
    expect(`${url.origin}${url.pathname}`).toBe("https://api.sandbox.freeagent.com/v2/approve_app");
    expect(url.searchParams.get("redirect_uri")).toBe(`${PUBLIC_URL}/callback`);
    expect(state).not.toBe("");
    expect(state).not.toBe("client-state");
    expect(cookie).toMatch(/__Host-/);
  });

  it("refuses a post without the consent cookie (a cross-site or forged form)", async () => {
    const s = setup();
    const consent = await showConsent(s);
    const res = await call(s, post({ handle: consent.handle, decision: "approve" }));
    expect(res.status).toBe(400);
    expect(res.headers.get("Location")).toBeNull();
  });

  it("refuses a post whose handle does not match the browser's cookie", async () => {
    const s = setup();
    const first = await showConsent(s);
    const second = await showConsent(s);
    const res = await call(s, post({ handle: second.handle, decision: "approve" }, first.cookie));
    expect(res.status).toBe(400);
  });

  it("refuses a made-up handle", async () => {
    const s = setup();
    const consent = await showConsent(s);
    const res = await call(s, post({ handle: "forged", decision: "approve" }, consent.cookie));
    expect(res.status).toBe(400);
  });

  it("the consent handle is single use", async () => {
    const s = setup();
    const consent = await showConsent(s);
    const ok = await call(s, post({ handle: consent.handle, decision: "approve" }, consent.cookie));
    expect(ok.status).toBe(302);
    const again = await call(s, post({ handle: consent.handle, decision: "approve" }, consent.cookie));
    expect(again.status).toBe(400);
  });

  it("denying redirects back to the client with access_denied", async () => {
    const s = setup();
    const consent = await showConsent(s);
    const res = await call(s, post({ handle: consent.handle, decision: "deny" }, consent.cookie));
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("Location") ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(CLIENT_REDIRECT);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(url.searchParams.get("state")).toBe("client-state");
  });
});

describe("GET /callback", () => {
  it("callback completes authorization with read scope and GrantProps", async () => {
    const s = setup();
    const { state, cookie } = await approve(s);
    const res = await call(s, callback({ code: "fa-code", state }, cookie));
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("Location") ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(CLIENT_REDIRECT);
    expect(url.searchParams.get("code")).toBeTruthy();
    expect(url.searchParams.get("state")).toBe("client-state");
    expect(s.complete).toHaveBeenCalledTimes(1);
    const opts = s.complete.mock.calls[0][0] as Parameters<OAuthHelpers["completeAuthorization"]>[0];
    expect(opts.userId).toBe(await userIdFor("https://api.sandbox.freeagent.com/v2/users/7"));
    expect(opts.userId).toMatch(/^[0-9a-f]{32}$/);
    expect(opts.userId).not.toContain("me@example.com");
    // The metadata is stored unencrypted, so it must not identify the user.
    expect(opts.metadata).toEqual({ label: "FreeAgent sandbox" });
    expect(JSON.stringify(opts.metadata)).not.toContain("@");
    expect(opts.scope).toEqual(["read"]);
    expect(opts.request.clientId).toBeTruthy();
    expect(opts.request.redirectUri).toBe(CLIENT_REDIRECT);
    expect(opts.props).toEqual({
      accessToken: "fa-access",
      refreshToken: "fa-refresh",
      expiresAt: NOW + 3_600_000,
      email: "me@example.com",
      userUrl: "https://api.sandbox.freeagent.com/v2/users/7",
      access: "read",
      grantVersion: 1,
    });
    expect(s.calls).toEqual([TOKEN_URL, ME_URL]);
    expect((await s.oauth.listUserGrants(opts.userId)).items.length).toBeGreaterThan(0);
    // The returned authorization code embeds userId; it must not carry the email.
    expect(url.searchParams.get("code")).not.toContain("example.com");
  });

  it("state is single use", async () => {
    const s = setup();
    const { state, cookie } = await approve(s);
    expect((await call(s, callback({ code: "fa-code", state }, cookie))).status).toBe(302);
    const again = await call(s, callback({ code: "fa-code", state }, cookie));
    expect(again.status).toBe(400);
    expect(s.complete).toHaveBeenCalledTimes(1);
  });

  it("state with wrong cookie is rejected", async () => {
    const s = setup();
    const a = await approve(s);
    const b = await approve(s);
    const res = await call(s, callback({ code: "fa-code", state: a.state }, b.cookie));
    expect(res.status).toBe(400);
    const none = await call(s, callback({ code: "fa-code", state: a.state }));
    expect(none.status).toBe(400);
    expect(s.calls).toHaveLength(0);
    expect(s.complete).not.toHaveBeenCalled();
  });

  it("missing or unknown state is rejected with 400", async () => {
    const s = setup();
    expect((await call(s, callback({ code: "fa-code" }))).status).toBe(400);
    expect((await call(s, callback({ code: "fa-code", state: "made-up" }))).status).toBe(400);
    expect(s.calls).toHaveLength(0);
  });

  it("an error from FreeAgent sends the user back to the client with access_denied", async () => {
    const s = setup();
    const { state, cookie } = await approve(s);
    const res = await call(s, callback({ error: "access_denied", state }, cookie));
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("Location") ?? "");
    expect(`${url.origin}${url.pathname}`).toBe(CLIENT_REDIRECT);
    expect(url.searchParams.get("error")).toBe("access_denied");
    expect(s.calls).toHaveLength(0);
    expect(s.complete).not.toHaveBeenCalled();
  });

  it("a missing code is rejected with 400", async () => {
    const s = setup();
    const { state, cookie } = await approve(s);
    expect((await call(s, callback({ state }, cookie))).status).toBe(400);
    expect(s.calls).toHaveLength(0);
  });

  it("a failed token exchange returns 502 without echoing the code or upstream body", async () => {
    const s = setup(undefined, { token: () => json({ error: "invalid_grant", detail: "upstream-secret" }, 400) });
    const { state, cookie } = await approve(s);
    const res = await call(s, callback({ code: "fa-code-xyz", state }, cookie));
    expect(res.status).toBe(502);
    const body = await res.text();
    expect(body).not.toMatch(/fa-code-xyz|upstream-secret|invalid_grant/);
    expect(s.complete).not.toHaveBeenCalled();
  });

  it("a failed /users/me lookup returns 502", async () => {
    const s = setup(undefined, { me: () => new Response("down", { status: 500 }) });
    const { state, cookie } = await approve(s);
    const res = await call(s, callback({ code: "fa-code", state }, cookie));
    expect(res.status).toBe(502);
    expect(s.complete).not.toHaveBeenCalled();
  });

  it("a /users/me response without an email returns 502", async () => {
    const s = setup(undefined, { me: () => json({ user: { url: "https://api.sandbox.freeagent.com/v2/users/7" } }) });
    const { state, cookie } = await approve(s);
    expect((await call(s, callback({ code: "fa-code", state }, cookie))).status).toBe(502);
    expect(s.complete).not.toHaveBeenCalled();
  });

  it("callback refuses a non-allowlisted user with 403 and stores no grant", async () => {
    // KV is shared across this file, so use an address no other test signs in with.
    const outsider = () => json({ user: { url: "https://api.sandbox.freeagent.com/v2/users/9", email: "outsider@example.com" } });
    const s = setup({ ALLOWED_FREEAGENT_EMAILS: "someone-else@example.com" }, { me: outsider });
    const { state, cookie } = await approve(s);
    const res = await call(s, callback({ code: "fa-code", state }, cookie));
    expect(res.status).toBe(403);
    const body = await res.text();
    expect(body).toContain("not permitted on this deployment");
    expect(body).not.toContain("someone-else@example.com");
    expect(body).not.toContain("fa-access");
    expect(s.complete).not.toHaveBeenCalled();
    expect((await s.oauth.listUserGrants(await userIdFor("https://api.sandbox.freeagent.com/v2/users/9"))).items).toHaveLength(0);
  });

  it("refuses everyone when no allowlist is configured", async () => {
    const s = setup({});
    const { state, cookie } = await approve(s);
    expect((await call(s, callback({ code: "fa-code", state }, cookie))).status).toBe(403);
    expect(s.complete).not.toHaveBeenCalled();
  });
});

describe("access choice", () => {
  const WRITE_ON = { ALLOWED_FREEAGENT_EMAILS: "me@example.com", ENABLE_WRITE_TOOLS: "true" };

  async function grantAfter(s: Setup, extra: Record<string, string>, scope?: string) {
    const { state, cookie } = await approve(s, extra, scope);
    const res = await call(s, callback({ code: "fa-code", state }, cookie));
    expect(res.status).toBe(302);
    expect(s.complete).toHaveBeenCalledTimes(1);
    return s.complete.mock.calls[0][0] as Parameters<OAuthHelpers["completeAuthorization"]>[0];
  }

  it("offers the choice on the consent page only when the switch is on", async () => {
    expect((await showConsent(setup(WRITE_ON))).html).toContain('name="access"');
    expect((await showConsent(setup())).html).not.toContain('name="access"');
  });

  it("with the switch on and access=write, the grant has scope read and write and access write", async () => {
    const opts = await grantAfter(setup(WRITE_ON), { access: "write" });
    expect(opts.scope).toEqual(["read", "write"]);
    expect((opts.props as GrantProps).access).toBe("write");
  });

  it("with access=read, the grant has scope read and access read", async () => {
    const opts = await grantAfter(setup(WRITE_ON), { access: "read" });
    expect(opts.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });

  it("when the client requested scope read write and the person chose read, the grant is read-only", async () => {
    const opts = await grantAfter(setup(WRITE_ON), { access: "read" }, "read write");
    expect(opts.scope).toEqual(["read"]);
    expect(opts.request.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });

  it("when the client requested scope read write and sent no access field, the grant is read-only", async () => {
    const opts = await grantAfter(setup(WRITE_ON), {}, "read write");
    expect(opts.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });

  it("with the switch off, access=write is ignored and the grant is read-only", async () => {
    const opts = await grantAfter(setup(), { access: "write" }, "read write");
    expect(opts.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });

  it("with the switch turned off between consent and callback, the grant is read-only", async () => {
    const s = setup(WRITE_ON);
    const { state, cookie } = await approve(s, { access: "write" });
    s.env.ENABLE_WRITE_TOOLS = "false";
    expect((await call(s, callback({ code: "fa-code", state }, cookie))).status).toBe(302);
    const opts = s.complete.mock.calls[0][0] as Parameters<OAuthHelpers["completeAuthorization"]>[0];
    expect(opts.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });

  it.each(["admin", "WRITE", "", "read write"])(
    "an access value of %j returns the Cannot continue page",
    async (access) => {
      const s = setup(WRITE_ON);
      const { res } = await approve(s, { access });
      expect(res.status).toBe(400);
      expect(res.headers.get("Location")).toBeNull();
      expect(await res.text()).toContain("Cannot continue");
      expect(s.calls).toHaveLength(0);
    },
  );

  it("adding access or scope write to the callback URL cannot produce a write grant after a read-only choice", async () => {
    const s = setup(WRITE_ON);
    const { state, cookie } = await approve(s, { access: "read" }, "read write");
    const res = await call(s, callback({ code: "fa-code", state, access: "write", scope: "write" }, cookie));
    expect(res.status).toBe(302);
    const opts = s.complete.mock.calls[0][0] as Parameters<OAuthHelpers["completeAuthorization"]>[0];
    expect(opts.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });

  it("a missing access field means read", async () => {
    const opts = await grantAfter(setup(WRITE_ON), {});
    expect(opts.scope).toEqual(["read"]);
    expect((opts.props as GrantProps).access).toBe("read");
  });
});
