import { z } from "zod";
import {
  dateParams,
  errorResult,
  getOrList,
  idParam,
  InvalidInputError,
  limitParam,
  refParam,
  resourceFilter,
  updatedSinceParam,
} from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  bank_account: refParam("Bank account ID or URL. Required unless id is given."),
  view: z
    .enum(["all", "unexplained", "explained", "manual", "imported", "marked_for_review"])
    .optional()
    .describe("all (default), unexplained, explained, manual, imported or marked_for_review."),
  last_uploaded: z.boolean().optional().describe("true returns only transactions from the most recently uploaded statement."),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const bankTransactionsTool: ToolDef<typeof shape> = {
  name: "bank_transactions",
  description:
    "Transactions in one bank account, or one transaction by id. Filter by view, date range, updated_since and last_uploaded. Requires FreeAgent access level: Banking.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    const bank_account = resourceFilter(ctx, "bank_accounts", a.bank_account, "bank account");
    if (a.id === undefined && bank_account === undefined) {
      return errorResult(new InvalidInputError("bank_account is required unless id is given."));
    }
    return getOrList(ctx, {
      path: "/bank_transactions",
      collectionKey: "bank_transactions",
      singularKey: "bank_transaction",
      id: a.id,
      query: {
        bank_account,
        view: a.view,
        last_uploaded: a.last_uploaded,
        from_date: a.from_date,
        to_date: a.to_date,
        updated_since: a.updated_since,
      },
      limit: a.limit,
    });
  },
};
