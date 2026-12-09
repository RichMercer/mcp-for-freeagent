import { disconnectTool } from "./disconnect";
import type { ToolDef } from "./types";

// Later tool modules are imported and appended here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const tools: ToolDef<any>[] = [disconnectTool];
