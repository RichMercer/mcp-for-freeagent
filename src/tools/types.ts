import type { z } from "zod";
import type { FreeAgentClient } from "../freeagent/client";
import type { FreeAgentEnv } from "../freeagent/env";

export interface ToolContext {
  client: FreeAgentClient;
  env: FreeAgentEnv;
  revokeOwnGrant: () => Promise<void>;
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export interface ToolDef<S extends z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: S;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolResult>;
}
