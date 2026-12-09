import { z } from "zod";
import {
  dateParams,
  errorResult,
  getOrList,
  idParam,
  InvalidInputError,
  limitParam,
  listResult,
  refParam,
  resourceFilter,
  trimNestedAttachments,
  updatedSinceParam,
} from "./common";
import type { ToolDef } from "./types";

const MAX_SCAN_PAGES = 20;

const shape = {
  id: idParam,
  bank_account: refParam("Bank account ID or URL. Required unless id is given."),
  has_attachment: z
    .boolean()
    .optional()
    .describe(
      "true keeps only explanations with attachments, false only those without. Scans up to 2,000 explanations (20 pages), so a date range makes it faster. Ignored when id is given.",
    ),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

type Explanation = { attachment?: unknown; attachments?: unknown };

// FreeAgent's documentation shows a single attachment object; an attachments array is accepted as well.
function hasAttachment(e: Explanation): boolean {
  const single = e.attachment !== null && typeof e.attachment === "object" && !Array.isArray(e.attachment);
  return single || (Array.isArray(e.attachments) && e.attachments.length > 0);
}

export const bankTransactionExplanationsTool: ToolDef<typeof shape> = {
  name: "bank_transaction_explanations",
  description:
    "How bank transactions were categorised, for one bank account, or one explanation by id. Filter by date range, updated_since and whether an attachment is present. Requires FreeAgent access level: Banking.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    const bank_account = resourceFilter(ctx, "bank_accounts", a.bank_account, "bank account");
    if (a.id === undefined && bank_account === undefined) {
      return errorResult(new InvalidInputError("bank_account is required unless id is given."));
    }
    const query = { bank_account, from_date: a.from_date, to_date: a.to_date, updated_since: a.updated_since };
    if (a.id !== undefined || a.has_attachment === undefined) {
      return getOrList(ctx, {
        path: "/bank_transaction_explanations",
        collectionKey: "bank_transaction_explanations",
        singularKey: "bank_transaction_explanation",
        id: a.id,
        query,
        limit: a.limit,
        trim: trimNestedAttachments,
      });
    }
    const want = a.has_attachment;
    const result = await ctx.client.list<Explanation>(
      "/bank_transaction_explanations",
      "bank_transaction_explanations",
      query,
      a.limit,
      (e) => hasAttachment(e) === want,
      MAX_SCAN_PAGES,
    );
    return listResult(
      result,
      trimNestedAttachments,
      result.stoppedBy === "maxPages"
        ? "Scan limit reached before all explanations were checked; use a narrower date range (it scans faster)."
        : "More matching explanations may exist; use a narrower date range or a higher limit (max 1000).",
    );
  },
};
