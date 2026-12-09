import { z } from "zod";
import { toResourceUrl } from "../freeagent/ids";
import { dateParams, getOrList, idParam, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z.enum(["credit_notes", "reconciliations"]).default("credit_notes").describe("credit_notes (default) or reconciliations."),
  id: idParam,
  view: z
    .string()
    .optional()
    .describe(
      "Credit notes only: all (default), recent_open_or_overdue, open, overdue, open_or_overdue, draft, refunded, last_N_months (for example last_3_months).",
    ),
  contact: z.union([z.string(), z.number()]).optional().describe("Credit notes only: contact ID or URL."),
  project: z.union([z.string(), z.number()]).optional().describe("Credit notes only: project ID or URL."),
  sort: z
    .string()
    .regex(/^-?(created_at|updated_at)$/, "Use created_at or updated_at, optionally prefixed with -")
    .optional()
    .describe("Credit notes only: created_at (default) or updated_at. Prefix with - for descending."),
  nested_credit_note_items: z.boolean().optional().describe("Credit notes only: include items in each credit note."),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const creditNotesTool: ToolDef<typeof shape> = {
  name: "credit_notes",
  description:
    "Sales credit notes (default) or credit note reconciliations (kind reconciliations), or one by id. Credit notes filter by view, contact, project and sort; reconciliations filter by date range. Requires FreeAgent access level: Estimates and Invoices.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    if (a.kind === "reconciliations") {
      return getOrList(ctx, {
        path: "/credit_note_reconciliations",
        collectionKey: "credit_note_reconciliations",
        singularKey: "credit_note_reconciliation",
        id: a.id,
        query: { from_date: a.from_date, to_date: a.to_date, updated_since: a.updated_since },
        limit: a.limit,
      });
    }
    return getOrList(ctx, {
      path: "/credit_notes",
      collectionKey: "credit_notes",
      singularKey: "credit_note",
      id: a.id,
      query: {
        view: a.view,
        contact: a.contact === undefined ? undefined : toResourceUrl(ctx.env, "contacts", a.contact),
        project: a.project === undefined ? undefined : toResourceUrl(ctx.env, "projects", a.project),
        sort: a.sort,
        nested_credit_note_items: a.nested_credit_note_items,
        updated_since: a.updated_since,
      },
      limit: a.limit,
    });
  },
};
