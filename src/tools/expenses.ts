import { z } from "zod";
import { dateParams, getOrList, idParam, limitParam, refParam, resourceFilter, trimNestedAttachments, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  view: z.enum(["recent", "recurring"]).optional().describe("recent or recurring expenses. Omit for all."),
  project: refParam("Project ID or URL."),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const expensesTool: ToolDef<typeof shape> = {
  name: "expenses",
  description:
    "Expense claims and receipts, or one expense by id. Filter by view, project, date range and updated_since. Requires FreeAgent access level: My Money.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) =>
    getOrList(ctx, {
      path: "/expenses",
      collectionKey: "expenses",
      singularKey: "expense",
      id: a.id,
      query: {
        view: a.view,
        project: resourceFilter(ctx, "projects", a.project, "project"),
        from_date: a.from_date,
        to_date: a.to_date,
        updated_since: a.updated_since,
      },
      limit: a.limit,
      trim: trimNestedAttachments,
    }),
};
