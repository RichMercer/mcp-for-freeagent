import { toId, toResourceUrl } from "../../src/freeagent/ids";

it("returns a bare numeric ID unchanged", () => {
  expect(toId("123")).toBe("123");
  expect(toId(123)).toBe("123");
});

it("returns a bare ID containing hyphens unchanged", () => {
  expect(toId("609-1")).toBe("609-1");
});

it("extracts the ID from a production resource URL", () => {
  expect(toId("https://api.freeagent.com/v2/contacts/123")).toBe("123");
});

it("extracts the ID from a sandbox resource URL", () => {
  expect(toId("https://api.sandbox.freeagent.com/v2/categories/609-1")).toBe("609-1");
});

it("ignores trailing slashes and query strings on a URL", () => {
  expect(toId("https://api.freeagent.com/v2/contacts/123/")).toBe("123");
  expect(toId("https://api.freeagent.com/v2/contacts/123?view=all")).toBe("123");
  expect(toId("https://api.freeagent.com/v2/contacts/123/?view=all")).toBe("123");
});

it("rejects URLs on any other host", () => {
  expect(() => toId("https://evil.example/v2/contacts/1")).toThrow();
  expect(() => toId("https://api.freeagent.com.evil.example/v2/contacts/1")).toThrow();
});

it("rejects URLs that are not https", () => {
  expect(() => toId("http://api.freeagent.com/v2/contacts/1")).toThrow();
});

it("rejects an empty value", () => {
  expect(() => toId("")).toThrow();
});

it("rejects a bare value that is not a plain ID", () => {
  expect(() => toId("12 3")).toThrow();
  expect(() => toId("1/2")).toThrow();
  expect(() => toId("1.5")).toThrow();
});

it("builds a resource URL in the sandbox", () => {
  expect(toResourceUrl("sandbox", "contacts", 5)).toBe(
    "https://api.sandbox.freeagent.com/v2/contacts/5",
  );
});

it("builds a resource URL in production", () => {
  expect(toResourceUrl("production", "invoices", "609-1")).toBe(
    "https://api.freeagent.com/v2/invoices/609-1",
  );
});
