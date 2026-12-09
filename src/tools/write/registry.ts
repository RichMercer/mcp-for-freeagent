import type { ToolDef } from "../types";
import { attachFileTool } from "./attach_file";
import { createBillTool, updateBillTool } from "./bills";
import { createCategoryTool } from "./categories";
import { explainBankTransactionTool, updateExplanationTool } from "./explanations";
import { createExpenseTool, updateExpenseTool } from "./expenses";
import { createJournalSetTool } from "./journals";
import { createContactTool, updateContactTool } from "./contacts";

// Tools that change data in FreeAgent. Registered only for a connection with write access (see buildMcpServer).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const writeTools: ToolDef<any>[] = [
  createContactTool,
  updateContactTool,
  createCategoryTool,
  attachFileTool,
  createBillTool,
  updateBillTool,
  createExpenseTool,
  updateExpenseTool,
  explainBankTransactionTool,
  updateExplanationTool,
  createJournalSetTool,
];
