import { FreeAgentClient, validationDetail } from "../../src/freeagent/client";
import { FreeAgentError, messageFor } from "../../src/freeagent/errors";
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

describe("FreeAgentClient writes", () => {
  const rejected = (message: string, status = 422) => json({ errors: { error: { message } } }, { status });

  it("post sends JSON with method POST, Content-Type application/json, bearer token and user agent, and returns the parsed body", async () => {
    const f = vi.fn(async () => json({ contact: { url: "u" } }, { status: 201 }));
    const { client } = make(f);
    const out = await client.post("/contacts", { contact: { first_name: "A" } });
    expect(out).toEqual({ contact: { url: "u" } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.sandbox.freeagent.com/v2/contacts");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ contact: { first_name: "A" } }));
    const h = new Headers(init.headers);
    expect(h.get("Content-Type")).toBe("application/json");
    expect(h.get("Authorization")).toBe("Bearer tok");
    expect(h.get("User-Agent")).toBe(USER_AGENT);
  });

  it("put sends method PUT to the record path", async () => {
    const f = vi.fn(async () => json({ bill: {} }));
    const { client } = make(f);
    await client.put("/bills/1", { bill: { reference: "x" } });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.sandbox.freeagent.com/v2/bills/1");
    expect(init.method).toBe("PUT");
  });

  it("a 422 with an error message throws kind validation", async () => {
    const { client } = make(vi.fn(async () => rejected("Reference has already been taken")));
    const e = await caught(client.post("/bills", {}));
    expect(e.kind).toBe("validation");
    expect(e.status).toBe(422);
    expect(e.message).toBe("FreeAgent rejected the change: Reference has already been taken");
  });

  it("validationDetail handles errors as an array of {message}, as {field: [strings]}, and as a plain string", () => {
    expect(validationDetail({ errors: [{ message: "A" }, { message: "B" }, { message: "A" }] })).toBe("A; B");
    expect(validationDetail({ errors: { name: ["too short", "blank"], ref: ["taken"] } })).toBe("too short; blank; taken");
    expect(validationDetail({ errors: "plain" })).toBe("plain");
  });

  it("validationDetail caps the joined text at 500 characters, ending with ..., and returns undefined without errors", () => {
    const out = validationDetail({ errors: { a: ["x".repeat(600)] } });
    expect(out).toHaveLength(500);
    expect(out?.endsWith("...")).toBe(true);
    expect(validationDetail({ nope: 1 })).toBeUndefined();
    expect(validationDetail(null)).toBeUndefined();
    expect(validationDetail({ errors: {} })).toBeUndefined();
  });

  it("a write 400 or 422 with no extractable message uses the write-specific copy", async () => {
    const copy = "FreeAgent rejected the change. Check the values and IDs and try again.";
    const { client } = make(vi.fn(async () => json({ other: 1 }, { status: 422 })));
    const e = await caught(client.post("/bills", {}));
    expect(e.kind).toBe("write_rejected");
    expect(e.message).toBe(copy);
    const e2 = await caught(make(vi.fn(async () => new Response("<html>", { status: 400 }))).client.put("/bills/1", {}));
    expect(e2.kind).toBe("write_rejected");
    expect(e2.message).toBe(copy);
  });

  it("a 500 on post throws outcome_unknown and fetch is called once", async () => {
    const f = vi.fn(async () => new Response("secret-ish", { status: 500 }));
    const e = await caught(make(f).client.post("/bills", {}));
    expect(e.kind).toBe("outcome_unknown");
    expect(e.message).toBe(
      "FreeAgent did not confirm the change (status 500). It may or may not have been made: check with the matching read tool before trying again.",
    );
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a network error on post throws outcome_unknown and is not retried", async () => {
    const f = vi.fn(async () => {
      throw new Error("boom");
    });
    const e = await caught(make(f).client.post("/bills", {}));
    expect(e.kind).toBe("outcome_unknown");
    expect(e.message).toContain("(no response)");
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("a 429 with Retry-After 2 on post is retried once", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(json({ ok: true }, { status: 201 }));
    const { client, sleep } = make(f);
    expect(await client.post("/bills", {})).toEqual({ ok: true });
    expect(sleep).toHaveBeenCalledWith(2000);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("a 201 with an empty body and a Location on the API host is followed with a GET", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", { status: 201, headers: { Location: "https://api.sandbox.freeagent.com/v2/bills/9" } }),
      )
      .mockResolvedValueOnce(json({ bill: { id: 9 } }));
    const out = await make(f).client.post("/bills", {});
    expect(out).toEqual({ bill: { id: 9 } });
    const [url, init] = f.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.sandbox.freeagent.com/v2/bills/9");
    expect(init.method ?? "GET").toBe("GET");
  });

  const ACCEPTED = "FreeAgent accepted the change but its reply could not be read. The change was probably made: check with the matching read tool before trying again.";

  it("a Location on another host throws accepted_unreadable", async () => {
    const f = vi.fn(async () => new Response("", { status: 201, headers: { Location: "https://evil.example/v2/bills/9" } }));
    const e = await caught(make(f).client.post("/bills", {}));
    expect(e.kind).toBe("accepted_unreadable");
    expect(e.message).toBe(ACCEPTED);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("an empty 2xx with no Location throws accepted_unreadable", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    const e = await caught(make(f).client.put("/bills/1", {}));
    expect(e.kind).toBe("accepted_unreadable");
    expect(e.message).toBe(ACCEPTED);
  });

  it("a non-JSON 2xx body throws accepted_unreadable", async () => {
    const f = vi.fn(async () => new Response("<html>ok</html>", { status: 200 }));
    const e = await caught(make(f).client.post("/bills", {}));
    expect(e.kind).toBe("accepted_unreadable");
    expect(e.message).toBe(ACCEPTED);
  });

  it.each([404, 429, 500])("a Location GET that fails with %i throws accepted_unreadable", async (status) => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", { status: 201, headers: { Location: "https://api.sandbox.freeagent.com/v2/bills/9" } }),
      )
      .mockResolvedValueOnce(new Response("{}", { status, headers: status === 429 ? { "Retry-After": "120" } : {} }));
    const e = await caught(make(f).client.post("/bills", {}));
    expect(e.kind).toBe("accepted_unreadable");
    expect(e.message).toBe(ACCEPTED);
  });

  it("a Location GET that throws a network error throws accepted_unreadable", async () => {
    const f = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("", { status: 201, headers: { Location: "https://api.sandbox.freeagent.com/v2/bills/9" } }),
      )
      .mockRejectedValueOnce(new Error("boom"));
    const e = await caught(make(f).client.post("/bills", {}));
    expect(e.kind).toBe("accepted_unreadable");
  });

  it("a 2xx body whose text cannot be read throws accepted_unreadable", async () => {
    const res = new Response("x", { status: 200 });
    vi.spyOn(res, "text").mockRejectedValue(new Error("stream"));
    const e = await caught(make(vi.fn(async () => res)).client.post("/bills", {}));
    expect(e.kind).toBe("accepted_unreadable");
  });

  it("a GET with a non-JSON body still throws upstream", async () => {
    const e = await caught(make(vi.fn(async () => new Response("<html>", { status: 200 }))).client.get("/bills"));
    expect(e.kind).toBe("upstream");
  });

  it("get still maps 422 to the fixed bad_request copy", async () => {
    const { client } = make(vi.fn(async () => rejected("Reference has already been taken")));
    const e = await caught(client.get("/bills"));
    expect(e.kind).toBe("bad_request");
    expect(e.message).toBe(messageFor("bad_request", 422));
  });
});
