import { FreeAgentClient } from "../../src/freeagent/client";
import { FreeAgentError } from "../../src/freeagent/errors";
import { USER_AGENT } from "../../src/version";

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

function items(n: number): { id: number }[] {
  return Array.from({ length: n }, (_, i) => ({ id: i }));
}

function make(fetchMock: ReturnType<typeof vi.fn>) {
  const sleep = vi.fn(async () => {});
  const client = new FreeAgentClient({
    accessToken: "tok",
    env: "sandbox",
    fetch: fetchMock as unknown as typeof fetch,
    sleep,
  });
  return { client, sleep };
}

async function caught(p: Promise<unknown>): Promise<FreeAgentError> {
  try {
    await p;
  } catch (e) {
    return e as FreeAgentError;
  }
  throw new Error("expected rejection");
}

describe("FreeAgentClient", () => {
  it("sends auth, accept and user agent headers", async () => {
    const f = vi.fn(async () => json({ ok: true }));
    const { client } = make(f);
    await client.get("/company");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.sandbox.freeagent.com/v2/company");
    const h = new Headers(init.headers);
    expect(h.get("Authorization")).toBe("Bearer tok");
    expect(h.get("Accept")).toBe("application/json");
    expect(h.get("User-Agent")).toBe(USER_AGENT);
  });

  it("drops undefined query values", async () => {
    const f = vi.fn(async () => json({}));
    const { client } = make(f);
    await client.get("/contacts", { view: undefined, sort: "name" });
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe(
      "https://api.sandbox.freeagent.com/v2/contacts?sort=name",
    );
  });

  it("pages with per_page=100 until limit", async () => {
    const f = vi.fn(async () => json({ things: items(100) }));
    const { client } = make(f);
    const r = await client.list<{ id: number }>("/things", "things", {}, 250);
    expect(r.items.length).toBe(250);
    expect(r.truncated).toBe(true);
    expect(f).toHaveBeenCalledTimes(3);
    const urls = f.mock.calls.map((c) => new URL((c as unknown as [string])[0]));
    expect(urls.map((u) => u.searchParams.get("page"))).toEqual(["1", "2", "3"]);
    expect(urls[0]!.searchParams.get("per_page")).toBe("100");
  });

  it("stops when a page is short", async () => {
    const f = vi.fn(async () => json({ things: items(40) }));
    const { client } = make(f);
    const r = await client.list("/things", "things", {}, 1000);
    expect(f).toHaveBeenCalledTimes(1);
    expect(r.items.length).toBe(40);
    expect(r.truncated).toBe(false);
  });

  it("reads X-Total-Count", async () => {
    const f = vi.fn(async () => json({ things: items(40) }, { headers: { "X-Total-Count": "260" } }));
    const { client } = make(f);
    expect((await client.list("/things", "things", {}, 10)).total).toBe(260);
  });

  it("without X-Total-Count, total is the item count when the list is complete and null when truncated", async () => {
    const g = vi.fn(async () => json({ things: items(40) }));
    expect((await make(g).client.list("/things", "things", {}, 1000)).total).toBe(40);
    const h = vi.fn(async () => json({ things: items(100) }));
    const r = await make(h).client.list("/things", "things", {}, 150);
    expect(r.truncated).toBe(true);
    expect(r.total).toBeNull();
  });

  it("reports why a truncated list stopped", async () => {
    const full = vi.fn(async () => json({ things: items(100) }));
    expect((await make(full).client.list("/things", "things", {}, 150)).stoppedBy).toBe("limit");
    const capped = vi.fn(async () => json({ things: items(100) }));
    expect((await make(capped).client.list("/things", "things", {}, 1000, undefined, 2)).stoppedBy).toBe("maxPages");
    const short = vi.fn(async () => json({ things: items(40) }));
    expect((await make(short).client.list("/things", "things", {}, 1000)).stoppedBy).toBeUndefined();
  });

  it("treats a missing collection key as empty", async () => {
    const f = vi.fn(async () => json({}));
    const { client } = make(f);
    const r = await client.list("/things", "things", {}, 100);
    expect(r).toEqual({ items: [], total: 0, truncated: false, scanned: 0 });
  });

  it("applies filter and counts scanned", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(json({ things: items(100) }))
      .mockResolvedValueOnce(json({ things: items(100).map((x) => ({ id: x.id + 100 })) }))
      .mockResolvedValueOnce(json({ things: [] }));
    const { client } = make(f);
    const r = await client.list<{ id: number }>("/things", "things", {}, 100, (x) => [5, 150, 199].includes(x.id));
    expect(r.items.length).toBe(3);
    expect(r.scanned).toBe(200);
    expect(r.truncated).toBe(false);
    expect(r.total).toBe(3);
  });

  it("stops at maxPages and marks truncated", async () => {
    const f = vi.fn(async () => json({ things: items(100) }));
    const { client } = make(f);
    const r = await client.list("/things", "things", {}, 1000, undefined, 2);
    expect(f).toHaveBeenCalledTimes(2);
    expect(r.truncated).toBe(true);
    expect(r.items.length).toBe(200);
  });

  it("retries once on 429 with Retry-After <= 5", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(json({ ok: 1 }));
    const { client, sleep } = make(f);
    expect(await client.get("/x")).toEqual({ ok: 1 });
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it("does not retry 429 with Retry-After > 5", async () => {
    const f = vi.fn(async () => new Response("", { status: 429, headers: { "Retry-After": "60" } }));
    const { client, sleep } = make(f);
    const e = await caught(client.get("/x"));
    expect(e).toBeInstanceOf(FreeAgentError);
    expect(e.kind).toBe("rate_limited");
    expect(e.retryAfterSeconds).toBe(60);
    expect(sleep).not.toHaveBeenCalled();
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("does not retry a second 429", async () => {
    const f = vi.fn(async () => new Response("", { status: 429, headers: { "Retry-After": "1" } }));
    const { client } = make(f);
    const e = await caught(client.get("/x"));
    expect(e.kind).toBe("rate_limited");
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("maps 401/403/404/422/500", async () => {
    const kinds: [number, string][] = [
      [401, "auth"],
      [403, "permission"],
      [404, "not_found"],
      [422, "bad_request"],
      [500, "upstream"],
    ];
    for (const [status, kind] of kinds) {
      const { client } = make(vi.fn(async () => new Response("x", { status })));
      const e = await caught(client.get("/x"));
      expect(e.kind).toBe(kind);
      expect(e.status).toBe(status);
    }
  });

  it("maps network failures and unparseable bodies to upstream", async () => {
    const e1 = await caught(make(vi.fn(async () => { throw new Error("boom-secret"); })).client.get("/x"));
    expect(e1.kind).toBe("upstream");
    expect(e1.message).toBe("FreeAgent returned an unexpected error (status network). Try again shortly.");
    const e2 = await caught(make(vi.fn(async () => new Response("<html>", { status: 200 }))).client.get("/x"));
    expect(e2.kind).toBe("upstream");
  });

  it("never includes the response body in the message", async () => {
    const { client } = make(vi.fn(async () => new Response("secret-ish", { status: 500 })));
    const e = await caught(client.get("/x"));
    expect(e.message).not.toContain("secret-ish");
    expect(e.message).toBe("FreeAgent returned an unexpected error (status 500). Try again shortly.");
  });
});
