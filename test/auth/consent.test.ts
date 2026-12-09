import { renderConsent } from "../../src/auth/consent";

function render(overrides: Partial<Parameters<typeof renderConsent>[0]> = {}) {
  return renderConsent({
    clientName: "Example Client",
    redirectHost: "client.example",
    redirectIsLoopback: false,
    formAction: "/authorize",
    handle: "h-123",
    privacyUrl: "https://github.com/RichMercer/mcp-for-freeagent/blob/main/docs/privacy.md",
    ...overrides,
  });
}

describe("renderConsent", () => {
  it("consent page says unofficial, read-only, not stored, escapes client name", async () => {
    const res = render({ clientName: "<script>alert(1)</script>" });
    const html = await res.text();
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("read-only access to your FreeAgent account");
    expect(html).toContain(
      "mcp-for-freeagent is an unofficial project and is not affiliated with or endorsed by FreeAgent",
    );
    expect(html).toContain("Your data is fetched from FreeAgent when a tool runs and is not stored");
    expect(html).toContain('href="https://github.com/RichMercer/mcp-for-freeagent/blob/main/docs/privacy.md"');
    expect(html).toContain("client.example");
  });

  it("posts only the handle and a decision to the form action", async () => {
    const html = await render({ handle: 'a"b' }).text();
    expect(html).toContain('<form method="post" action="/authorize">');
    expect(html).toContain('name="handle" value="a&quot;b"');
    expect(html).toContain('name="decision" value="approve"');
    expect(html).toContain('name="decision" value="deny"');
    expect(html.match(/<input/g)).toHaveLength(1);
  });

  it("warns when tokens go to an app on this computer", async () => {
    expect(await render({ redirectIsLoopback: true, redirectHost: "localhost" }).text()).toContain("app on your computer");
    expect(await render().text()).not.toContain("app on your computer");
  });

  it("escapes every interpolated value", async () => {
    const html = await render({ redirectHost: "<b>x</b>", clientDomain: "<i>d</i>", formAction: '"/x' }).text();
    expect(html).not.toMatch(/<b>x<\/b>|<i>d<\/i>|action=""\/x"/);
  });

  it("sets a strict CSP, forbids framing and caching, and keeps headers passed in", () => {
    const res = render({ headers: new Headers({ "Set-Cookie": "__Host-x=1; Path=/; Secure" }) });
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    );
    // No form-action: Chromium applies it to the redirects after the post (Deny goes to the client's redirect URI).
    expect(res.headers.get("Content-Security-Policy")).not.toContain("form-action");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    expect(res.headers.get("Set-Cookie")).toContain("__Host-x=1");
  });
});

describe("renderConsent access choice", () => {
  it("without offerWrite the page is unchanged: read-only heading and no access field", async () => {
    const html = await render().text();
    expect(html).toContain("<h1>Allow Example Client read-only access to your FreeAgent account?</h1>");
    expect(html).not.toContain('name="access"');
    expect(html).not.toContain("Read and write");
  });

  it("with offerWrite the heading asks for access and offers two access radios with read checked", async () => {
    const html = await render({ offerWrite: true }).text();
    expect(html).toContain("<h1>Allow Example Client access to your FreeAgent account?</h1>");
    expect(html).not.toContain("read-only access to your FreeAgent account");
    const radios = html.match(/<input type="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(2);
    expect(radios.every((r) => r.includes('name="access"'))).toBe(true);
    expect(radios.find((r) => r.includes('value="read"'))).toContain("checked");
    expect(radios.find((r) => r.includes('value="write"'))).not.toContain("checked");
    expect(html).toContain("Read-only");
    expect(html).toContain("Read and write");
    expect(html).toContain("If you allow this, Example Client will get the access you choose through this server.");
  });

  it("with offerWrite the page says what writing can and cannot do", async () => {
    const html = await render({ offerWrite: true }).text();
    expect(html).toContain(
      "create and change bills, expenses, contacts and categories, explain bank transactions and attach files",
    );
    expect(html).toContain("It cannot delete anything, send emails, file returns or make payments.");
  });

  it("with offerWrite the client name is still escaped everywhere", async () => {
    const html = await render({ offerWrite: true, clientName: "<script>x</script>" }).text();
    expect(html).not.toContain("<script>");
  });
});
