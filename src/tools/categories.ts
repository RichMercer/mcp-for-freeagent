import { z } from "zod";
import { errorResult, InvalidInputError, jsonResult } from "./common";
import type { ToolDef } from "./types";

const GROUPS = ["admin_expenses_categories", "cost_of_sales_categories", "income_categories", "general_categories"] as const;

const shape = {
  group: z.enum(GROUPS).optional().describe("Return only one group of categories. Omit for all groups."),
};

export const categoriesTool: ToolDef<typeof shape> = {
  name: "categories",
  description:
    "Accounting categories grouped as admin expenses, cost of sales, income and general. Optionally return a single group. Requires FreeAgent access level: My Money.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ group }, ctx) => {
    const body = await ctx.client.get<Record<string, unknown>>("/categories");
    if (group === undefined) return jsonResult(body);
    if (body === null || typeof body !== "object" || !(group in body)) {
      return errorResult(new InvalidInputError("That category group was not in the response."));
    }
    return jsonResult(body[group]);
  },
};
