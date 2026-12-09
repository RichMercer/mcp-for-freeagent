import { z } from "zod";
import { dateParams, getOrList, idParam, limitParam, updatedSinceParam, refParam, resourceFilter } from "./common";
import type { ToolDef } from "./types";


const shape = {
  id: idParam,
  view: z.enum(["all", "unbilled", "running"]).optional().describe("all (default), unbilled or running timers."),
  user: refParam("User ID or URL."),
  task: refParam("Task ID or URL."),
  project: refParam("Project ID or URL."),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const timeslipsTool: ToolDef<typeof shape> = {
  name: "timeslips",
  description:
    "Time entries, or one timeslip by id. Filter by view, user, task, project, date range and updated_since. Requires FreeAgent access level: Time.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ id, view, user, task, project, from_date, to_date, updated_since, limit }, ctx) =>
    getOrList(ctx, {
      path: "/timeslips",
      collectionKey: "timeslips",
      singularKey: "timeslip",
      id,
      query: {
        view,
        from_date,
        to_date,
        updated_since,
        user: resourceFilter(ctx, "users", user, "user"),
        task: resourceFilter(ctx, "tasks", task, "task"),
        project: resourceFilter(ctx, "projects", project, "project"),
      },
      limit,
    }),
};
