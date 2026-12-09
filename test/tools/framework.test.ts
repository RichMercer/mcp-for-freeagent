import { z } from "zod";
import { runTool, toolRegistrations } from "../../src/mcp";
import { getOrList, listResult } from "../../src/tools/common";
import { tools } from "../../src/tools/registry";
import type { ToolContext, ToolDef } from "../../src/tools/types";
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

// A stand-in write tool, so the write gate is tested before any real write tool exists.
function stubWriteTool(handler: ToolDef<{ name: z.ZodString }>["handler"]): ToolDef<{ name: z.ZodString }> {
  return {
    name: "stub_write",
    description: "stub",
    inputSchema: { name: z.string() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    write: true,
    handler,
  };
}

describe("write gate", () => {
  it("runTool refuses a write tool when canWrite is false and makes no FreeAgent request", async () => {
    const { fetch, requests } = mockFreeAgent({ "POST /contacts": { contact: { url: "u" } } });
    const handler = vi.fn(async (_a: { name: string }, ctx: ToolContext) => {
      await ctx.client.post("/contacts", { contact: {} });
      return { content: [] };
    });
    const res = await runTool(stubWriteTool(handler), { name: "x" }, makeCtx(fetch));
    expect(res).toEqual({
      content: [{ type: "text", text: "Write access is not enabled for this connection." }],
      isError: true,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(requests).toHaveLength(0);
  });

  it("runTool runs a write tool when canWrite is true", async () => {
    const handler = vi.fn(async () => ({ content: [{ type: "text" as const, text: "ok" }] }));
    const res = await runTool(stubWriteTool(handler), { name: "x" }, makeCtx(mockFreeAgent({}).fetch, { canWrite: true }));
    expect(res.isError).toBeUndefined();
    expect(handler).toHaveBeenCalledOnce();
  });

  it("makeCtx defaults to no write access and the sandbox user 1", () => {
    const ctx = makeCtx(mockFreeAgent({}).fetch);
    expect(ctx.canWrite).toBe(false);
    expect(ctx.userUrl).toBe("https://api.sandbox.freeagent.com/v2/users/1");
    const custom = makeCtx(mockFreeAgent({}).fetch, { canWrite: true, userUrl: "https://api.sandbox.freeagent.com/v2/users/7" });
    expect(custom.canWrite).toBe(true);
    expect(custom.userUrl).toBe("https://api.sandbox.freeagent.com/v2/users/7");
  });

  it("buildMcpServer lists write tools only when canWrite", () => {
    const stub = stubWriteTool(async () => ({ content: [] }));
    const off = toolRegistrations(makeCtx(mockFreeAgent({}).fetch), tools, [stub]);
    expect(off.map((r) => r.tool.name)).toEqual(tools.map((t) => t.name));
    const on = toolRegistrations(makeCtx(mockFreeAgent({}).fetch, { canWrite: true }), tools, [stub]);
    expect(on.map((r) => r.tool.name)).toEqual([...tools.map((t) => t.name), "stub_write"]);
  });

  it("registers write tools with a strict schema and read tools with the usual one", () => {
    const stub = stubWriteTool(async () => ({ content: [] }));
    const regs = toolRegistrations(makeCtx(mockFreeAgent({}).fetch, { canWrite: true }), tools, [stub]);
    const write = regs.find((r) => r.tool.name === "stub_write")!;
    expect(write.inputSchema.safeParse({ name: "a" }).success).toBe(true);
    expect(write.inputSchema.safeParse({ name: "a", extra: 1 }).success).toBe(false);
    const bills = regs.find((r) => r.tool.name === "bills")!;
    expect(bills.inputSchema.safeParse({ id: "9", extra: 1 }).success).toBe(true);
  });

  it("every registered write tool is flagged write and every read tool is not", async () => {
    const { writeTools } = await import("../../src/tools/write/registry");
    for (const t of writeTools) expect(t.write).toBe(true);
    for (const t of tools) expect(t.write).toBeUndefined();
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
