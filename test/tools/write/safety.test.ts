import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { tools as readTools } from "../../../src/tools/registry";
import { writeTools } from "../../../src/tools/write/registry";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

const NAMES = [
  "create_contact",
  "update_contact",
  "create_category",
  "create_bill",
  "update_bill",
  "create_expense",
  "update_expense",
  "explain_bank_transaction",
  "update_bank_transaction_explanation",
  "attach_file",
  "create_journal_set",
];
const IDEMPOTENT = ["update_contact", "update_expense", "update_bank_transaction_explanation"];

describe("write tool set", () => {
  it("has exactly these eleven names", () => {
    expect([...writeTools.map((t) => t.name)].sort()).toEqual([...NAMES].sort());
  });

  it("marks every tool as a non-destructive write, idempotent only for the three updates", () => {
    for (const t of writeTools) {
      expect(t.write, t.name).toBe(true);
      expect(t.annotations.readOnlyHint, t.name).toBe(false);
      expect(t.annotations.destructiveHint, t.name).toBe(false);
      expect(t.annotations.idempotentHint, t.name).toBe(IDEMPOTENT.includes(t.name));
    }
  });

  it("does not reuse a read tool name", () => {
    const readNames = new Set(readTools.map((t) => t.name));
    for (const t of writeTools) expect(readNames.has(t.name), t.name).toBe(false);
  });

  it("has no em or en dash in any description", () => {
    for (const t of writeTools) expect(t.description, t.name).not.toMatch(/[\u2013\u2014]/);
  });
});

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((v) => hasKey(v, key));
  if (value === null || typeof value !== "object") return false;
  return Object.entries(value).some(([k, v]) => k === key || hasKey(v, key));
}

const PDF = { file_name: "a.pdf", content_type: "application/pdf", data: "JVBERi0=" };
const ITEM_URL = "https://api.sandbox.freeagent.com/v2/bill_items/5";

const INPUTS: Record<string, Record<string, unknown>> = {
  create_contact: { organisation_name: "Acme" },
  update_contact: { id: "1", email: "a@example.com" },
  create_category: { description: "Widgets", nominal_code: "285", category_group: "admin_expenses" },
  create_bill: {
    contact: "1",
    reference: "B1",
    dated_on: "2026-01-01",
    due_on: "2026-01-31",
    bill_items: [{ description: "Item", total_value: "10.00" }],
    attachment: PDF,
  },
  update_bill: {
    id: "2",
    bill_items: [{ url: ITEM_URL, description: "Changed" }, { description: "New", total_value: "5.00" }],
  },
  create_expense: { dated_on: "2026-01-01", description: "Train", category: "285", gross_value: "-10.00", attachment: PDF },
  update_expense: { id: "3", description: "Changed" },
  explain_bank_transaction: {
    bank_transaction: "4",
    dated_on: "2026-01-01",
    gross_value: "-10.00",
    category: "285",
    attachment: PDF,
  },
  update_bank_transaction_explanation: { id: "6", description: "Changed" },
  attach_file: { target: "bill", id: "2", file: PDF },
  create_journal_set: {
    dated_on: "2026-01-01",
    description: "Correction",
    journal_entries: [
      { category: "285", debit_value: "10.00" },
      { category: "796", debit_value: "-10.00" },
    ],
  },
};

describe("write tool requests", () => {
  it("covers every write tool with representative input", () => {
    expect(Object.keys(INPUTS).sort()).toEqual([...NAMES].sort());
  });

  it("never sends DELETE or a _destroy key", async () => {
    const created = { url: "https://api.sandbox.freeagent.com/v2/bank_transaction_explanations/9" };
    const { fetch, requests } = mockFreeAgent({
      "GET /bank_transactions/4": { bank_transaction: { unexplained_amount: "10.00" } },
      "GET /bills/2": { bill: { url: "b2" } },
      "POST /contacts": { contact: {} },
      "PUT /contacts/1": { contact: {} },
      "POST /categories": { category: {} },
      "POST /bills": { bill: {} },
      "PUT /bills/2": { bill: {} },
      "POST /expenses": { expense: {} },
      "PUT /expenses/3": { expense: {} },
      "POST /bank_transaction_explanations": { bank_transaction_explanation: created },
      "PUT /bank_transaction_explanations/6": { bank_transaction_explanation: created },
      "POST /bank_transaction_explanations/9/attachments": { attachments: [] },
      "POST /journal_sets": { journal_set: {} },
    });
    for (const tool of writeTools) {
      const parsed = z.strictObject(tool.inputSchema).parse(INPUTS[tool.name]);
      const res = await runTool(tool, parsed, makeCtx(fetch, { canWrite: true }));
      expect(res.isError, `${tool.name}: ${res.content[0]?.text}`).toBeFalsy();
    }
    expect(requests.length).toBeGreaterThan(NAMES.length);
    for (const r of requests) {
      expect(r.method).not.toBe("DELETE");
      expect(hasKey(r.body, "_destroy")).toBe(false);
    }
  });
});
