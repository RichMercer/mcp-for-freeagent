import { z } from "zod";
import { getOrList, idParam, limitParam } from "./common";
import type { ToolDef } from "./types";

const KINDS = {
  capital_assets: { path: "/capital_assets", key: "capital_assets", one: "capital_asset" },
  capital_asset_types: { path: "/capital_asset_types", key: "capital_asset_types", one: "capital_asset_type" },
  stock_items: { path: "/stock_items", key: "stock_items", one: "stock_item" },
  price_list_items: { path: "/price_list_items", key: "price_list_items", one: "price_list_item" },
  hire_purchases: { path: "/hire_purchases", key: "hire_purchases", one: "hire_purchase" },
  properties: { path: "/properties", key: "properties", one: "property" },
} as const;

const shape = {
  kind: z
    .enum(Object.keys(KINDS) as [keyof typeof KINDS, ...(keyof typeof KINDS)[]])
    .describe(
      "capital_assets, capital_asset_types, stock_items, price_list_items, hire_purchases (UK companies) or properties (UK unincorporated landlords).",
    ),
  id: idParam,
  view: z.enum(["all", "disposed", "disposable"]).optional().describe("capital_assets only: all (default), disposed or disposable."),
  include_history: z.boolean().optional().describe("capital_assets only: include each asset's history."),
  sort: z
    .string()
    .regex(/^-?(created_at|updated_at|description|code)$/, "Use created_at, updated_at, description or code, optionally prefixed with -")
    .optional()
    .describe("stock_items (created_at, description, updated_at) and price_list_items (created_at, code, updated_at) only. Prefix with - for descending."),
  limit: limitParam,
};

export const assetsAndStockTool: ToolDef<typeof shape> = {
  name: "assets_and_stock",
  description:
    "Capital assets and their types, stock items, price list items, hire purchases and properties, chosen with kind, or one record by id. Requires FreeAgent access level: Banking (capital_assets), Invoices, Estimates and Files (stock_items, price_list_items), Bills (hire_purchases), Tax, Accounting and Users (properties) or Full Access (capital_asset_types).",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    const k = KINDS[a.kind];
    const query =
      a.kind === "capital_assets"
        ? { view: a.view, include_history: a.include_history }
        : a.kind === "stock_items" || a.kind === "price_list_items"
          ? { sort: a.sort }
          : {};
    return getOrList(ctx, { path: k.path, collectionKey: k.key, singularKey: k.one, id: a.id, query, limit: a.limit });
  },
};
