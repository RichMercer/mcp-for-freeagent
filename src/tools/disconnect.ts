import { jsonResult } from "./common";
import type { ToolDef } from "./types";

export const disconnectTool: ToolDef<Record<string, never>> = {
  name: "disconnect",
  description:
    "Disconnect this MCP client from FreeAgent. Deletes the stored FreeAgent sign-in for this connection; FreeAgent data is not changed. You will need to sign in again to use these tools.",
  inputSchema: {},
  // Destructive: it deletes this connection's sign-in, so clients should ask before running it.
  annotations: { readOnlyHint: false, destructiveHint: true },
  handler: async (_args, ctx) => {
    await ctx.revokeOwnGrant();
    return jsonResult({ disconnected: true });
  },
};
