import { z } from "zod";
import { runTool } from "../../src/mcp";
import { tools } from "../../src/tools/registry";
import { makeCtx, mockFreeAgent } from "../helpers/mock-freeagent";

const SB = "https://api.sandbox.freeagent.com/v2";

async function call(name: string, args: Record<string, unknown>, routes: Record<string, unknown>) {
  const tool = tools.find((t) => t.name === name)!;
  const { fetch, calls } = mockFreeAgent(routes);
  const parsed = z.object(tool.inputSchema).parse(args);
  const res = await runTool(tool, parsed, makeCtx(fetch));
  return { res, calls };
}

const att = { url: "a", content_src: "s", content_src_medium: "m", content_src_small: "x", expires_at: "e", file_name: "f.pdf" };

describe("banking tools", () => {
  it("registers the seven tools", () => {
    for (const n of ["bills", "expenses", "bank_accounts", "bank_transactions", "bank_transaction_explanations", "attachments", "categories"]) {
      const t = tools.find((x) => x.name === n);
      expect(t).toBeDefined();
      expect(t!.annotations.readOnlyHint).toBe(true);
      expect(t!.description).not.toMatch(/[–—]/);
    }
  });

  it("bank_transactions requires bank_account unless id is given", async () => {
    const { res, calls } = await call("bank_transactions", {}, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("bank_account is required unless id is given.");
    expect(calls).toHaveLength(0);
  });

  it("bank_transactions with id returns that single transaction", async () => {
    const { res, calls } = await call(
      "bank_transactions",
      { id: "https://api.sandbox.freeagent.com/v2/bank_transactions/12" },
      { "/bank_transactions/12": { bank_transaction: { url: "t12", amount: "-5.00" } } },
    );
    expect(calls.map((u) => u.pathname)).toEqual(["/v2/bank_transactions/12"]);
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "t12", amount: "-5.00" });
  });

  it("bank_transactions passes view unexplained and last_uploaded", async () => {
    const { calls } = await call(
      "bank_transactions",
      { bank_account: "7", view: "unexplained", last_uploaded: true },
      { "/bank_transactions": { bank_transactions: [] } },
    );
    const p = calls[0]!.searchParams;
    expect(p.get("bank_account")).toBe(`${SB}/bank_accounts/7`);
    expect(p.get("view")).toBe("unexplained");
    expect(p.get("last_uploaded")).toBe("true");
  });

  it("bank_accounts lists accounts and feeds", async () => {
    const a = await call("bank_accounts", { view: "credit_card_accounts" }, { "/bank_accounts": { bank_accounts: [] } });
    expect(a.calls[0]!.searchParams.get("view")).toBe("credit_card_accounts");
    const b = await call("bank_accounts", { kind: "feeds" }, { "/bank_feeds": { bank_feeds: [] } });
    expect(b.calls[0]!.pathname).toBe("/v2/bank_feeds");
  });

  it("explanations has_attachment false keeps empty attachments only", async () => {
    const { res } = await call(
      "bank_transaction_explanations",
      { bank_account: "1", has_attachment: false },
      { "/bank_transaction_explanations": { bank_transaction_explanations: [{ url: "1", attachments: [] }, { url: "2", attachments: [{ url: "a" }] }, { url: "3" }] } },
    );
    const out = JSON.parse(res.content[0]!.text);
    expect(out.items.map((i: { url: string }) => i.url)).toEqual(["1", "3"]);
  });

  it("explanations has_attachment stops at maxPages 20 and reports scanned", async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ url: String(i), attachments: [] }));
    const { res, calls } = await call(
      "bank_transaction_explanations",
      { bank_account: "1", has_attachment: true },
      { "/bank_transaction_explanations": { bank_transaction_explanations: page } },
    );
    const out = JSON.parse(res.content[0]!.text);
    expect(calls).toHaveLength(20);
    expect(out.truncated).toBe(true);
    expect(out.scanned).toBe(2000);
    expect(out.items).toEqual([]);
    expect(out.hint).toContain("Scan limit reached");
    expect(out.hint).toContain("narrower date range");
  });

  it("explanations has_attachment says more matches may exist when limit stops the scan", async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({ url: String(i), attachments: [{ url: "a" }] }));
    const { res, calls } = await call(
      "bank_transaction_explanations",
      { bank_account: "1", has_attachment: true, limit: 150 },
      { "/bank_transaction_explanations": { bank_transaction_explanations: page } },
    );
    const out = JSON.parse(res.content[0]!.text);
    expect(calls).toHaveLength(2);
    expect(out.items).toHaveLength(150);
    expect(out.truncated).toBe(true);
    expect(out.hint).not.toContain("Scan limit");
    expect(out.hint).toContain("More matching explanations may exist");
    expect(out.hint).toContain("narrower date range");
    expect(out.hint).toContain("higher limit");
  });

  it("explanations has_attachment recognises a single attachment object and an attachments array", async () => {
    const explanations = [
      { url: "single", attachment: { url: "a" } },
      { url: "array", attachments: [{ url: "a" }] },
      { url: "null-single", attachment: null },
      { url: "empty-array", attachments: [] },
      { url: "none" },
    ];
    const routes = { "/bank_transaction_explanations": { bank_transaction_explanations: explanations } };
    const yes = await call("bank_transaction_explanations", { bank_account: "1", has_attachment: true }, routes);
    expect(JSON.parse(yes.res.content[0]!.text).items.map((i: { url: string }) => i.url)).toEqual(["single", "array"]);
    const no = await call("bank_transaction_explanations", { bank_account: "1", has_attachment: false }, routes);
    expect(JSON.parse(no.res.content[0]!.text).items.map((i: { url: string }) => i.url)).toEqual([
      "null-single",
      "empty-array",
      "none",
    ]);
  });

  it("explanations without has_attachment uses plain paging", async () => {
    const { res, calls } = await call(
      "bank_transaction_explanations",
      { bank_account: "1", from_date: "2026-01-01" },
      { "/bank_transaction_explanations": { bank_transaction_explanations: [{ url: "1", attachments: [att] }] } },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.get("from_date")).toBe("2026-01-01");
    expect(JSON.parse(res.content[0]!.text).items).toHaveLength(1);
  });

  it("explanations requires bank_account unless id is given", async () => {
    const { res, calls } = await call("bank_transaction_explanations", {}, {});
    expect(res.isError).toBe(true);
    expect(calls).toHaveLength(0);
    const one = await call("bank_transaction_explanations", { id: 4 }, { "/bank_transaction_explanations/4": { bank_transaction_explanation: { url: "u" } } });
    expect(JSON.parse(one.res.content[0]!.text)).toEqual({ url: "u" });
  });

  it("attachments requires id and keeps content_src", async () => {
    const tool = tools.find((t) => t.name === "attachments")!;
    expect(z.object(tool.inputSchema).safeParse({}).success).toBe(false);
    const { res, calls } = await call("attachments", { id: 9 }, { "/attachments/9": { attachment: att } });
    expect(calls[0]!.pathname).toBe("/v2/attachments/9");
    expect(JSON.parse(res.content[0]!.text)).toEqual(att);
  });

  it("list results drop content_src fields from nested attachments", async () => {
    const bills = await call("bills", {}, { "/bills": { bills: [{ url: "b", attachment: att }] } });
    const b = JSON.parse(bills.res.content[0]!.text).items[0];
    expect(b.attachment).toEqual({ url: "a", file_name: "f.pdf" });
    const exp = await call("expenses", {}, { "/expenses": { expenses: [{ url: "e", attachment: att }] } });
    expect(JSON.parse(exp.res.content[0]!.text).items[0].attachment).toEqual({ url: "a", file_name: "f.pdf" });
    const ex = await call(
      "bank_transaction_explanations",
      { bank_account: "1" },
      { "/bank_transaction_explanations": { bank_transaction_explanations: [{ url: "x", attachments: [att] }] } },
    );
    expect(JSON.parse(ex.res.content[0]!.text).items[0].attachments).toEqual([{ url: "a", file_name: "f.pdf" }]);
  });

  it("categories returns grouped categories in one call", async () => {
    const body = { admin_expenses_categories: [1], income_categories: [2] };
    const { res, calls } = await call("categories", {}, { "/categories": body });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.has("page")).toBe(false);
    expect(JSON.parse(res.content[0]!.text)).toEqual(body);
    const g = await call("categories", { group: "income_categories" }, { "/categories": body });
    expect(JSON.parse(g.res.content[0]!.text)).toEqual([2]);
  });

  it("bills passes nested_bill_items=true", async () => {
    const { calls } = await call("bills", { nested_bill_items: true, view: "overdue", contact: "2" }, { "/bills": { bills: [] } });
    expect(calls[0]!.searchParams.get("nested_bill_items")).toBe("true");
    expect(calls[0]!.searchParams.get("view")).toBe("overdue");
    expect(calls[0]!.searchParams.get("contact")).toBe(`${SB}/contacts/2`);
  });

  it("expenses passes view and project", async () => {
    const { calls } = await call("expenses", { view: "recent", project: "3" }, { "/expenses": { expenses: [] } });
    expect(calls[0]!.searchParams.get("view")).toBe("recent");
    expect(calls[0]!.searchParams.get("project")).toBe(`${SB}/projects/3`);
  });
});
