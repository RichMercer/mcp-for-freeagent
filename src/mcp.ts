import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { VERSION } from "./version";
import { errorResult } from "./tools/common";
import { tools } from "./tools/registry";
import type { ToolContext, ToolDef, ToolResult } from "./tools/types";

// Thrown errors become isError results; only FreeAgentError messages are surfaced.
export async function runTool<S extends z.ZodRawShape>(
  tool: ToolDef<S>,
  args: z.infer<z.ZodObject<S>>,
  ctx: ToolContext,
): Promise<ToolResult> {
  try {
    return await tool.handler(args, ctx);
  } catch (err) {
    return errorResult(err);
  }
}

export function buildMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer({ name: "mcp-for-freeagent", version: VERSION });
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: z.object(tool.inputSchema),
        annotations: tool.annotations,
      },
      (args) => runTool(tool, args, ctx),
    );
  }
  return server;
}
