import { z } from "zod";
import { InvalidInputError, idString, pathId } from "../common";
import { toId } from "../../freeagent/ids";
import type { ToolContext, ToolDef } from "../types";
import { attachmentInput, toFreeAgentAttachment } from "./attachment";
import { date, ecStatus, money, rate, recordResult, recurring, recurringEndDate, ref, requireSomeField, salesTaxStatus, WRITE_CREATE } from "./fields";

const itemFields = {
  description: z.string().min(1).describe("What the item is for."),
  total_value: money().describe("Total value of the item as a decimal amount, e.g. 120.00."),
  category: idString().describe("Category nominal code or resource URL, e.g. 285. Use categories to find it."),
  sales_tax_rate: rate().describe("Sales tax rate as a percentage, e.g. 20."),
  sales_tax_status: salesTaxStatus(),
  manual_sales_tax_amount: money().describe("Sales tax amount to use instead of the calculated one, e.g. 20.01, so it matches the supplier's invoice."),
  quantity: rate().describe("Quantity, e.g. 1 or 2.5."),
  unit: z.string().describe("Unit of the quantity, e.g. hours."),
  project: idString().describe("Project ID or resource URL. Use projects to find it."),
};

const ITEM_KEYS = ["description", "total_value", "category", "sales_tax_rate", "sales_tax_status", "manual_sales_tax_amount", "quantity", "unit", "project"];

const createItem = z.strictObject({
  ...itemFields,
  category: itemFields.category.optional(),
  sales_tax_rate: itemFields.sales_tax_rate.optional(),
  sales_tax_status: itemFields.sales_tax_status.optional(),
  manual_sales_tax_amount: itemFields.manual_sales_tax_amount.optional(),
  quantity: itemFields.quantity.optional(),
  unit: itemFields.unit.optional(),
  project: itemFields.project.optional(),
});

const updateItem = z.strictObject({
  url: z.string().optional().describe("URL of an existing item to change. Leave out to add a new item."),
  description: itemFields.description.optional(),
  total_value: itemFields.total_value.optional(),
  category: itemFields.category.optional(),
  sales_tax_rate: itemFields.sales_tax_rate.optional(),
  sales_tax_status: itemFields.sales_tax_status.optional(),
  manual_sales_tax_amount: itemFields.manual_sales_tax_amount.optional(),
  quantity: itemFields.quantity.optional(),
  unit: itemFields.unit.optional(),
  project: itemFields.project.optional(),
});

const billFields = {
  reference: z.string().describe("The supplier's bill reference."),
  dated_on: date().describe("Bill date, YYYY-MM-DD."),
  due_on: date().describe("Due date, YYYY-MM-DD."),
  payment_reference: z
    .string()
    .regex(/^[A-Za-z0-9 ]{1,18}$/, "Use 1 to 18 letters, digits or spaces")
    .describe("Payment reference, up to 18 letters, digits or spaces."),
  currency: z.string().regex(/^[A-Z]{3}$/, "Use a 3-letter uppercase code, e.g. GBP").describe("Currency code, e.g. GBP."),
  comments: z.string().describe("Comments on the bill."),
  project: idString().describe("Project ID or resource URL. Use projects to find it."),
  input_total_values_inc_tax: z.boolean().describe("True if item total_value amounts include sales tax."),
  ec_status: ecStatus(),
  recurring: recurring("bill"),
  recurring_end_date: recurringEndDate("bill"),
};

const OPTIONAL_KEYS = ["payment_reference", "currency", "comments", "project", "input_total_values_inc_tax", "ec_status", "recurring", "recurring_end_date"];

type Args = Record<string, unknown>;

function itemBody(ctx: ToolContext, item: Args): Args {
  const out: Args = {};
  for (const k of ITEM_KEYS) {
    const v = item[k];
    if (v === undefined) continue;
    if (k === "category") out[k] = ref(ctx, "categories", v as string, "category");
    else if (k === "project") out[k] = ref(ctx, "projects", v as string, "project");
    else out[k] = v;
  }
  return out;
}

function billBody(ctx: ToolContext, a: Args, items: Args[] | undefined): Args {
  const out: Args = {};
  if (a.contact !== undefined) out.contact = ref(ctx, "contacts", a.contact as string, "contact");
  for (const k of ["reference", "dated_on", "due_on"]) if (a[k] !== undefined) out[k] = a[k];
  for (const k of OPTIONAL_KEYS) {
    if (a[k] === undefined) continue;
    out[k] = k === "project" ? ref(ctx, "projects", a[k] as string, "project") : a[k];
  }
  if (items) out.bill_items = items;
  return out;
}

const contactField = idString().describe("Supplier contact ID or resource URL. Use contacts to find it.");
const itemsDescription = "Bill items, 1 to 40.";

const createShape = {
  contact: contactField,
  reference: billFields.reference,
  dated_on: billFields.dated_on,
  due_on: billFields.due_on,
  bill_items: z.array(createItem).min(1).max(40).describe(itemsDescription),
  payment_reference: billFields.payment_reference.optional(),
  currency: billFields.currency.optional(),
  comments: billFields.comments.optional(),
  project: billFields.project.optional(),
  input_total_values_inc_tax: billFields.input_total_values_inc_tax.optional(),
  ec_status: billFields.ec_status.optional(),
  recurring: billFields.recurring.optional(),
  recurring_end_date: billFields.recurring_end_date.optional(),
  attachment: attachmentInput.optional().describe("Optional file to attach (for example the supplier's invoice), sent in the same request."),
};

export const createBillTool: ToolDef<typeof createShape> = {
  name: "create_bill",
  description:
    "Creates a new bill from a supplier in FreeAgent, with 1 to 40 items, optionally set to repeat, and optionally attaches a file in the same request. Cannot delete bills. Use contacts and categories to find the IDs.",
  inputSchema: createShape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const a = args as Args;
    const items = (a.bill_items as Args[]).map((i) => itemBody(ctx, i));
    const bill = billBody(ctx, a, items);
    if (a.attachment !== undefined) bill.attachment = toFreeAgentAttachment(a.attachment as z.infer<typeof attachmentInput>);
    const body = await ctx.client.post<unknown>("/bills", { bill });
    return recordResult(body, "bill");
  },
};

const updateShape = {
  id: idString().describe("The bill ID or resource URL. Use bills to find the ID."),
  contact: contactField.optional(),
  reference: billFields.reference.optional(),
  dated_on: billFields.dated_on.optional(),
  due_on: billFields.due_on.optional(),
  bill_items: z.array(updateItem).min(1).max(40).optional().describe(`${itemsDescription} An item with a url changes that item; an item without a url is added as a new item.`),
  payment_reference: billFields.payment_reference.optional(),
  currency: billFields.currency.optional(),
  comments: billFields.comments.optional(),
  project: billFields.project.optional(),
  input_total_values_inc_tax: billFields.input_total_values_inc_tax.optional(),
  ec_status: billFields.ec_status.optional(),
  recurring: billFields.recurring.optional(),
  recurring_end_date: billFields.recurring_end_date.optional(),
};

const BAD_ITEM_URL = "That bill item URL is not a FreeAgent URL.";

function itemUrl(url: string | undefined): string {
  if (url === undefined) return "";
  if (!url.includes("://")) throw new InvalidInputError(BAD_ITEM_URL);
  try {
    toId(url);
  } catch {
    throw new InvalidInputError(BAD_ITEM_URL);
  }
  return url;
}

export const updateBillTool: ToolDef<typeof updateShape> = {
  name: "update_bill",
  description:
    "Changes the given fields of an existing bill in FreeAgent; fields not given are left as they are. In bill_items, an item with a url changes that item, and items without a url are added each time the tool runs, so running it twice with the same new items adds them twice. Cannot delete bills or items, or change attachments. Use bills to find the ID and item URLs.",
  inputSchema: updateShape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const a = args as Args;
    const id = pathId(args.id, "bill");
    requireSomeField(a, ["contact", "reference", "dated_on", "due_on", "bill_items", ...OPTIONAL_KEYS]);
    const items = (a.bill_items as Args[] | undefined)?.map((i) => ({ url: itemUrl(i.url as string | undefined), ...itemBody(ctx, i) }));
    const body = await ctx.client.put<unknown>(`/bills/${id}`, { bill: billBody(ctx, a, items) });
    return recordResult(body, "bill");
  },
};
