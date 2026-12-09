import { z } from "zod";
import { getOrList, idParam, limitParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  view: z
    .enum(["all", "staff", "active_staff", "advisors", "active_advisors"])
    .optional()
    .describe("Which users to list: all (default), staff, active_staff, advisors, active_advisors."),
  limit: limitParam,
};

export const usersTool: ToolDef<typeof shape> = {
  name: "users",
  description:
    "Users on the FreeAgent account (staff and accountants), or one user by id. Filter with view. Requires FreeAgent access level: Tax, Accounting and Users.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ id, view, limit }, ctx) =>
    getOrList(ctx, { path: "/users", collectionKey: "users", singularKey: "user", id, query: { view }, limit }),
};
