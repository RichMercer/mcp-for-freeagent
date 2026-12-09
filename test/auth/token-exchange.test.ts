import { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { createTokenExchangeCallback, accessTokenTTL } from "../../src/auth/token-exchange";
import type { Env, GrantProps } from "../../src/auth/types";
import { grantProps, json, makeEnv } from "./helpers";

const NOW = 1_800_000_000_000;

afterEach(() => {
  vi.restoreAllMocks();
});

function opts(
  grantType: GrantType,
  props: unknown,
  env: Env = makeEnv({ ALLOWED_FREEAGENT_EMAILS: "me@example.com" }),
  grantId: string = crypto.randomUUID(),
): TokenExchangeCallbackOptions<Env> {
  return {
    grantType,
    clientId: "c",
    subjectClientId: "c",
    userId: "u",
    grantId,
    scope: ["read"],
    requestedScope: ["read"],
    resource: "https://mcp.example/mcp",
    props,
    env,
  };
}

function withFetch(response: () => Response) {
  const fetchFn = vi.fn(async () => response());
  return { fetchFn, cb: createTokenExchangeCallback({ fetch: fetchFn as unknown as typeof fetch, now: () => NOW }) };
}

async function oauthErrorOf(p: Promise<unknown>): Promise<OAuthError> {
  const e = await p.then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(e).toBeInstanceOf(OAuthError);
  return e as OAuthError;
}

describe("accessTokenTTL", () => {
  it("access token TTL is upstream remaining lifetime minus 300 s", () => {
    expect(accessTokenTTL(NOW + 3_600_000, NOW)).toBe(3300);
    expect(accessTokenTTL(NOW + 3_600_999, NOW)).toBe(3300);
  });

  it("never goes below 60 s", () => {
    expect(accessTokenTTL(NOW + 200_000, NOW)).toBe(60);
    expect(accessTokenTTL(NOW - 10_000, NOW)).toBe(60);
  });
});

describe("tokenExchangeCallback", () => {
  it("authorization_code returns only the access token TTL", async () => {
    const { fetchFn, cb } = withFetch(() => json({}));
    const result = await cb(opts(GrantType.AUTHORIZATION_CODE, grantProps({ expiresAt: NOW + 3_600_000 })));
    expect(result).toEqual({ accessTokenTTL: 3300 });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refresh grant refreshes upstream when expiresAt is within 5 minutes and returns newProps", async () => {
    const { fetchFn, cb } = withFetch(() => json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }));
    const props = grantProps({ expiresAt: NOW + 300_000 });
    const result = await cb(opts(GrantType.REFRESH_TOKEN, props));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const expected: GrantProps = {
      ...props,
      accessToken: "new-access",
      refreshToken: "new-refresh",
      expiresAt: NOW + 3_600_000,
    };
    expect(result).toEqual({ accessTokenProps: expected, newProps: expected, accessTokenTTL: 3300 });
  });

  it.each(["write", "read"] as const)("refreshing a %s grant keeps access %j", async (access) => {
    const { cb } = withFetch(() => json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }));
    const result = (await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ access, expiresAt: NOW })))) as {
      accessTokenProps: GrantProps;
      newProps: GrantProps;
    };
    expect(result.newProps.access).toBe(access);
    expect(result.accessTokenProps.access).toBe(access);
    // The callback never narrows or widens the grant's scope: the library keeps the scope it stored.
    expect(result).not.toHaveProperty("accessTokenScope");
  });

  it("a write grant whose upstream token is still fresh keeps its stored props", async () => {
    const { cb } = withFetch(() => json({}));
    const result = await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ access: "write", expiresAt: NOW + 3_600_000 })));
    expect(result).toEqual({ accessTokenTTL: 3300 });
  });

  it("refresh grant keeps the old refresh token when FreeAgent does not rotate it", async () => {
    const { cb } = withFetch(() => json({ access_token: "new-access", expires_in: 3600 }));
    const result = await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW - 1 })));
    expect((result as { newProps: GrantProps }).newProps.refreshToken).toBe("old-refresh");
  });

  it("refresh grant keeps props when upstream token is still fresh", async () => {
    const { fetchFn, cb } = withFetch(() => json({}));
    const result = await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW + 300_001 + 1_000_000 })));
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result).toEqual({ accessTokenTTL: Math.floor(1_300_001 / 1000) - 300 });
  });

  it("invalid_grant upstream throws OAuthError invalid_grant", async () => {
    const { cb } = withFetch(() => json({ error: "invalid_grant" }, 400));
    const err = await oauthErrorOf(cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }))));
    expect(err.code).toBe("invalid_grant");
  });

  it("temporary upstream failure throws OAuthError temporarily_unavailable", async () => {
    const { cb } = withFetch(() => new Response("down", { status: 503 }));
    const err = await oauthErrorOf(cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }))));
    expect(err.code).toBe("temporarily_unavailable");
    expect(err.statusCode).toBe(503);
  });

  it("props that are not a version 1 read grant force re-authorization", async () => {
    const { fetchFn, cb } = withFetch(() => json({}));
    const err = await oauthErrorOf(cb(opts(GrantType.REFRESH_TOKEN, { ...grantProps(), grantVersion: 2 })));
    expect(err.code).toBe("invalid_grant");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("ignores other grant types", async () => {
    const { cb } = withFetch(() => json({}));
    expect(await cb(opts(GrantType.TOKEN_EXCHANGE, grantProps()))).toBeUndefined();
  });

  it.each([GrantType.AUTHORIZATION_CODE, GrantType.REFRESH_TOKEN])(
    "%s is refused with invalid_grant once the email is no longer allowed",
    async (grantType) => {
      const { fetchFn, cb } = withFetch(() => json({ access_token: "new-access", expires_in: 3600 }));
      const env = makeEnv({ ALLOWED_FREEAGENT_EMAILS: "someone-else@example.com" });
      const err = await oauthErrorOf(cb(opts(grantType, grantProps({ expiresAt: NOW }), env)));
      expect(err.code).toBe("invalid_grant");
      expect(fetchFn).not.toHaveBeenCalled();
    },
  );

  it("refuses every grant when the deployment has no allowlist", async () => {
    const { cb } = withFetch(() => json({}));
    const err = await oauthErrorOf(cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW + 3_600_000 }), makeEnv())));
    expect(err.code).toBe("invalid_grant");
  });
});

describe("concurrent refresh guard", () => {
  it("writes a short-lived marker with no secret content after a successful upstream refresh", async () => {
    const { cb } = withFetch(() => json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }));
    const env = makeEnv({ ALLOWED_FREEAGENT_EMAILS: "me@example.com" });
    const put = vi.spyOn(env.OAUTH_KV, "put");
    const grantId = crypto.randomUUID();
    await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }), env, grantId));
    expect(put).toHaveBeenCalledTimes(1);
    const [key, value, options] = put.mock.calls[0];
    expect(key).toBe(`refreshed:${grantId}`);
    expect(value).not.toContain("new-");
    expect(value).not.toContain("old-");
    expect(options).toEqual({ expirationTtl: 120 });
    expect(await env.OAUTH_KV.get(`refreshed:${grantId}`)).not.toBeNull();
  });

  it("an upstream invalid_grant just after another refresh of the same grant is temporary, not a revocation", async () => {
    const env = makeEnv({ ALLOWED_FREEAGENT_EMAILS: "me@example.com" });
    const grantId = crypto.randomUUID();
    let first = true;
    const fetchFn = vi.fn(async () => {
      if (first) {
        first = false;
        return json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 });
      }
      return json({ error: "invalid_grant" }, 400);
    });
    const cb = createTokenExchangeCallback({ fetch: fetchFn as unknown as typeof fetch, now: () => NOW });
    // Both requests hold the old props: the second used a refresh token the first already spent.
    await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }), env, grantId));
    const err = await oauthErrorOf(cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }), env, grantId)));
    expect(err.code).toBe("temporarily_unavailable");
  });

  it("an upstream invalid_grant with no recent refresh of the grant still revokes it", async () => {
    const env = makeEnv({ ALLOWED_FREEAGENT_EMAILS: "me@example.com" });
    const other = crypto.randomUUID();
    await env.OAUTH_KV.put(`refreshed:${other}`, "1", { expirationTtl: 120 });
    const { cb } = withFetch(() => json({ error: "invalid_grant" }, 400));
    const err = await oauthErrorOf(cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }), env)));
    expect(err.code).toBe("invalid_grant");
  });

  it("a failed marker write does not fail the refresh", async () => {
    const { cb } = withFetch(() => json({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }));
    const env = makeEnv({ ALLOWED_FREEAGENT_EMAILS: "me@example.com" });
    vi.spyOn(env.OAUTH_KV, "put").mockRejectedValue(new Error("kv down"));
    const result = await cb(opts(GrantType.REFRESH_TOKEN, grantProps({ expiresAt: NOW }), env));
    expect((result as { newProps: GrantProps }).newProps.accessToken).toBe("new-access");
  });
});
