import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { WRITE_CREATE } from "../../../src/tools/write/fields";
import { createJournalSetTool, toPence } from "../../../src/tools/write/journals";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

const BASE = "https://api.sandbox.freeagent.com/v2";
const post = { "POST /journal_sets": { journal_set: { url: `${BASE}/journal_sets/1` } } };

async function run(args: Record<string, unknown>) {
  const { fetch, requests } = mockFreeAgent(post);
  const parsed = z.strictObject(createJournalSetTool.inputSchema).parse(args);
  const res = await runTool(createJournalSetTool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

const base = { dated_on: "2026-03-31", description: "Year end accrual" };
const balanced = [
  { category: 285, debit_value: 120, description: "Accountancy" },
  { category: 796, debit_value: "-120.00" },
];

describe("create_journal_set", () => {
  it("posts the set with category URLs and decimal string values", async () => {
    const { res, requests } = await run({ ...base, journal_entries: balanced });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url.pathname).toBe("/v2/journal_sets");
    expect(requests[0]!.body).toEqual({
      journal_set: {
        dated_on: "2026-03-31",
        description: "Year end accrual",
        journal_entries: [
          { category: `${BASE}/categories/285`, debit_value: "120", description: "Accountancy" },
          { category: `${BASE}/categories/796`, debit_value: "-120.00" },
        ],
      },
    });
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: `${BASE}/journal_sets/1` });
  });

  it("converts user and capital_asset_type to URLs", async () => {
    const { requests } = await run({
      ...base,
      journal_entries: [
        { category: 907, debit_value: "50", user: 2 },
        { category: 601, debit_value: "-50", capital_asset_type: 3 },
      ],
    });
    const entries = (requests[0]!.body as { journal_set: { journal_entries: Record<string, unknown>[] } }).journal_set.journal_entries;
    expect(entries[0]!.user).toBe(`${BASE}/users/2`);
    expect(entries[1]!.capital_asset_type).toBe(`${BASE}/capital_asset_types/3`);
  });

  it("refuses entries that do not add up to zero, with no request", async () => {
    const { res, requests } = await run({
      ...base,
      journal_entries: [
        { category: 285, debit_value: "100.01" },
        { category: 796, debit_value: "-100" },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("The journal entries add up to 0.01, not zero, so nothing was sent. Check the amounts and signs.");
    expect(requests).toHaveLength(0);
  });

  it("reports a negative imbalance with its sign", async () => {
    const { res } = await run({
      ...base,
      journal_entries: [
        { category: 285, debit_value: "10" },
        { category: 796, debit_value: "-12.5" },
      ],
    });
    expect(res.content[0]!.text).toContain("add up to -2.50,");
  });

  it("balances amounts that floating point would not, such as 0.1 + 0.2 - 0.3", async () => {
    const { res, requests } = await run({
      ...base,
      journal_entries: [
        { category: 285, debit_value: "0.1" },
        { category: 286, debit_value: "0.2" },
        { category: 796, debit_value: "-0.3" },
      ],
    });
    expect(res.isError).toBeFalsy();
    expect(requests).toHaveLength(1);
  });

  it("refuses a zero entry, with no request", async () => {
    const { res, requests } = await run({
      ...base,
      journal_entries: [...balanced, { category: 250, debit_value: "0.00" }],
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("Every journal entry needs a non-zero debit_value.");
    expect(requests).toHaveLength(0);
  });

  it("needs 2 to 100 entries", () => {
    const schema = z.strictObject(createJournalSetTool.inputSchema);
    expect(() => schema.parse({ ...base, journal_entries: [balanced[0]] })).toThrow();
    expect(() => schema.parse({ ...base, journal_entries: Array(101).fill(balanced[0]) })).toThrow();
  });

  it("rejects tag, bank_account and unknown keys", () => {
    const schema = z.strictObject(createJournalSetTool.inputSchema);
    expect(() => schema.parse({ ...base, tag: "X", journal_entries: balanced })).toThrow();
    expect(() => schema.parse({ ...base, journal_entries: [{ ...balanced[0], bank_account: 1 }, balanced[1]] })).toThrow();
    expect(() => schema.parse({ ...base, journal_entries: [{ ...balanced[0], _destroy: 1 }, balanced[1]] })).toThrow();
  });

  it("requires dated_on and description", () => {
    const schema = z.strictObject(createJournalSetTool.inputSchema);
    expect(() => schema.parse({ description: "x", journal_entries: balanced })).toThrow();
    expect(() => schema.parse({ dated_on: "2026-03-31", journal_entries: balanced })).toThrow();
  });

  it("is a non-idempotent write that warns to confirm first", () => {
    expect(createJournalSetTool.write).toBe(true);
    expect(createJournalSetTool.annotations).toEqual(WRITE_CREATE);
    expect(createJournalSetTool.description).toContain("confirm the categories and amounts with the person first");
    expect(createJournalSetTool.description).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("toPence", () => {
  it.each([
    ["120", 12000],
    ["-120.00", -12000],
    ["0.1", 10],
    ["-0.05", -5],
    ["12.5", 1250],
  ])("%s is %d pence", (value, pence) => {
    expect(toPence(value)).toBe(pence);
  });
});
