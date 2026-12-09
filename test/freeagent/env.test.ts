import { apiBase, authorizeUrl, parseFreeAgentEnv, tokenUrl } from "../../src/freeagent/env";

it("defaults an unset environment to sandbox", () => {
  expect(parseFreeAgentEnv(undefined)).toBe("sandbox");
});

it("accepts production and sandbox", () => {
  expect(parseFreeAgentEnv("production")).toBe("production");
  expect(parseFreeAgentEnv("sandbox")).toBe("sandbox");
});

it("rejects any other environment name", () => {
  expect(() => parseFreeAgentEnv("prod")).toThrow();
  expect(() => parseFreeAgentEnv("")).toThrow();
});

it("returns the versioned API base without a trailing slash", () => {
  expect(apiBase("production")).toBe("https://api.freeagent.com/v2");
  expect(apiBase("sandbox")).toBe("https://api.sandbox.freeagent.com/v2");
});

it("builds the OAuth endpoints under the API base", () => {
  expect(authorizeUrl("production")).toBe("https://api.freeagent.com/v2/approve_app");
  expect(authorizeUrl("sandbox")).toBe("https://api.sandbox.freeagent.com/v2/approve_app");
  expect(tokenUrl("production")).toBe("https://api.freeagent.com/v2/token_endpoint");
  expect(tokenUrl("sandbox")).toBe("https://api.sandbox.freeagent.com/v2/token_endpoint");
});
