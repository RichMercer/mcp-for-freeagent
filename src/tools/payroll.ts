import { z } from "zod";
import { errorResult, getOrList, InvalidInputError, jsonResult, limitParam, refParam, resourceFilter } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z
    .enum(["periods", "period", "profiles"])
    .default("periods")
    .describe("periods: all periods and payments for a year (default). period: payslips for one period (needs period). profiles: employee payroll profiles."),
  year: z.number().int().min(2000).max(2100).optional().describe("Payroll year-end, for example 2026 for April 2025 to March 2026. Required."),
  period: z.number().int().min(0).max(11).optional().describe("Period number, 0 to 11. Required for kind period."),
  user: refParam("profiles only: restrict to one user (ID or URL)."),
  limit: limitParam,
};

export const payrollTool: ToolDef<typeof shape> = {
  name: "payroll",
  description:
    "UK payroll: the periods and payments for a payroll year, the payslips in one period, or employee payroll profiles. Requires FreeAgent access level: Tax and Limited Accounting.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    if (a.year === undefined) return errorResult(new InvalidInputError("year is required for payroll (the payroll year-end, for example 2026)."));
    if (a.kind === "period") {
      if (a.period === undefined) return errorResult(new InvalidInputError("period (0 to 11) is required for kind period."));
      return jsonResult(await ctx.client.get(`/payroll/${a.year}/${a.period}`));
    }
    if (a.kind === "profiles") {
      return getOrList(ctx, {
        path: `/payroll_profiles/${a.year}`,
        collectionKey: "profiles",
        singularKey: "profile",
        query: { user: resourceFilter(ctx, "users", a.user, "user") },
        limit: a.limit,
      });
    }
    return jsonResult(await ctx.client.get(`/payroll/${a.year}`));
  },
};
