import { userIdFor } from "../../src/auth/types";

describe("userIdFor", () => {
  it("is the first 32 lowercase hex chars of SHA-256 of the user URL", async () => {
    const url = "https://api.freeagent.com/v2/users/1";
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url)));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(await userIdFor(url)).toBe(hex.slice(0, 32));
    expect(await userIdFor(url)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("differs per user and is stable", async () => {
    const a = await userIdFor("https://api.freeagent.com/v2/users/1");
    expect(await userIdFor("https://api.freeagent.com/v2/users/1")).toBe(a);
    expect(await userIdFor("https://api.freeagent.com/v2/users/2")).not.toBe(a);
  });
});
