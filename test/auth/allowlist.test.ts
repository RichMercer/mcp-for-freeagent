import { checkAccess } from "../../src/auth/allowlist";
import { makeEnv as env } from "./helpers";

describe("checkAccess", () => {
  it("matches the allowlist case-insensitively and ignores surrounding spaces", () => {
    expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: " Me@Example.com , b@x.io " }), "me@example.COM ")).toEqual({ allowed: true });
    expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: " Me@Example.com , b@x.io " }), "b@x.io")).toEqual({ allowed: true });
  });

  it("refuses an address that is not listed", () => {
    expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: "me@example.com" }), "other@example.com")).toEqual({
      allowed: false,
      reason: "not_listed",
    });
  });

  it("fails closed when nothing is configured", () => {
    expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: "" }), "a@b.c")).toEqual({ allowed: false, reason: "not_configured" });
    expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: " , " }), "a@b.c")).toEqual({ allowed: false, reason: "not_configured" });
    expect(checkAccess(env(), "a@b.c")).toEqual({ allowed: false, reason: "not_configured" });
  });

  it("allows anyone only when ALLOW_ANY_FREEAGENT_USER is exactly true", () => {
    expect(checkAccess(env({ ALLOW_ANY_FREEAGENT_USER: "true" }), "a@b.c")).toEqual({ allowed: true });
    expect(checkAccess(env({ ALLOW_ANY_FREEAGENT_USER: "yes" }), "a@b.c").allowed).toBe(false);
    expect(checkAccess(env({ ALLOW_ANY_FREEAGENT_USER: "TRUE" }), "a@b.c").allowed).toBe(false);
  });

  it("refuses an empty email even when the allowlist has an empty entry", () => {
    expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: "me@example.com," }), "  ").allowed).toBe(false);
  });
});
