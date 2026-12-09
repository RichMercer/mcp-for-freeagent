import { companyTool } from "./company";
import { contactsTool } from "./contacts";
import { creditNotesTool } from "./credit_notes";
import { disconnectTool } from "./disconnect";
import { estimatesTool } from "./estimates";
import { invoicesTool } from "./invoices";
import { projectsTool } from "./projects";
import { timeslipsTool } from "./timeslips";
import type { ToolDef } from "./types";
import { usersTool } from "./users";

// Later tool modules are imported and appended here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const tools: ToolDef<any>[] = [
  companyTool,
  usersTool,
  contactsTool,
  projectsTool,
  timeslipsTool,
  invoicesTool,
  estimatesTool,
  creditNotesTool,
  disconnectTool,
];
