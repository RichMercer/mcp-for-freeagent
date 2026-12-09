import { z } from "zod";
import { runTool } from "../../src/mcp";
import { getOrList, listResult } from "../../src/tools/common";
import { tools } from "../../src/tools/registry";
import type { ToolDef } from "../../src/tools/types";
import { makeCtx, mockFreeAgent } from "../helpers/mock-freeagent";

describe("tool registry", () => {
  it("registers every tool with a unique snake_case name", () => {
    const names = tools.map((t) => t.name);
    for (const n of names) expect(n).toMatch(/^[a-z_]+$/);
    expect(new Set(names).size).toBe(names.length);
  });

  it("marks every tool except disconnect read only", () => {
    for (const t of tools) {
      expect(t.annotations.readOnlyHint).toBe(t.name !== "disconnect");
    }
  });

  it("publishes input schemas where every property has a single type", () => {
    // A `type` array such as ["string","number"] is legal JSON Schema but is
    // refused or mishandled by clients that map tools onto a single-type dialect.
    const arrayTypes: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
      if (!node || typeof node !== "object") return;
      for (const [k, v] of Object.entries(node)) {
        if (k === "type" && Array.isArray(v)) arrayTypes.push(path);
        walk(v, `${path}.${k}`);
      }
    };
    for (const t of tools) {
      walk(z.toJSONSchema(z.object(t.inputSchema), { io: "input" }), t.name);
    }
    expect(arrayTypes).toEqual([]);
  });

  it("still accepts a numeric ID and reference filter", async () => {
    // The MCP SDK validates arguments against the published schema before the handler runs.
    const bills = tools.find((t) => t.name === "bills")!;
    const args = z.object(bills.inputSchema).parse({ id: 9, contact: 12 });
    expect(args).toMatchObject({ id: "9", contact: "12" });
    const { fetch, calls } = mockFreeAgent({ "/bills/9": { bill: { url: "u" } } });
    const res = await runTool(bills, args, makeCtx(fetch));
    expect(res.isError).toBeUndefined();
    expect(calls[0]!.pathname).toBe("/v2/bills/9");
  });

  it("marks disconnect destructive so clients ask before running it", () => {
    const disconnect = tools.find((t) => t.name === "disconnect")!;
    expect(disconnect.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
  });

  it("returns compact JSON text", async () => {
    const res = await getOrList(makeCtx(mockFreeAgent({ "/bills/9": { bill: { url: "u", n: 1 } } }).fetch), {
      path: "/bills",
      collectionKey: "bills",
      singularKey: "bill",
      query: {},
      limit: 100,
      id: 9,
    });
    expect(res.content[0]!.text).toBe('{"url":"u","n":1}');
  });
});

describe("getOrList", () => {
  const spec = { path: "/bills", collectionKey: "bills", singularKey: "bill", query: {}, limit: 100 };

  it("with id calls /path/:id and unwraps singularKey", async () => {
    const { fetch, calls } = mockFreeAgent({ "/bills/9": { bill: { url: "u", total_value: "1.00" } } });
    const res = await getOrList(makeCtx(fetch), { ...spec, id: 9 });
    expect(calls.map((u) => u.pathname)).toEqual(["/v2/bills/9"]);
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "u", total_value: "1.00" });
  });

  it("accepts a resource URL as id", async () => {
    const { fetch, calls } = mockFreeAgent({ "/bills/9": { bill: { id: 9 } } });
    const res = await getOrList(makeCtx(fetch), { ...spec, id: "https://api.freeagent.com/v2/bills/9" });
    expect(calls[0]!.pathname).toBe("/v2/bills/9");
    expect(res.isError).toBeUndefined();
  });

  it("returns an error result for an invalid id without calling the API", async () => {
    const { fetch, calls } = mockFreeAgent({});
    const res = await getOrList(makeCtx(fetch), { ...spec, id: "../x" });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("That ID is not a valid FreeAgent ID or URL.");
    expect(calls).toHaveLength(0);
  });

  it("without id lists and applies trim", async () => {
    const { fetch } = mockFreeAgent({ "/bills": { bills: [{ id: 1, secret: "x" }] } });
    const res = await getOrList(makeCtx(fetch), {
      ...spec,
      trim: (t) => ({ id: (t as { id: number }).id }),
    });
    const out = JSON.parse(res.content[0]!.text);
    expect(out.items).toEqual([{ id: 1 }]);
    expect(out.truncated).toBe(false);
    expect(out.hint).toBeUndefined();
  });
});

describe("listResult", () => {
  it("adds a hint when truncated", () => {
    const res = listResult({ items: [1], total: 5, truncated: true, scanned: 1 });
    expect(JSON.parse(res.content[0]!.text).hint).toBe(
      "More records exist; narrow the date range or raise limit (max 1000).",
    );
  });
});

describe("runTool", () => {
  it("converts thrown FreeAgentError into isError result", async () => {
    const { fetch } = mockFreeAgent({ "/company": () => new Response("{}", { status: 403 }) });
    const tool: ToolDef<Record<string, never>> = {
      name: "t",
      description: "t",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      handler: async (_a, ctx) => {
        await ctx.client.get("/company");
        return { content: [] };
      },
    };
    const res = await runTool(tool, {}, makeCtx(fetch));
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("permission");
  });

  it("hides unexpected error details", async () => {
    const tool: ToolDef<Record<string, never>> = {
      name: "t",
      description: "t",
      inputSchema: {},
      annotations: { readOnlyHint: true },
      handler: async () => {
        throw new Error("secret detail");
      },
    };
    const res = await runTool(tool, {}, makeCtx(mockFreeAgent({}).fetch));
    expect(res).toEqual({ content: [{ type: "text", text: "Unexpected error" }], isError: true });
  });
});

describe("disconnect", () => {
  it("calls revokeOwnGrant and confirms", async () => {
    const ctx = makeCtx(mockFreeAgent({}).fetch);
    const tool = tools.find((t) => t.name === "disconnect")!;
    const res = await runTool(tool, {}, ctx);
    expect(ctx.revokeOwnGrant).toHaveBeenCalledOnce();
    expect(res.isError).toBeUndefined();
    expect(JSON.parse(res.content[0]!.text)).toEqual({ disconnected: true });
  });
});

describe("buildMcpServer", () => {
  it("builds without throwing", async () => {
    const { buildMcpServer } = await import("../../src/mcp");
    expect(buildMcpServer(makeCtx(mockFreeAgent({}).fetch))).toBeDefined();
  });
});
