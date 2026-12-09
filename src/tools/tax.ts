import { z } from "zod";
import { errorResult, getOrList, idParam, InvalidInputError, jsonResult, limitParam, pathId, refParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z
    .enum([
      "vat_returns",
      "sales_tax_periods",
      "corporation_tax_returns",
      "self_assessment_returns",
      "income_tax_summary",
      "mtd_income_tax_returns",
      "final_accounts_reports",
    ])
    .describe(
      "vat_returns, sales_tax_periods (US and Universal companies), corporation_tax_returns, self_assessment_returns (needs user), income_tax_summary (needs user; Self Assessment and MTD years), mtd_income_tax_returns (needs user), final_accounts_reports.",
    ),
  user: refParam("User ID or URL. Required for self_assessment_returns, income_tax_summary and mtd_income_tax_returns."),
  period_ends_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .optional()
    .describe("Return one filing by its period end date, YYYY-MM-DD. Not used by sales_tax_periods or income_tax_summary."),
  id: idParam.describe("sales_tax_periods only: a period ID or URL."),
  limit: limitParam,
};

const USER_KINDS = new Set(["self_assessment_returns", "income_tax_summary", "mtd_income_tax_returns"]);

export const taxTool: ToolDef<typeof shape> = {
  name: "tax",
  description:
    "VAT, sales tax, corporation tax, Self Assessment, Making Tax Digital income tax and final accounts filings, chosen with kind. Use period_ends_on to fetch a single filing. Requires FreeAgent access level: Tax, Accounting and Users (sales_tax_periods needs Estimates and Invoices).",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    let user: string | undefined;
    if (USER_KINDS.has(a.kind)) {
      if (a.user === undefined) return errorResult(new InvalidInputError(`user is required for kind ${a.kind}.`));
      user = pathId(a.user, "user");
    }
    const one = async (path: string, key: string) => {
      const body = await ctx.client.get<Record<string, unknown>>(path);
      return jsonResult(body !== null && typeof body === "object" && key in body ? body[key] : body);
    };
    const wanted = a.period_ends_on;
    const company = (path: string, listKey: string, singularKey: string) =>
      wanted !== undefined
        ? one(`${path}/${wanted}`, singularKey)
        : getOrList(ctx, { path, collectionKey: listKey, singularKey, query: {}, limit: a.limit });

    switch (a.kind) {
      case "vat_returns":
        return company("/vat_returns", "vat_returns", "vat_return");
      case "corporation_tax_returns":
        return company("/corporation_tax_returns", "corporation_tax_returns", "corporation_tax_return");
      case "final_accounts_reports":
        return company("/final_accounts_reports", "final_accounts_reports", "final_accounts_report");
      case "sales_tax_periods":
        return getOrList(ctx, {
          path: "/sales_tax_periods",
          collectionKey: "sales_tax_periods",
          singularKey: "sales_tax_period",
          id: a.id,
          query: {},
          limit: a.limit,
        });
      case "self_assessment_returns":
        return wanted !== undefined
          ? one(`/users/${user}/self_assessment_returns/${wanted}`, "self_assessment_return")
          : getOrList(ctx, {
              path: `/users/${user}/self_assessment_returns`,
              collectionKey: "self_assessment_returns",
              singularKey: "self_assessment_return",
              query: {},
              limit: a.limit,
            });
      case "mtd_income_tax_returns":
        return wanted !== undefined
          ? one(`/users/${user}/income_tax/mtd/${wanted}`, "income_tax_return")
          : getOrList(ctx, {
              path: `/users/${user}/income_tax/mtd`,
              collectionKey: "income_tax_returns",
              singularKey: "income_tax_return",
              query: {},
              limit: a.limit,
            });
      case "income_tax_summary":
        return getOrList(ctx, {
          path: `/users/${user}/income_tax`,
          collectionKey: "income_tax_returns",
          singularKey: "income_tax_return",
          query: {},
          limit: a.limit,
        });
    }
  },
};
