import { z } from "zod";
import { InvalidInputError, idString, pathId } from "../common";
import type { ToolContext, ToolDef } from "../types";
import { attachmentInput, toFreeAgentAttachment } from "./attachment";
import {
  date,
  ecStatus,
  money,
  rate,
  recordResult,
  recurring,
  recurringEndDate,
  ref,
  requireSomeField,
  salesTaxStatus,
  WRITE_CREATE,
  WRITE_UPDATE,
} from "./fields";

const mileageInput = z.strictObject({
  miles: rate().describe("Miles travelled, e.g. 40."),
  vehicle_type: z
    .enum(["Car", "Motorcycle", "Bicycle"])
    .describe("Car, Motorcycle or Bicycle."),
  engine_type: z
    .enum([
      "Petrol",
      "Diesel",
      "LPG",
      "Electric",
      "Electric (Home charger)",
      "Electric (Public charger)",
    ])
    .optional()
    .describe(
      "Engine type: Petrol, Diesel, LPG, Electric, Electric (Home charger) or Electric (Public charger).",
    ),
  engine_size: z
    .string()
    .optional()
    .describe("Engine size band, e.g. 1401-2000cc."),
  reclaim: z
    .boolean()
    .optional()
    .describe(
      "Reclaim the mileage at HMRC approved rates (default true). Set false only to record the miles for rebilling without paying the claimant.",
    ),
});

const fields = {
  dated_on: date().describe("Expense date, YYYY-MM-DD."),
  description: z.string().min(1).describe("What the expense is for."),
  category: idString().describe(
    "Category nominal code or resource URL, e.g. 285. Use categories to find it. Not used for mileage.",
  ),
  gross_value: money().describe(
    "Gross value as a decimal amount, e.g. -12.50. A negative value is a payment owed to the person claiming (an ordinary expense they paid for); a positive value is a refund due from them. Not used for mileage.",
  ),
  mileage: mileageInput.describe(
    "Mileage claim. Give this instead of category and gross_value.",
  ),
  sales_tax_rate: rate().describe("Sales tax rate as a percentage, e.g. 20."),
  sales_tax_status: salesTaxStatus(),
  ec_status: ecStatus(),
  manual_sales_tax_amount: money().describe(
    "Sales tax amount to use instead of the calculated one, e.g. 2.08.",
  ),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Use a 3-letter uppercase code, e.g. GBP")
    .describe("Currency code, e.g. GBP."),
  receipt_reference: z.string().describe("Receipt reference."),
  project: idString().describe(
    "Project ID or resource URL. Use projects to find it.",
  ),
  recurring: recurring("expense"),
  recurring_end_date: recurringEndDate("expense"),
};

const createShape = {
  user: idString()
    .optional()
    .describe(
      "User ID or resource URL the expense is for. Defaults to the connected user. Use users to find it.",
    ),
  dated_on: fields.dated_on,
  description: fields.description,
  category: fields.category.optional(),
  gross_value: fields.gross_value.optional(),
  mileage: fields.mileage.optional(),
  sales_tax_rate: fields.sales_tax_rate.optional(),
  manual_sales_tax_amount: fields.manual_sales_tax_amount.optional(),
  currency: fields.currency.optional(),
  receipt_reference: fields.receipt_reference.optional(),
  project: fields.project.optional(),
  sales_tax_status: fields.sales_tax_status.optional(),
  ec_status: fields.ec_status.optional(),
  recurring: fields.recurring.optional(),
  recurring_end_date: fields.recurring_end_date.optional(),
  attachment: attachmentInput
    .optional()
    .describe("Optional receipt to attach, sent in the same request."),
};

const updateShape = {
  id: idString().describe(
    "The expense ID or resource URL. Use expenses to find the ID.",
  ),
  dated_on: fields.dated_on.optional(),
  description: fields.description.optional(),
  category: fields.category.optional(),
  gross_value: fields.gross_value.optional(),
  mileage: fields.mileage.optional(),
  sales_tax_rate: fields.sales_tax_rate.optional(),
  manual_sales_tax_amount: fields.manual_sales_tax_amount.optional(),
  currency: fields.currency.optional(),
  receipt_reference: fields.receipt_reference.optional(),
  project: fields.project.optional(),
  sales_tax_status: fields.sales_tax_status.optional(),
  ec_status: fields.ec_status.optional(),
  recurring: fields.recurring.optional(),
  recurring_end_date: fields.recurring_end_date.optional(),
};

type Args = Record<string, unknown>;

// Derived from the schemas so a field cannot be added there and silently dropped from the request.
const createKeys = Object.keys(createShape).filter((k) => k !== "attachment");
const updateKeys = Object.keys(updateShape).filter((k) => k !== "id");

function expenseBody(ctx: ToolContext, a: Args, keys: string[]): Args {
  const out: Args = {};
  for (const k of keys) {
    const v = a[k];
    if (v === undefined) continue;
    if (k === "user") out.user = ref(ctx, "users", v as string, "user");
    else if (k === "category")
      out.category = ref(ctx, "categories", v as string, "category");
    else if (k === "project")
      out.project = ref(ctx, "projects", v as string, "project");
    else if (k === "mileage") {
      const m = v as z.infer<typeof mileageInput>;
      out.category = "Mileage";
      out.mileage = m.miles;
      out.vehicle_type = m.vehicle_type;
      if (m.engine_type !== undefined) out.engine_type = m.engine_type;
      if (m.engine_size !== undefined) out.engine_size = m.engine_size;
      // FreeAgent defaults to 0 (rebill only, nothing reclaimed); 1 reclaims at AMAP rates.
      out.reclaim_mileage = m.reclaim === false ? 0 : 1;
    } else out[k] = v;
  }
  return out;
}

function refuseBoth(a: Args): void {
  if (
    a.mileage !== undefined &&
    (a.category !== undefined || a.gross_value !== undefined)
  ) {
    throw new InvalidInputError(
      "Give either category and gross_value, or mileage, not both.",
    );
  }
}

export const createExpenseTool: ToolDef<typeof createShape> = {
  name: "create_expense",
  description:
    "Creates a new expense in FreeAgent, for the connected user unless user is given, and optionally attaches a receipt in the same request. Give category and gross_value, or mileage for a mileage claim (reclaimed at HMRC approved rates unless reclaim is false). Can be set to repeat. Cannot delete expenses. Use categories and users to find the IDs.",
  inputSchema: createShape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const a = args as Args;
    refuseBoth(a);
    if (
      a.mileage === undefined &&
      (a.category === undefined || a.gross_value === undefined)
    ) {
      throw new InvalidInputError("Give category and gross_value, or mileage.");
    }
    const expense = expenseBody(
      ctx,
      { ...a, user: a.user ?? ctx.userUrl },
      createKeys,
    );
    if (a.attachment !== undefined)
      expense.attachment = toFreeAgentAttachment(
        a.attachment as z.infer<typeof attachmentInput>,
      );
    const body = await ctx.client.post<unknown>("/expenses", { expense });
    return recordResult(body, "expense");
  },
};

export const updateExpenseTool: ToolDef<typeof updateShape> = {
  name: "update_expense",
  description:
    "Changes the given fields of an existing expense in FreeAgent; fields not given are left as they are. Cannot change the user or attachment, or delete expenses. Use expenses to find the ID.",
  inputSchema: updateShape,
  annotations: WRITE_UPDATE,
  write: true,
  handler: async (args, ctx) => {
    const a = args as Args;
    const id = pathId(args.id, "expense");
    requireSomeField(a, updateKeys);
    refuseBoth(a);
    const body = await ctx.client.put<unknown>(`/expenses/${id}`, {
      expense: expenseBody(ctx, a, updateKeys),
    });
    return recordResult(body, "expense");
  },
};
