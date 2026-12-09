import { z } from "zod";
import { toResourceUrl } from "../freeagent/ids";
import { dateParams, getOrList, idParam, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const ref = (what: string) => z.union([z.string(), z.number()]).optional().describe(`${what} ID or URL.`);

const shape = {
  id: idParam,
  view: z.enum(["all", "unbilled", "running"]).optional().describe("all (default), unbilled or running timers."),
  user: ref("User"),
  task: ref("Task"),
  project: ref("Project"),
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
        user: user === undefined ? undefined : toResourceUrl(ctx.env, "users", user),
        task: task === undefined ? undefined : toResourceUrl(ctx.env, "tasks", task),
        project: project === undefined ? undefined : toResourceUrl(ctx.env, "projects", project),
      },
      limit,
    }),
};
