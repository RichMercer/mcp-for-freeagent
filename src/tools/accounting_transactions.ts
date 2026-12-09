import { z } from "zod";
import { dateParams, getOrList, idParam, jsonResult, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z
    .enum(["transactions", "journal_sets", "opening_balances"])
    .default("transactions")
    .describe("transactions: ledger transactions (default). journal_sets: manual journals. opening_balances: the opening balances journal set."),
  id: idParam,
  nominal_code: z.string().optional().describe("transactions only: nominal code filter, for example 359 or 750-1."),
  tag: z.string().optional().describe("journal_sets only: filter by tag."),
  ...dateParams,
  updated_since: updatedSinceParam.describe("journal_sets only: records updated at or after this ISO 8601 timestamp."),
  limit: limitParam,
};

export const accountingTransactionsTool: ToolDef<typeof shape> = {
  name: "accounting_transactions",
  description:
    "Ledger transactions (default), manual journal sets, or the opening balances journal, or one record by id. Transaction periods must be 12 months or less. Requires FreeAgent access level: Tax, Accounting and Users.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    if (a.kind === "opening_balances") {
      const body = await ctx.client.get<Record<string, unknown>>("/journal_sets/opening_balances");
      return jsonResult(body !== null && typeof body === "object" && "journal_set" in body ? body.journal_set : body);
    }
    if (a.kind === "journal_sets") {
      return getOrList(ctx, {
        path: "/journal_sets",
        collectionKey: "journal_sets",
        singularKey: "journal_set",
        id: a.id,
        query: { from_date: a.from_date, to_date: a.to_date, updated_since: a.updated_since, tag: a.tag },
        limit: a.limit,
      });
    }
    return getOrList(ctx, {
      path: "/accounting/transactions",
      collectionKey: "transactions",
      singularKey: "transaction",
      id: a.id,
      query: { from_date: a.from_date, to_date: a.to_date, nominal_code: a.nominal_code },
      limit: a.limit,
    });
  },
};
