import { SELF, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env as workerEnv } from "cloudflare:workers";
import { apiHandler } from "../src/api-handler";
import worker from "../src/index";
import type { Env, GrantProps } from "../src/auth/types";
import { userIdFor } from "../src/auth/types";
import { z } from "zod";
import type { ToolDef } from "../src/tools/types";
import { writeTools } from "../src/tools/write/registry";
import { grantProps, realHelpers } from "./auth/helpers";

const BASE = "https://mcp.example";
const REDIRECT = "https://client.example/cb";

function self(path: string, init?: RequestInit): Promise<Response> {
  return SELF.fetch(new Request(`${BASE}${path}`, init));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge: base64url(digest) };
}

// Obtains a real access token through the library: a registered client, an authorization completed with
// the library helpers over the same KV the Worker uses, then a code exchange at the Worker's /token.
async function obtainToken(props: GrantProps, scope = ["read"]): Promise<string> {
  const { res } = await exchangeCode(props, scope);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { access_token: string; scope: string };
  return body.access_token;
}

async function obtainTokens(props: GrantProps): Promise<{ accessToken: string; refreshToken: string; clientId: string }> {
  const { res, clientId } = await exchangeCode(props);
  expect(res.status).toBe(200);
  const body = (await res.json()) as { access_token: string; refresh_token: string };
  return { accessToken: body.access_token, refreshToken: body.refresh_token, clientId };
}

async function exchangeCode(props: GrantProps, scope = ["read"]): Promise<{ res: Response; clientId: string }> {
  const helpers = realHelpers();
  const client = await helpers.createClient({ redirectUris: [REDIRECT], tokenEndpointAuthMethod: "none" });
  const { verifier, challenge } = await pkce();
  const authorizeUrl = new URL(`${BASE}/authorize`);
  authorizeUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: client.clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    scope: scope.join(" "),
    state: "s",
    resource: `${BASE}/mcp`,
  }).toString();
  const authRequest = await helpers.parseAuthRequest(new Request(authorizeUrl));
  const { redirectTo } = await helpers.completeAuthorization({
    request: authRequest,
    userId: await userIdFor(props.userUrl),
    metadata: { label: "test" },
    scope,
    props,
  });
  const code = new URL(redirectTo).searchParams.get("code");
  expect(code).toBeTruthy();
  const res = await self("/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT,
      client_id: client.clientId,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }).toString(),
  });
  return { res, clientId: client.clientId };
}

let rpcId = 0;

async function mcp(token: string, method: string, params: Record<string, unknown> = {}): Promise<Response> {
  return self("/mcp", {
    method: "POST",
    headers: {
      Host: "mcp.example",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
}

// The MCP response may be plain JSON or a single SSE event.
async function rpcResult<T>(res: Response): Promise<T> {
  const text = await res.text();
  const json = res.headers.get("content-type")?.includes("text/event-stream")
    ? text
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("")
    : text;
  const message = JSON.parse(json) as { result?: T; error?: unknown };
  if (message.error !== undefined) throw new Error(`rpc error: ${JSON.stringify(message.error)}`);
  return message.result as T;
}

function freshProps(overrides: Partial<GrantProps> = {}): GrantProps {
  return grantProps({
    accessToken: "fa-access-e2e",
    refreshToken: "fa-refresh-e2e",
    expiresAt: Date.now() + 3600_000,
    userUrl: `https://api.sandbox.freeagent.com/v2/users/${crypto.randomUUID()}`,
    ...overrides,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Worker discovery and auth", () => {
  it("metadata advertises scopes_supported [\"read\", \"write\"]", async () => {
    const res = await self("/.well-known/oauth-authorization-server");
    expect(res.status).toBe(200);
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta.scopes_supported).toEqual(["read", "write"]);
    expect(meta.authorization_endpoint).toBe(`${BASE}/authorize`);
    expect(meta.token_endpoint).toBe(`${BASE}/token`);
    expect(meta.registration_endpoint).toBe(`${BASE}/register`);
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.code_challenge_methods_supported).toContain("S256");
  });

  it("serves protected resource metadata for /mcp", async () => {
    const res = await self("/.well-known/oauth-protected-resource/mcp");
    expect(res.status).toBe(200);
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta.resource).toBe(`${BASE}/mcp`);
    expect(meta.authorization_servers).toEqual([BASE]);
    // The library publishes requiredScopes here; write is optional, so only read is required.
    expect(meta.scopes_supported).toEqual(["read"]);
  });

  it("rejects /mcp without a token with 401 and WWW-Authenticate", async () => {
    const res = await self("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("rejects /mcp with an unknown token with 401", async () => {
    const res = await mcp("u:g:not-a-real-token", "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("GET / returns the project pointer", async () => {
    const res = await self("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("https://github.com/RichMercer/mcp-for-freeagent");
  });

  it("supports dynamic client registration at /register", async () => {
    const res = await self("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", client_name: "Test" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { client_id?: string };
    expect(body.client_id).toBeTruthy();
  });
});

describe("Worker configuration errors", () => {
  const baseEnv = workerEnv as unknown as Env;

  async function call(overrides: Partial<Record<keyof Env, unknown>>, path = "/"): Promise<Response> {
    const env = { ...baseEnv, ...overrides } as Env;
    const ctx = createExecutionContext();
    const res = await worker.fetch!(new Request(`${BASE}${path}`) as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }

  it.each([
    ["FREEAGENT_CLIENT_ID missing", { FREEAGENT_CLIENT_ID: undefined }],
    ["FREEAGENT_CLIENT_ID empty", { FREEAGENT_CLIENT_ID: "" }],
    ["FREEAGENT_CLIENT_SECRET missing", { FREEAGENT_CLIENT_SECRET: undefined }],
    ["FREEAGENT_ENV unknown", { FREEAGENT_ENV: "staging-SECRETVALUE" }],
    ["PUBLIC_URL placeholder", { PUBLIC_URL: "REPLACED_AT_DEPLOY-SECRETVALUE" }],
    ["PUBLIC_URL remote http", { PUBLIC_URL: "http://SECRETVALUE.example" }],
  ])("%s gives a generic 500 that echoes nothing", async (_name, overrides) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const path of ["/", "/mcp", "/.well-known/oauth-authorization-server"]) {
      const res = await call(overrides, path);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).toBe("Server configuration error");
      expect(text).not.toContain("SECRETVALUE");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("accepts PUBLIC_URL with a trailing slash", async () => {
    const res = await call({ PUBLIC_URL: `${BASE}/` }, "/.well-known/oauth-protected-resource/mcp");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { resource: string }).resource).toBe(`${BASE}/mcp`);
  });
});

describe("Write access", () => {
  const baseEnv = workerEnv as unknown as Env;
  const STUB = "stub_write_e2e";
  const stubHandler = vi.fn(async () => ({ content: [{ type: "text" as const, text: "stub ran" }] }));
  // A stand-in write tool, registered for this block only, so the gate is exercised before real write tools
  // exist. The Worker is called through the imported module, so it sees the same writeTools array.
  const stub: ToolDef<{ name: z.ZodString }> = {
    name: STUB,
    description: "stub",
    inputSchema: { name: z.string() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    write: true,
    handler: stubHandler,
  };

  beforeAll(() => {
    writeTools.push(stub);
  });

  afterAll(() => {
    writeTools.splice(writeTools.indexOf(stub), 1);
  });

  beforeEach(() => {
    stubHandler.mockClear();
  });

  // Sends one JSON-RPC request through the Worker with ENABLE_WRITE_TOOLS set to the given value.
  async function rpc(
    token: string,
    enableWriteTools: string | undefined,
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<Response> {
    const env = { ...baseEnv, ENABLE_WRITE_TOOLS: enableWriteTools } as Env;
    const ctx = createExecutionContext();
    const request = new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        Host: "mcp.example",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
    });
    const res = await worker.fetch!(request as Request<unknown, IncomingRequestCfProperties>, env, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }

  async function listTools(token: string, enableWriteTools: string | undefined): Promise<string[]> {
    const res = await rpc(token, enableWriteTools, "tools/list");
    expect(res.status).toBe(200);
    const result = await rpcResult<{ tools: { name: string }[] }>(res);
    return result.tools.map((t) => t.name);
  }

  // A tools/call is refused either as a JSON-RPC error or as an isError result.
  async function callRefused(res: Response): Promise<boolean> {
    try {
      const result = await rpcResult<{ isError?: boolean }>(res);
      return result.isError === true;
    } catch {
      return true;
    }
  }

  it("a write grant with ENABLE_WRITE_TOOLS \"true\" lists 22 read tools plus every write tool", async () => {
    const token = await obtainToken(freshProps({ access: "write" }), ["read", "write"]);
    const names = await listTools(token, "true");
    expect(names).toContain(STUB);
    expect(names).toHaveLength(22 + writeTools.length);
    for (const t of writeTools) expect(names).toContain(t.name);
  });

  it("a read grant with the switch on lists only the 22 read tools", async () => {
    const token = await obtainToken(freshProps(), ["read"]);
    const names = await listTools(token, "true");
    expect(names).not.toContain(STUB);
    expect(names).toHaveLength(22);
  });

  it("a write grant with the switch off lists only the 22 read tools", async () => {
    const token = await obtainToken(freshProps({ access: "write" }), ["read", "write"]);
    for (const value of ["false", undefined, "", "TRUE", "1"]) {
      const names = await listTools(token, value);
      expect(names).not.toContain(STUB);
      expect(names).toHaveLength(22);
    }
  });

  it("a grant with access \"write\" but only the read scope lists only the 22 read tools", async () => {
    const token = await obtainToken(freshProps({ access: "write" }), ["read"]);
    const names = await listTools(token, "true");
    expect(names).not.toContain(STUB);
    expect(names).toHaveLength(22);
  });

  it("a write scope without access \"write\" in the props lists only the 22 read tools", async () => {
    const token = await obtainToken(freshProps(), ["read", "write"]);
    const names = await listTools(token, "true");
    expect(names).not.toContain(STUB);
    expect(names).toHaveLength(22);
  });

  it("existing phase 1 props ({access: \"read\", grantVersion: 1}) still work", async () => {
    const token = await obtainToken(freshProps({ access: "read", grantVersion: 1 }));
    const names = await listTools(token, "true");
    expect(names).not.toContain(STUB);
    expect(names).toHaveLength(22);
  });

  it("with the switch off, calling a write tool by name is refused and FreeAgent is not contacted", async () => {
    const token = await obtainToken(freshProps({ access: "write" }), ["read", "write"]);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await rpc(token, "false", "tools/call", { name: STUB, arguments: { name: "x" } });
    expect(res.status).toBe(200);
    expect(await callRefused(res)).toBe(true);
    expect(stubHandler).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("with write access, a write tool call runs the handler", async () => {
    const token = await obtainToken(freshProps({ access: "write" }), ["read", "write"]);
    const res = await rpc(token, "true", "tools/call", { name: STUB, arguments: { name: "x" } });
    const result = await rpcResult<{ isError?: boolean; content: { text: string }[] }>(res);
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toBe("stub ran");
    expect(stubHandler).toHaveBeenCalledOnce();
  });

  it("a write grant can call create_contact end to end and FreeAgent receives a POST with the grant's token", async () => {
    const seen: { method: string; url: string; auth: string | null; body: unknown }[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (!request.url.startsWith("https://api.sandbox.freeagent.com/")) return realFetch(input, init);
      seen.push({
        method: request.method,
        url: request.url,
        auth: request.headers.get("Authorization"),
        body: await request.json(),
      });
      return Response.json({ contact: { url: "https://api.sandbox.freeagent.com/v2/contacts/1", organisation_name: "Acme" } });
    });
    const token = await obtainToken(freshProps({ access: "write", accessToken: "fa-access-write" }), ["read", "write"]);
    const res = await rpc(token, "true", "tools/call", { name: "create_contact", arguments: { organisation_name: "Acme" } });
    const result = await rpcResult<{ isError?: boolean; content: { text: string }[] }>(res);
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain("Acme");
    expect(seen).toEqual([
      {
        method: "POST",
        url: "https://api.sandbox.freeagent.com/v2/contacts",
        auth: "Bearer fa-access-write",
        body: { contact: { organisation_name: "Acme" } },
      },
    ]);
  });

  it("with write access, a write tool call with an unknown argument is rejected before the handler", async () => {
    const token = await obtainToken(freshProps({ access: "write" }), ["read", "write"]);
    const res = await rpc(token, "true", "tools/call", { name: STUB, arguments: { name: "x", extra: 1 } });
    expect(await callRefused(res)).toBe(true);
    expect(stubHandler).not.toHaveBeenCalled();
  });
});

describe("MCP endpoint end to end", () => {
  it("lists all 22 tools with a token obtained through the library", async () => {
    const token = await obtainToken(freshProps());
    const res = await mcp(token, "tools/list");
    expect(res.status).toBe(200);
    const result = await rpcResult<{ tools: { name: string; inputSchema: unknown }[] }>(res);
    const names = result.tools.map((t) => t.name);
    expect(names).toHaveLength(22);
    expect(names).toContain("bank_transactions");
    expect(names).toContain("disconnect");
    // Every published property has a single `type`, so single-type clients accept the tools.
    expect(JSON.stringify(result.tools.map((t) => t.inputSchema))).not.toMatch(/"type":\[/);
    const bills = result.tools.find((t) => t.name === "bills")!.inputSchema as { properties: Record<string, unknown> };
    expect(bills.properties.id).toMatchObject({ type: "string" });
  });

  it("calls FreeAgent with the grant's access token and the sandbox base URL", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (!request.url.startsWith("https://api.sandbox.freeagent.com/")) return realFetch(input, init);
      seen.push({ url: request.url, auth: request.headers.get("Authorization") });
      return Response.json({ company: { name: "Example Ltd", currency: "GBP" } });
    });
    const token = await obtainToken(freshProps({ accessToken: "fa-access-company" }));
    const res = await mcp(token, "tools/call", { name: "company", arguments: {} });
    expect(res.status).toBe(200);
    const result = await rpcResult<{ content: { text: string }[]; isError?: boolean }>(res);
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain("Example Ltd");
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe("https://api.sandbox.freeagent.com/v2/company");
    expect(seen[0].auth).toBe("Bearer fa-access-company");
  });

  it("disconnect revokes the current grant so the token stops working", async () => {
    const props = freshProps();
    const token = await obtainToken(props);
    const userId = await userIdFor(props.userUrl);
    const helpers = realHelpers();
    expect((await helpers.listUserGrants(userId)).items).toHaveLength(1);

    const res = await mcp(token, "tools/call", { name: "disconnect", arguments: {} });
    expect(res.status).toBe(200);
    const result = await rpcResult<{ content: { text: string }[]; isError?: boolean }>(res);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual({ disconnected: true });

    expect((await helpers.listUserGrants(userId)).items).toHaveLength(0);
    const after = await mcp(token, "tools/list");
    expect(after.status).toBe(401);
  });

  it("a grant lasts 90 days from the code exchange, before any refresh", async () => {
    const props = freshProps();
    const before = Math.floor(Date.now() / 1000);
    await obtainToken(props);
    const grants = (await realHelpers().listUserGrants(await userIdFor(props.userUrl))).items;
    expect(grants).toHaveLength(1);
    const ninetyDays = 90 * 24 * 60 * 60;
    expect(grants[0].expiresAt).toBeGreaterThanOrEqual(before + ninetyDays);
    expect(grants[0].expiresAt).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + ninetyDays);
  });

  it("disconnect confirms when the grant is already gone", async () => {
    const revokeGrant = vi.fn(async () => undefined);
    const env = {
      ...(workerEnv as unknown as Env),
      OAUTH_PROVIDER: { unwrapToken: async () => null, revokeGrant },
    } as unknown as Env;
    const ctx = Object.assign(createExecutionContext(), {
      props: freshProps(),
      auth: { token: "u:g:s", audience: `${BASE}/mcp`, scope: ["read"], clientId: "c" },
    });
    const request = new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        Host: "mcp.example",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "disconnect", arguments: {} } }),
    });
    const res = await apiHandler.fetch(request, env, ctx);
    expect(res.status).toBe(200);
    const result = await rpcResult<{ content: { text: string }[]; isError?: boolean }>(res);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toEqual({ disconnected: true });
    expect(revokeGrant).not.toHaveBeenCalled();
  });

  it("disconnect only revokes the caller's grant, not the same user's other grants", async () => {
    const props = freshProps();
    const userId = await userIdFor(props.userUrl);
    const first = await obtainToken(props);
    const second = await obtainToken(props);
    expect((await realHelpers().listUserGrants(userId)).items).toHaveLength(2);

    await rpcResult(await mcp(first, "tools/call", { name: "disconnect", arguments: {} }));

    expect((await realHelpers().listUserGrants(userId)).items).toHaveLength(1);
    expect((await mcp(first, "tools/list")).status).toBe(401);
    expect((await mcp(second, "tools/list")).status).toBe(200);
  });

  it("refuses a token without the read scope with 403 insufficient_scope", async () => {
    const token = await obtainToken(freshProps(), []);
    const res = await mcp(token, "tools/list");
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
  });

  it.each([
    ["grantVersion 2", { grantVersion: 2 }],
    ["an unknown access value", { access: "admin" }],
  ])("refuses with 401 when the verified grant's props are not a v1 grant: %s", async (_name, overrides) => {
    // The token endpoint already refuses such grants, so this drives the API handler directly.
    const ctx = Object.assign(createExecutionContext(), {
      props: { ...freshProps(), ...overrides },
      auth: { token: "u:g:s", audience: `${BASE}/mcp`, scope: ["read", "write"], clientId: "c" },
    });
    const res = await apiHandler.fetch(new Request(`${BASE}/mcp`, { method: "POST" }), workerEnv as unknown as Env, ctx);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("refuses with 401 and no FreeAgent call when the grant's email has been removed from the allowlist", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const env = { ...(workerEnv as unknown as Env), ALLOWED_FREEAGENT_EMAILS: "someone-else@example.com" } as Env;
    const ctx = Object.assign(createExecutionContext(), {
      props: freshProps(),
      auth: { token: "u:g:s", audience: `${BASE}/mcp`, scope: ["read"], clientId: "c" },
    });
    const request = new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: {
        Host: "mcp.example",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "company", arguments: {} } }),
    });
    const res = await apiHandler.fetch(request, env, ctx);
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toBe('Bearer error="invalid_token"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain("example.com");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the /token endpoint refuses a grant whose email is not on the allowlist", async () => {
    // The test Worker's allowlist has only me@example.com.
    const { res } = await exchangeCode(freshProps({ email: "removed@example.com" }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("refreshing through /token refreshes FreeAgent and persists the new props for later tool calls", async () => {
    const upstream: { url: string; body: string; auth: string | null }[] = [];
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      if (!request.url.startsWith("https://api.sandbox.freeagent.com/")) return realFetch(input, init);
      upstream.push({ url: request.url, body: await request.text(), auth: request.headers.get("Authorization") });
      if (request.url === "https://api.sandbox.freeagent.com/v2/token_endpoint") {
        return Response.json({ access_token: "fa-access-refreshed", refresh_token: "fa-refresh-rotated", expires_in: 3600 });
      }
      return Response.json({ company: { name: "Refreshed Ltd", currency: "GBP" } });
    });
    // FreeAgent's token is inside the refresh window, so the refresh goes upstream.
    const props = freshProps({ accessToken: "fa-access-stale", refreshToken: "fa-refresh-original", expiresAt: Date.now() + 60_000 });
    const { refreshToken, clientId } = await obtainTokens(props);

    const res = await self("/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clientId,
        resource: `${BASE}/mcp`,
      }).toString(),
    });
    expect(res.status).toBe(200);
    const refreshed = (await res.json()) as { access_token: string; refresh_token: string; expires_in: number };
    expect(refreshed.access_token).toBeTruthy();
    expect(refreshed.expires_in).toBeGreaterThan(3000);

    expect(upstream).toHaveLength(1);
    expect(upstream[0].url).toBe("https://api.sandbox.freeagent.com/v2/token_endpoint");
    expect(new URLSearchParams(upstream[0].body).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(upstream[0].body).get("refresh_token")).toBe("fa-refresh-original");

    const call = await mcp(refreshed.access_token, "tools/call", { name: "company", arguments: {} });
    expect(call.status).toBe(200);
    const result = await rpcResult<{ content: { text: string }[]; isError?: boolean }>(call);
    expect(result.isError).toBeFalsy();
    expect(upstream).toHaveLength(2);
    expect(upstream[1].url).toBe("https://api.sandbox.freeagent.com/v2/company");
    expect(upstream[1].auth).toBe("Bearer fa-access-refreshed");

    // A second refresh needs no upstream call; its access token carries the grant's stored props, which
    // proves the refreshed props were persisted to the grant and not only to the first new access token.
    const again = await self("/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshed.refresh_token,
        client_id: clientId,
        resource: `${BASE}/mcp`,
      }).toString(),
    });
    expect(again.status).toBe(200);
    const second = (await again.json()) as { access_token: string };
    await rpcResult(await mcp(second.access_token, "tools/call", { name: "company", arguments: {} }));
    expect(upstream).toHaveLength(3);
    expect(upstream[2].auth).toBe("Bearer fa-access-refreshed");
  });
});
