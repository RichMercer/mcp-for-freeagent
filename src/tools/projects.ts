import { z } from "zod";
import { toResourceUrl } from "../freeagent/ids";
import { getOrList, idParam, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z.enum(["projects", "tasks"]).default("projects").describe("projects (default) or tasks."),
  id: idParam,
  view: z
    .string()
    .optional()
    .describe("Projects: active, completed, cancelled or hidden. Tasks: all (default), active, completed or hidden."),
  contact: z.union([z.string(), z.number()]).optional().describe("Projects only: contact ID or URL."),
  project: z.union([z.string(), z.number()]).optional().describe("Tasks only: project ID or URL."),
  sort: z
    .string()
    .optional()
    .describe(
      "Projects: name (default), contact_name, contact_display_name, created_at, updated_at. Tasks: name (default), project, billing_rate, created_at, updated_at. Prefix with - for descending.",
    ),
  updated_since: updatedSinceParam.describe("Tasks only: records updated at or after this date or ISO 8601 timestamp."),
  limit: limitParam,
};

export const projectsTool: ToolDef<typeof shape> = {
  name: "projects",
  description:
    "Projects (default) or their tasks, chosen with kind, or one record by id. Projects filter by view, contact and sort; tasks filter by view, project, sort and updated_since. Requires FreeAgent access level: Contacts and Projects (projects) or Time (tasks).",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ kind, id, view, contact, project, sort, updated_since, limit }, ctx) => {
    if (kind === "tasks") {
      return getOrList(ctx, {
        path: "/tasks",
        collectionKey: "tasks",
        singularKey: "task",
        id,
        query: {
          view,
          sort,
          updated_since,
          project: project === undefined ? undefined : toResourceUrl(ctx.env, "projects", project),
        },
        limit,
      });
    }
    return getOrList(ctx, {
      path: "/projects",
      collectionKey: "projects",
      singularKey: "project",
      id,
      query: {
        view,
        sort,
        contact: contact === undefined ? undefined : toResourceUrl(ctx.env, "contacts", contact),
      },
      limit,
    });
  },
};
