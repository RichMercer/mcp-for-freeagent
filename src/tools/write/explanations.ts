import { z } from "zod";
import { InvalidInputError, idString, jsonResult, pathId, trimNestedAttachments } from "../common";
import { FreeAgentError } from "../../freeagent/errors";
import { toId } from "../../freeagent/ids";
import type { ToolContext, ToolDef, ToolResult } from "../types";
import { attachmentInput, toFreeAgentAttachment } from "./attachment";
import { date, ecStatus, money, rate, ref, requireSomeField, salesTaxStatus, WRITE_CREATE, WRITE_UPDATE } from "./fields";

type Args = Record<string, unknown>;

const fields = {
  dated_on: date().describe("Date of the explanation, YYYY-MM-DD."),
  gross_value: money().describe("Gross value explained, as a decimal amount, e.g. 120.00. Use a negative amount for money out."),
  description: z.string().describe("Description of the explanation."),
  category: idString().describe("Category nominal code or resource URL, e.g. 285. Use categories to find it."),
  paid_bill: idString().describe("ID or resource URL of a bill this payment settles. Use bills to find it."),
  paid_invoice: idString().describe("ID or resource URL of an invoice this payment settles. Use invoices to find it."),
  transfer_bank_account: idString().describe("ID or resource URL of the bank account this is a transfer to or from. Use bank_accounts to find it."),
  paid_user: idString().describe(
    "ID or resource URL of the user this money was paid to or received from. On its own this is a smart user payment (for example paying back an expense claim); with a category it is that kind of user payment (for example salary or a director's loan). Use users to find it.",
  ),
  foreign_currency_value: money().describe(
    "With paid_bill or paid_invoice in another currency: the amount in that currency that this payment covers, e.g. 100.00.",
  ),
  sales_tax_rate: rate().describe("Sales tax rate as a percentage, e.g. 20."),
  sales_tax_status: salesTaxStatus(),
  ec_status: ecStatus(),
  project: idString().describe("Project ID or resource URL. Use projects to find it."),
  receipt_reference: z.string().describe("Receipt reference for the explanation."),
};

const TARGET_COLLECTIONS: Record<string, string> = {
  category: "categories",
  paid_bill: "bills",
  paid_invoice: "invoices",
  transfer_bank_account: "bank_accounts",
};
const TARGETS = Object.keys(TARGET_COLLECTIONS);
const PLAIN_KEYS = ["dated_on", "gross_value", "description", "foreign_currency_value", "sales_tax_rate", "sales_tax_status", "ec_status", "receipt_reference"];

const ONE_TARGET =
  "Give exactly one of category, paid_bill, paid_invoice or transfer_bank_account, or give paid_user on its own or with a category.";
const ALREADY_EXPLAINED =
  "That bank transaction is already fully explained. Use update_bank_transaction_explanation to change an existing explanation.";

function targetCount(a: Args): number {
  return TARGETS.filter((k) => a[k] !== undefined).length;
}

// paid_user may stand alone or go with a category, but not with a bill, invoice or transfer.
function targetsOk(a: Args, required: boolean): boolean {
  const n = targetCount(a);
  if (a.paid_user === undefined) return required ? n === 1 : n <= 1;
  return n === 0 || (n === 1 && a.category !== undefined);
}

function explanationBody(ctx: ToolContext, a: Args): Args {
  const out: Args = {};
  if (a.bank_transaction !== undefined) out.bank_transaction = ref(ctx, "bank_transactions", a.bank_transaction as string, "bank transaction");
  for (const k of PLAIN_KEYS) if (a[k] !== undefined) out[k] = a[k];
  for (const k of TARGETS) if (a[k] !== undefined) out[k] = ref(ctx, TARGET_COLLECTIONS[k]!, a[k] as string, k.replaceAll("_", " "));
  if (a.paid_user !== undefined) out.paid_user = ref(ctx, "users", a.paid_user as string, "paid user");
  if (a.project !== undefined) out.project = ref(ctx, "projects", a.project as string, "project");
  return out;
}

function explanationRecord(body: unknown): Record<string, unknown> {
  const key = "bank_transaction_explanation";
  const record = body !== null && typeof body === "object" && key in body ? (body as Args)[key] : body;
  const trimmed = trimNestedAttachments(record);
  return trimmed !== null && typeof trimmed === "object" ? (trimmed as Record<string, unknown>) : {};
}

function messageOf(err: unknown): string {
  return err instanceof Error && (err.name === "FreeAgentError" || err instanceof InvalidInputError) ? err.message : "Unexpected error";
}

function attachmentFailure(reason: string): string {
  return `The explanation was created, but the file was not attached: ${reason.replace(/\.$/, "")}. Add it with attach_file.`;
}

const ATTACHMENT_UNCONFIRMED =
  "The explanation was created, but FreeAgent did not confirm whether the file was attached. Check the explanation with bank_transaction_explanations before using attach_file.";

const ATTACHMENT_UNREADABLE =
  "The explanation was created, and FreeAgent probably attached the file but its reply could not be read. Check the explanation with bank_transaction_explanations before using attach_file.";

const createShape = {
  bank_transaction: idString().describe("The bank transaction ID or resource URL to explain. Use bank_transactions to find it."),
  dated_on: fields.dated_on,
  gross_value: fields.gross_value,
  description: fields.description.optional(),
  category: fields.category.optional(),
  paid_bill: fields.paid_bill.optional(),
  paid_invoice: fields.paid_invoice.optional(),
  transfer_bank_account: fields.transfer_bank_account.optional(),
  paid_user: fields.paid_user.optional(),
  foreign_currency_value: fields.foreign_currency_value.optional(),
  sales_tax_rate: fields.sales_tax_rate.optional(),
  sales_tax_status: fields.sales_tax_status.optional(),
  ec_status: fields.ec_status.optional(),
  project: fields.project.optional(),
  receipt_reference: fields.receipt_reference.optional(),
  attachment: attachmentInput.optional().describe("Optional file to attach to the explanation, sent in a second request after it is created."),
};

export const explainBankTransactionTool: ToolDef<typeof createShape> = {
  name: "explain_bank_transaction",
  description:
    "Explains a bank transaction in FreeAgent by categorising it, by linking it to a bill, an invoice or a transfer from another bank account, or as money paid to or received from a user. Give exactly one of category, paid_bill, paid_invoice or transfer_bank_account, or give paid_user on its own or with a category. Refuses a transaction that is already fully explained. Optionally attaches a file in a second request; if that fails, the explanation still exists and the result says so. Cannot delete explanations. Use bank_transactions to find the transaction.",
  inputSchema: createShape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx): Promise<ToolResult> => {
    const a = args as Args;
    if (!targetsOk(a, true)) throw new InvalidInputError(ONE_TARGET);
    const explanation = explanationBody(ctx, a);
    // Prepared first so an invalid or oversized file is refused before any request.
    const attachment = a.attachment === undefined ? undefined : toFreeAgentAttachment(a.attachment as z.infer<typeof attachmentInput>);
    const txId = pathId(a.bank_transaction as string, "bank transaction");
    const tx = await ctx.client.get<Record<string, unknown>>(`/bank_transactions/${txId}`);
    const record = tx !== null && typeof tx === "object" ? tx.bank_transaction : undefined;
    const unexplained =
      record !== null && typeof record === "object" ? Number((record as Args).unexplained_amount) : Number.NaN;
    if (unexplained === 0) throw new InvalidInputError(ALREADY_EXPLAINED);

    const body = await ctx.client.post<unknown>("/bank_transaction_explanations", { bank_transaction_explanation: explanation });
    const created = explanationRecord(body);
    if (attachment === undefined) return jsonResult(created);

    try {
      const url = created.url;
      if (typeof url !== "string") return jsonResult({ ...created, attachment_error: attachmentFailure("FreeAgent did not return the explanation's URL") });
      await ctx.client.post<unknown>(`/bank_transaction_explanations/${toId(url)}/attachments`, { attachments: [attachment] });
      return jsonResult(created);
    } catch (err) {
      const kind = err instanceof FreeAgentError ? err.kind : undefined;
      const note =
        kind === "outcome_unknown"
          ? ATTACHMENT_UNCONFIRMED
          : kind === "accepted_unreadable"
            ? ATTACHMENT_UNREADABLE
            : attachmentFailure(messageOf(err));
      return jsonResult({ ...created, attachment_error: note });
    }
  },
};

const updateShape = {
  id: idString().describe("The bank transaction explanation ID or resource URL. Use bank_transaction_explanations to find it."),
  dated_on: fields.dated_on.optional(),
  gross_value: fields.gross_value.optional(),
  description: fields.description.optional(),
  category: fields.category.optional(),
  paid_bill: fields.paid_bill.optional(),
  paid_invoice: fields.paid_invoice.optional(),
  transfer_bank_account: fields.transfer_bank_account.optional(),
  paid_user: fields.paid_user.optional(),
  foreign_currency_value: fields.foreign_currency_value.optional(),
  sales_tax_rate: fields.sales_tax_rate.optional(),
  sales_tax_status: fields.sales_tax_status.optional(),
  ec_status: fields.ec_status.optional(),
  project: fields.project.optional(),
  receipt_reference: fields.receipt_reference.optional(),
};

export const updateExplanationTool: ToolDef<typeof updateShape> = {
  name: "update_bank_transaction_explanation",
  description:
    "Changes the given fields of an existing bank transaction explanation in FreeAgent; fields not given are left as they are. Give at most one of category, paid_bill, paid_invoice or transfer_bank_account; paid_user may be given alone or with a category. FreeAgent refuses changes to a locked explanation and says why. Cannot delete explanations or change attachments (use attach_file). Use bank_transaction_explanations to find the ID.",
  inputSchema: updateShape,
  annotations: WRITE_UPDATE,
  write: true,
  handler: async (args, ctx): Promise<ToolResult> => {
    const a = args as Args;
    const id = pathId(a.id as string, "bank transaction explanation");
    requireSomeField(a, [...PLAIN_KEYS, ...TARGETS, "paid_user", "project"]);
    if (!targetsOk(a, false)) throw new InvalidInputError(ONE_TARGET);
    const body = await ctx.client.put<unknown>(`/bank_transaction_explanations/${id}`, { bank_transaction_explanation: explanationBody(ctx, a) });
    return jsonResult(explanationRecord(body));
  },
};
