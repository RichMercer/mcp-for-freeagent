import { errorResult, idString, InvalidInputError, jsonResult } from "./common";
import { toId } from "../freeagent/ids";
import type { ToolDef } from "./types";

const shape = {
  id: idString().describe("Attachment ID or resource URL."),
};

export const attachmentsTool: ToolDef<typeof shape> = {
  name: "attachments",
  description:
    "One attachment's metadata and short-lived download links, by id. Attachment IDs appear on bills, expenses and bank transaction explanations. Requires FreeAgent access level: the same as the item the file is attached to.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ id }, ctx) => {
    let clean: string;
    try {
      clean = toId(id);
    } catch {
      return errorResult(new InvalidInputError("That ID is not a valid FreeAgent ID or URL."));
    }
    const body = await ctx.client.get<Record<string, unknown>>(`/attachments/${clean}`);
    return jsonResult(body !== null && typeof body === "object" && "attachment" in body ? body.attachment : body);
  },
};
