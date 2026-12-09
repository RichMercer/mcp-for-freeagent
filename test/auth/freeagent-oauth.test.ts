import {
  buildFreeAgentAuthorizeUrl,
  exchangeCode,
  refreshFreeAgentTokens,
  UpstreamAuthError,
} from "../../src/auth/freeagent-oauth";
import { USER_AGENT } from "../../src/version";
import { json, makeEnv } from "./helpers";

const NOW = 1_800_000_000_000;

function capture(response: Response | (() => never)) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    if (typeof response === "function") return response();
    return response;
  }) as typeof fetch;
  return { fetchFn, calls };
}

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof UpstreamAuthError) return e.kind;
    throw e;
  }
  throw new Error("expected a rejection");
}

describe("buildFreeAgentAuthorizeUrl", () => {
  it("authorize URL has client_id, response_type=code, redirect_uri PUBLIC_URL/callback, state", () => {
    const url = new URL(buildFreeAgentAuthorizeUrl(makeEnv(), "st-1"));
    expect(`${url.origin}${url.pathname}`).toBe("https://api.sandbox.freeagent.com/v2/approve_app");
    expect(url.searchParams.get("client_id")).toBe("fa-client-id");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe("https://mcp.example/callback");
    expect(url.searchParams.get("state")).toBe("st-1");
  });

  it("uses the production host when FREEAGENT_ENV is production", () => {
    const url = new URL(buildFreeAgentAuthorizeUrl(makeEnv({ FREEAGENT_ENV: "production" }), "s"));
    expect(url.origin).toBe("https://api.freeagent.com");
  });

  it("does not double the slash when PUBLIC_URL ends with one", () => {
    const url = new URL(buildFreeAgentAuthorizeUrl(makeEnv({ PUBLIC_URL: "https://mcp.example/" }), "s"));
    expect(url.searchParams.get("redirect_uri")).toBe("https://mcp.example/callback");
  });
});

describe("token requests", () => {
  it("token requests use Basic auth and form body", async () => {
    const { fetchFn, calls } = capture(json({ access_token: "at", refresh_token: "rt", expires_in: 3600 }));
    const tokens = await exchangeCode(makeEnv(), "the-code", fetchFn, () => NOW);
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: NOW + 3_600_000 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.sandbox.freeagent.com/v2/token_endpoint");
    const headers = new Headers(calls[0].init.headers);
    expect(calls[0].init.method).toBe("POST");
    expect(headers.get("Authorization")).toBe(`Basic ${btoa("fa-client-id:fa-client-secret")}`);
    expect(headers.get("Content-Type")).toBe("application/x-www-form-urlencoded");
    expect(headers.get("User-Agent")).toBe(USER_AGENT);
    const body = new URLSearchParams(String(calls[0].init.body));
    expect(Object.fromEntries(body)).toEqual({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: "https://mcp.example/callback",
    });
  });

  it("refresh sends the refresh_token grant and keeps the old refresh token when none is returned", async () => {
    const { fetchFn, calls } = capture(json({ access_token: "at2", expires_in: 1800 }));
    const tokens = await refreshFreeAgentTokens(makeEnv(), "rt-old", fetchFn, () => NOW);
    expect(tokens).toEqual({ accessToken: "at2", refreshToken: "rt-old", expiresAt: NOW + 1_800_000 });
    const body = new URLSearchParams(String(calls[0].init.body));
    expect(Object.fromEntries(body)).toEqual({ grant_type: "refresh_token", refresh_token: "rt-old" });
    expect(new Headers(calls[0].init.headers).get("Authorization")).toMatch(/^Basic /);
  });

  it("refresh uses a rotated refresh token when one is returned", async () => {
    const { fetchFn } = capture(json({ access_token: "at2", refresh_token: "rt-new", expires_in: 3600 }));
    expect((await refreshFreeAgentTokens(makeEnv(), "rt-old", fetchFn, () => NOW)).refreshToken).toBe("rt-new");
  });

  it("400 invalid_grant from FreeAgent -> UpstreamAuthError invalid_grant", async () => {
    const res = () => json({ error: "invalid_grant" }, 400);
    expect(await kindOf(exchangeCode(makeEnv(), "c", capture(res()).fetchFn))).toBe("invalid_grant");
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(res()).fetchFn))).toBe("invalid_grant");
  });

  it("invalid_client or an unrecognised 400/401 is temporary, so a bad client secret never revokes grants", async () => {
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(json({ error: "invalid_client" }, 401)).fetchFn))).toBe(
      "temporary",
    );
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(json({ error: "invalid_client" }, 400)).fetchFn))).toBe(
      "temporary",
    );
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(new Response("<html>", { status: 401 })).fetchFn))).toBe(
      "temporary",
    );
    expect(await kindOf(exchangeCode(makeEnv(), "c", capture(json({ error: "unauthorized_client" }, 400)).fetchFn))).toBe(
      "temporary",
    );
    expect(await kindOf(exchangeCode(makeEnv(), "c", capture(json({ message: "nope" }, 400)).fetchFn))).toBe("temporary");
  });

  it("invalid_grant is recognised on a 401 too", async () => {
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(json({ error: "invalid_grant" }, 401)).fetchFn))).toBe(
      "invalid_grant",
    );
  });

  it("an invalid_grant body on a 5xx is still temporary", async () => {
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(json({ error: "invalid_grant" }, 500)).fetchFn))).toBe(
      "temporary",
    );
  });

  it("5xx or network error -> UpstreamAuthError temporary", async () => {
    expect(await kindOf(exchangeCode(makeEnv(), "c", capture(new Response("x", { status: 503 })).fetchFn))).toBe("temporary");
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(new Response("x", { status: 429 })).fetchFn))).toBe(
      "temporary",
    );
    const boom = () => {
      throw new TypeError("network down");
    };
    expect(await kindOf(refreshFreeAgentTokens(makeEnv(), "r", capture(boom).fetchFn))).toBe("temporary");
  });

  it("a 200 without usable tokens is a temporary failure", async () => {
    expect(await kindOf(exchangeCode(makeEnv(), "c", capture(json({ access_token: "at" })).fetchFn))).toBe("temporary");
    expect(await kindOf(exchangeCode(makeEnv(), "c", capture(new Response("not json")).fetchFn))).toBe("temporary");
  });

  it("error messages never contain the upstream body or secrets", async () => {
    const { fetchFn } = capture(json({ error: "invalid_grant", error_description: "secret-detail rt-old" }, 400));
    const err = await refreshFreeAgentTokens(makeEnv(), "rt-old", fetchFn).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toMatch(/secret-detail|rt-old|fa-client-secret/);
  });
});
