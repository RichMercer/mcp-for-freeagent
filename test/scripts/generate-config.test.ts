import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without type declarations
import { generateConfig, parseJsonc } from "../../scripts/generate-wrangler-config.mjs";

const base = {
  name: "mcp-for-freeagent",
  main: "src/index.ts",
  kv_namespaces: [{ binding: "OAUTH_KV", id: "REPLACED_AT_DEPLOY" }],
  vars: { FREEAGENT_ENV: "sandbox", PUBLIC_URL: "REPLACED_AT_DEPLOY" },
};
const vars = {
  WORKER_NAME: "my-freeagent",
  OAUTH_KV_ID: "abc123",
  PUBLIC_URL: "https://mcp.example.com",
  FREEAGENT_ENV: "production",
};

describe("generateConfig", () => {
  it("replaces name, KV id and vars", () => {
    const out = generateConfig(base, vars);
    expect(out.name).toBe("my-freeagent");
    expect(out.main).toBe("src/index.ts");
    expect(out.kv_namespaces).toEqual([{ binding: "OAUTH_KV", id: "abc123" }]);
    expect(out.vars).toEqual({
      FREEAGENT_ENV: "production",
      PUBLIC_URL: "https://mcp.example.com",
      ENABLE_WRITE_TOOLS: "false",
    });
    expect(base.name).toBe("mcp-for-freeagent");
  });

  it("throws naming the missing variable", () => {
    expect(() => generateConfig(base, { ...vars, OAUTH_KV_ID: "" })).toThrow(/OAUTH_KV_ID/);
    expect(() => generateConfig(base, { ...vars, WORKER_NAME: undefined })).toThrow(/WORKER_NAME/);
  });

  it("rejects FREEAGENT_ENV other than production or sandbox", () => {
    expect(() => generateConfig(base, { ...vars, FREEAGENT_ENV: "staging" })).toThrow(/FREEAGENT_ENV/);
  });

  it("rejects PUBLIC_URL that is not https", () => {
    expect(() => generateConfig(base, { ...vars, PUBLIC_URL: "http://mcp.example.com" })).toThrow(/PUBLIC_URL/);
    expect(() => generateConfig(base, { ...vars, PUBLIC_URL: "not a url" })).toThrow(/PUBLIC_URL/);
  });

  it("rejects PUBLIC_URL that is not a bare origin, as the Worker does", () => {
    expect(() => generateConfig(base, { ...vars, PUBLIC_URL: "https://mcp.example.com/mcp" })).toThrow(/PUBLIC_URL/);
    expect(() => generateConfig(base, { ...vars, PUBLIC_URL: "https://MCP.example.com" })).toThrow(/PUBLIC_URL/);
    expect(() => generateConfig(base, { ...vars, PUBLIC_URL: "https://mcp.example.com?x=1" })).toThrow(/PUBLIC_URL/);
  });

  it("accepts PUBLIC_URL with trailing slashes and writes it without them", () => {
    expect(generateConfig(base, { ...vars, PUBLIC_URL: "https://mcp.example.com//" }).vars.PUBLIC_URL).toBe(
      "https://mcp.example.com",
    );
  });

  it("ENABLE_WRITE_TOOLS unset or empty (an unset GitHub variable arrives as an empty string) becomes \"false\"", () => {
    expect(generateConfig(base, vars).vars.ENABLE_WRITE_TOOLS).toBe("false");
    expect(generateConfig(base, { ...vars, ENABLE_WRITE_TOOLS: "" }).vars.ENABLE_WRITE_TOOLS).toBe("false");
    expect(generateConfig(base, { ...vars, ENABLE_WRITE_TOOLS: undefined }).vars.ENABLE_WRITE_TOOLS).toBe("false");
  });

  it("ENABLE_WRITE_TOOLS \"true\" and \"false\" pass through", () => {
    expect(generateConfig(base, { ...vars, ENABLE_WRITE_TOOLS: "true" }).vars.ENABLE_WRITE_TOOLS).toBe("true");
    expect(generateConfig(base, { ...vars, ENABLE_WRITE_TOOLS: "false" }).vars.ENABLE_WRITE_TOOLS).toBe("false");
  });

  it("any other ENABLE_WRITE_TOOLS value throws", () => {
    for (const value of ["TRUE", "yes", "1", " true", "on"]) {
      expect(() => generateConfig(base, { ...vars, ENABLE_WRITE_TOOLS: value })).toThrow(
        'ENABLE_WRITE_TOOLS must be "true" or "false"',
      );
    }
  });

  it("never emits ALLOWED_FREEAGENT_EMAILS as a var", () => {
    const withLeak = { ...base, vars: { ...base.vars, ALLOWED_FREEAGENT_EMAILS: "a@b.c" } };
    expect(generateConfig(withLeak, vars).vars).not.toHaveProperty("ALLOWED_FREEAGENT_EMAILS");
  });
});

describe("parseJsonc", () => {
  it("strips comments and trailing commas but leaves strings alone", () => {
    const text = `// head
{
  /* block */
  "url": "https://x.example/a//b", // trailing
  "s": "has /* not a comment */ and \\" quote",
  "list": [1, 2,],
}`;
    expect(parseJsonc(text)).toEqual({
      url: "https://x.example/a//b",
      s: 'has /* not a comment */ and " quote',
      list: [1, 2],
    });
  });
});
