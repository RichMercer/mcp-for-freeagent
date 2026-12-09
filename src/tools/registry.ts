import { attachmentsTool } from "./attachments";
import { bankAccountsTool } from "./bank_accounts";
import { bankTransactionExplanationsTool } from "./bank_transaction_explanations";
import { bankTransactionsTool } from "./bank_transactions";
import { billsTool } from "./bills";
import { categoriesTool } from "./categories";
import { companyTool } from "./company";
import { contactsTool } from "./contacts";
import { creditNotesTool } from "./credit_notes";
import { disconnectTool } from "./disconnect";
import { estimatesTool } from "./estimates";
import { expensesTool } from "./expenses";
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
  billsTool,
  expensesTool,
  bankAccountsTool,
  bankTransactionsTool,
  bankTransactionExplanationsTool,
  attachmentsTool,
  categoriesTool,
  disconnectTool,
];
