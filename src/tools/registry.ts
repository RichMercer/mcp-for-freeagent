import { accountingReportsTool } from "./accounting_reports";
import { accountingTransactionsTool } from "./accounting_transactions";
import { assetsAndStockTool } from "./assets_and_stock";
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
import { payrollTool } from "./payroll";
import { projectsTool } from "./projects";
import { referenceDataTool } from "./reference_data";
import { taxTool } from "./tax";
import { timeslipsTool } from "./timeslips";
import type { ToolDef } from "./types";
import { usersTool } from "./users";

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
  accountingReportsTool,
  accountingTransactionsTool,
  taxTool,
  payrollTool,
  assetsAndStockTool,
  referenceDataTool,
  disconnectTool,
];
