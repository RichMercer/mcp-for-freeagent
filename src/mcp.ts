import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { VERSION } from "./version";
import { errorResult, InvalidInputError } from "./tools/common";
import { tools } from "./tools/registry";
import { writeTools } from "./tools/write/registry";
import type { ToolContext, ToolDef, ToolResult } from "./tools/types";

// Thrown errors become isError results. FreeAgentError and InvalidInputError messages are surfaced; other errors get a generic message.
export async function runTool<S extends z.ZodRawShape>(
  tool: ToolDef<S>,
  args: z.infer<z.ZodObject<S>>,
  ctx: ToolContext,
): Promise<ToolResult> {
  // Write tools are not registered without write access, but a client may still call one by a cached name.
  if (tool.write && !ctx.canWrite) {
    return errorResult(new InvalidInputError("Write access is not enabled for this connection."));
  }
  try {
    return await tool.handler(args, ctx);
  } catch (err) {
    return errorResult(err);
  }
}

export interface ToolRegistration {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tool: ToolDef<any>;
  inputSchema: z.ZodObject;
}

// The tools this connection may see: every read tool, plus the write tools when ctx.canWrite.
// Write tools reject unknown fields, so a misspelt field is an error rather than silently dropped.
export function toolRegistrations(
  ctx: ToolContext,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readList: ToolDef<any>[] = tools,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  writeList: ToolDef<any>[] = writeTools,
): ToolRegistration[] {
  const read = readList.map((tool) => ({ tool, inputSchema: z.object(tool.inputSchema) }));
  if (!ctx.canWrite) return read;
  return [...read, ...writeList.map((tool) => ({ tool, inputSchema: z.strictObject(tool.inputSchema) }))];
}

export function buildMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "mcp-for-freeagent", version: VERSION });
  for (const { tool, inputSchema } of toolRegistrations(ctx)) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema,
        annotations: tool.annotations,
      },
      (args) => runTool(tool, args, ctx),
    );
  }
  return server;
}
