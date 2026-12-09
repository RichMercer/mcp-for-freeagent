import type { z } from "zod";
import type { FreeAgentClient } from "../freeagent/client";
import type { FreeAgentEnv } from "../freeagent/env";

export interface ToolContext {
  client: FreeAgentClient;
  env: FreeAgentEnv;
  revokeOwnGrant: () => Promise<void>;
  // True only when the deployment switch, the grant's scope and the grant's props all allow writes.
  canWrite: boolean;
  // The FreeAgent user URL of the person who granted this connection.
  userUrl: string;
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export interface ToolDef<S extends z.ZodRawShape> {
  name: string;
  description: string;
  inputSchema: S;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
  // Marks a tool that changes data in FreeAgent; it runs only when ctx.canWrite is true.
  write?: true;
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolResult>;
}
