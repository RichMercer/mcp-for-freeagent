import { z } from "zod";
import { InvalidInputError, idString } from "../common";
import type { ToolContext, ToolDef } from "../types";
import { date, money, recordResult, ref, WRITE_CREATE } from "./fields";

const entry = z.strictObject({
  category: idString().describe("Category nominal code or resource URL, e.g. 907. Use categories to find it."),
  debit_value: money().describe("Debit as a decimal amount, e.g. 120.00. Use a negative amount for a credit, e.g. -120.00."),
  description: z.string().optional().describe("Description of this entry."),
  user: idString()
    .optional()
    .describe("User ID or resource URL. Required for user categories, such as a director's loan account or capital introduced. Use users to find it."),
  capital_asset_type: idString()
    .optional()
    .describe("Capital asset type ID or resource URL. Required for capital asset categories 601 to 607."),
});

const shape = {
  dated_on: date().describe("Date of the journal, YYYY-MM-DD."),
  description: z.string().min(1).describe("What the journal is for."),
  journal_entries: z
    .array(entry)
    .min(2)
    .max(100)
    .describe("Journal entries, 2 to 100. The debit_value amounts must add up to exactly zero."),
};

type Entry = z.infer<typeof entry>;

// Exact sum in pence; money() already limits amounts to two decimal places.
export function toPence(value: string): number {
  const negative = value.startsWith("-");
  const [whole, frac = ""] = value.replace(/^-/, "").split(".");
  const pence = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return negative ? -pence : pence;
}

function entryBody(ctx: ToolContext, e: Entry): Record<string, unknown> {
  const out: Record<string, unknown> = {
    category: ref(ctx, "categories", e.category, "category"),
    debit_value: e.debit_value,
  };
  if (e.description !== undefined) out.description = e.description;
  if (e.user !== undefined) out.user = ref(ctx, "users", e.user, "user");
  if (e.capital_asset_type !== undefined) out.capital_asset_type = ref(ctx, "capital_asset_types", e.capital_asset_type, "capital asset type");
  return out;
}

export const createJournalSetTool: ToolDef<typeof shape> = {
  name: "create_journal_set",
  description:
    "Creates a manual journal in FreeAgent: a set of entries on one date that move amounts between categories. A positive debit_value is a debit and a negative one a credit, and they must add up to exactly zero. Journals change the accounts directly with no bill, expense or bank transaction behind them, so confirm the categories and amounts with the person first. Cannot journal to or from bank accounts, change opening balances, or edit or delete journals. Use categories and users to find the IDs, and accounting_transactions with kind journal_sets to see existing journals.",
  inputSchema: shape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const entries = args.journal_entries as Entry[];
    if (entries.some((e) => toPence(e.debit_value) === 0)) {
      throw new InvalidInputError("Every journal entry needs a non-zero debit_value.");
    }
    const total = entries.reduce((sum, e) => sum + toPence(e.debit_value), 0);
    if (total !== 0) {
      const sum = `${total < 0 ? "-" : ""}${(Math.abs(total) / 100).toFixed(2)}`;
      throw new InvalidInputError(`The journal entries add up to ${sum}, not zero, so nothing was sent. Check the amounts and signs.`);
    }
    // tag is never sent: FreeAgent makes tagged journal sets read-only in its app.
    const journal_set = {
      dated_on: args.dated_on,
      description: args.description,
      journal_entries: entries.map((e) => entryBody(ctx, e)),
    };
    const body = await ctx.client.post<unknown>("/journal_sets", { journal_set });
    return recordResult(body, "journal_set");
  },
};
