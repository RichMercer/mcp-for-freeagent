import { z } from "zod";
import { getOrList, idParam, limitParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z.enum(["accounts", "feeds"]).default("accounts").describe("accounts (default) or bank feeds."),
  id: idParam,
  view: z
    .enum(["standard_bank_accounts", "credit_card_accounts", "paypal_accounts"])
    .optional()
    .describe("Accounts only: standard_bank_accounts, credit_card_accounts or paypal_accounts."),
  limit: limitParam,
};

export const bankAccountsTool: ToolDef<typeof shape> = {
  name: "bank_accounts",
  description:
    "Bank accounts (accounts, default) or bank feeds (feeds), or one by id. Accounts can be filtered by view. Requires FreeAgent access level: Banking.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) =>
    a.kind === "feeds"
      ? getOrList(ctx, { path: "/bank_feeds", collectionKey: "bank_feeds", singularKey: "bank_feed", id: a.id, query: {}, limit: a.limit })
      : getOrList(ctx, {
          path: "/bank_accounts",
          collectionKey: "bank_accounts",
          singularKey: "bank_account",
          id: a.id,
          query: { view: a.view },
          limit: a.limit,
        }),
};
