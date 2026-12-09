import { z } from "zod";
import { InvalidInputError, idString } from "../common";
import type { ToolDef } from "../types";
import { recordResult, WRITE_CREATE } from "./fields";

const RANGES = {
  income: [1, 49],
  cost_of_sales: [96, 199],
  admin_expenses: [200, 399],
  current_assets: [671, 720],
  liabilities: [731, 780],
  equities: [921, 960],
} as const;

type Group = keyof typeof RANGES;

const pad = (n: number) => String(n).padStart(3, "0");

const shape = {
  description: z.string().min(1).describe("Name of the category."),
  nominal_code: idString().describe("Three-digit nominal code, e.g. 285. It must fall in the range for category_group."),
  category_group: z
    .enum(Object.keys(RANGES) as [Group, ...Group[]])
    .describe(
      "income (001 to 049), cost_of_sales (096 to 199), admin_expenses (200 to 399), current_assets (671 to 720), liabilities (731 to 780) or equities (921 to 960).",
    ),
  tax_reporting_name: z.string().optional().describe("Tax reporting name. Only for cost_of_sales and admin_expenses."),
  allowable_for_tax: z.boolean().optional().describe("Whether the category is allowable for tax. Only for cost_of_sales and admin_expenses."),
  auto_sales_tax_rate: z
    .string()
    .optional()
    .describe(
      "The sales tax rate name FreeAgent applies automatically, for example Standard rate, Reduced rate, Zero rate, Exempt or Outside of the scope of VAT. Only for cost_of_sales and admin_expenses.",
    ),
};

export const createCategoryTool: ToolDef<typeof shape> = {
  name: "create_category",
  description:
    "Creates a new accounting category in FreeAgent with a nominal code inside the range for its group. Cannot change or delete categories. Use categories to see existing categories and nominal codes.",
  inputSchema: shape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const { description, nominal_code, category_group, tax_reporting_name, allowable_for_tax, auto_sales_tax_rate } = args;
    const [lo, hi] = RANGES[category_group];
    const n = /^\d{3}$/.test(nominal_code) ? Number(nominal_code) : NaN;
    if (!(n >= lo && n <= hi)) {
      throw new InvalidInputError(`nominal_code for ${category_group} must be between ${pad(lo)} and ${pad(hi)}.`);
    }
    const taxFields = { tax_reporting_name, allowable_for_tax, auto_sales_tax_rate };
    const hasTax = Object.values(taxFields).some((v) => v !== undefined);
    if (hasTax && category_group !== "cost_of_sales" && category_group !== "admin_expenses") {
      throw new InvalidInputError(
        "tax_reporting_name, allowable_for_tax and auto_sales_tax_rate apply only to cost_of_sales and admin_expenses.",
      );
    }
    const category: Record<string, unknown> = { description, nominal_code, category_group };
    for (const [k, v] of Object.entries(taxFields)) if (v !== undefined) category[k] = v;
    const body = await ctx.client.post<unknown>("/categories", { category });
    return recordResult(body, "category");
  },
};
