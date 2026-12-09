import { z } from "zod";
import { jsonResult } from "./common";
import type { ToolDef } from "./types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const REPORTS = {
  profit_and_loss: "/accounting/profit_and_loss/summary",
  balance_sheet: "/accounting/balance_sheet",
  balance_sheet_opening_balances: "/accounting/balance_sheet/opening_balances",
  trial_balance: "/accounting/trial_balance/summary",
  trial_balance_opening_balances: "/accounting/trial_balance/summary/opening_balances",
  cashflow: "/cashflow",
} as const;

const shape = {
  report: z
    .enum(Object.keys(REPORTS) as [keyof typeof REPORTS, ...(keyof typeof REPORTS)[]])
    .describe(
      "Which report: profit_and_loss, balance_sheet, trial_balance, cashflow, or the balance_sheet_opening_balances and trial_balance_opening_balances variants (which take no dates).",
    ),
  from_date: z.string().regex(DATE, "Use YYYY-MM-DD").optional().describe("Start date, YYYY-MM-DD. Used by profit_and_loss, trial_balance and cashflow."),
  to_date: z.string().regex(DATE, "Use YYYY-MM-DD").optional().describe("End date, YYYY-MM-DD. Used by profit_and_loss, trial_balance and cashflow."),
  accounting_period: z
    .string()
    .regex(/^\d{4}\/\d{2}$/, "Use the form 2022/23")
    .optional()
    .describe("profit_and_loss only: accounting period such as 2022/23."),
  as_at_date: z.string().regex(DATE, "Use YYYY-MM-DD").optional().describe("balance_sheet only: report date, YYYY-MM-DD."),
};

export const accountingReportsTool: ToolDef<typeof shape> = {
  name: "accounting_reports",
  description:
    "Financial reports: profit and loss summary, balance sheet, trial balance summary or cashflow, chosen with report. Returns the FreeAgent report unchanged. Requires FreeAgent access level: Tax, Accounting and Users (cashflow needs Banking).",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    let query: Record<string, string | undefined> = {};
    if (a.report === "profit_and_loss") {
      query = { from_date: a.from_date, to_date: a.to_date, accounting_period: a.accounting_period };
    } else if (a.report === "balance_sheet") {
      query = { as_at_date: a.as_at_date };
    } else if (a.report === "trial_balance" || a.report === "cashflow") {
      query = { from_date: a.from_date, to_date: a.to_date };
    }
    return jsonResult(await ctx.client.get(REPORTS[a.report], query));
  },
};
