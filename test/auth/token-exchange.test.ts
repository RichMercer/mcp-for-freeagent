import { GrantType, OAuthError, type TokenExchangeCallbackOptions } from "@cloudflare/workers-oauth-provider";
import { createTokenExchangeCallback, accessTokenTTL } from "../../src/auth/token-exchange";
import type { Env, GrantProps } from "../../src/auth/types";
import { grantProps, json, makeEnv } from "./helpers";

const NOW = 1_800_000_000_000;

function opts(grantType: GrantType, props: unknown): TokenExchangeCallbackOptions<Env> {
  return {
    grantType,
    clientId: "c",
    subjectClientId: "c",
    userId: "me@example.com",
    grantId: "g",
    scope: ["read"],
    requestedScope: ["read"],
    resource: "https://mcp.example/mcp",
    props,
    env: makeEnv(),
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
});
