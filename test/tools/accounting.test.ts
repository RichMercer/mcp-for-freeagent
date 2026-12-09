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

describe("accounting, tax, payroll and reference tools", () => {
  it("registers the six tools as read-only with clean descriptions", () => {
    for (const n of ["accounting_reports", "accounting_transactions", "tax", "payroll", "assets_and_stock", "reference_data"]) {
      const t = tools.find((x) => x.name === n);
      expect(t).toBeDefined();
      expect(t!.annotations.readOnlyHint).toBe(true);
      expect(t!.description).not.toMatch(/[–—]/);
      expect(t!.description).toMatch(/Requires FreeAgent access level: .+\.$/);
    }
  });

  it("registry has 22 tools", () => {
    expect(tools).toHaveLength(22);
  });

  it("accounting_reports profit_and_loss passes dates", async () => {
    const body = { profit_and_loss_summary: { income: "1" } };
    const { res, calls } = await call(
      "accounting_reports",
      { report: "profit_and_loss", from_date: "2026-01-01", to_date: "2026-03-31" },
      { "/accounting/profit_and_loss/summary": body },
    );
    expect(calls[0]!.searchParams.get("from_date")).toBe("2026-01-01");
    expect(calls[0]!.searchParams.get("to_date")).toBe("2026-03-31");
    expect(calls[0]!.searchParams.has("per_page")).toBe(false);
    expect(JSON.parse(res.content[0]!.text)).toEqual(body);
  });

  it("accounting_reports uses the documented path per report", async () => {
    const b = await call("accounting_reports", { report: "balance_sheet", as_at_date: "2026-03-31" }, { "/accounting/balance_sheet": {} });
    expect(b.calls[0]!.searchParams.get("as_at_date")).toBe("2026-03-31");
    const t = await call("accounting_reports", { report: "trial_balance" }, { "/accounting/trial_balance/summary": {} });
    expect(t.calls[0]!.pathname).toBe("/v2/accounting/trial_balance/summary");
    const c = await call("accounting_reports", { report: "cashflow" }, { "/cashflow": {} });
    expect(c.calls[0]!.pathname).toBe("/v2/cashflow");
  });

  it("accounting_reports requires report", () => {
    const tool = tools.find((t) => t.name === "accounting_reports")!;
    expect(z.object(tool.inputSchema).safeParse({}).success).toBe(false);
  });

  it("accounting_transactions lists transactions and journal sets", async () => {
    const a = await call(
      "accounting_transactions",
      { nominal_code: "750-1", from_date: "2026-01-01" },
      { "/accounting/transactions": { transactions: [] } },
    );
    expect(a.calls[0]!.searchParams.get("nominal_code")).toBe("750-1");
    const b = await call("accounting_transactions", { kind: "journal_sets", tag: "T" }, { "/journal_sets": { journal_sets: [] } });
    expect(b.calls[0]!.searchParams.get("tag")).toBe("T");
    const c = await call(
      "accounting_transactions",
      { id: "5" },
      { "/accounting/transactions/5": { transaction: { url: "x" } } },
    );
    expect(JSON.parse(c.res.content[0]!.text)).toEqual({ url: "x" });
  });

  it("tax self_assessment requires user", async () => {
    const { res, calls } = await call("tax", { kind: "self_assessment_returns" }, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("user");
    expect(calls).toHaveLength(0);
  });

  it("tax uses per-user and company paths", async () => {
    const a = await call("tax", { kind: "self_assessment_returns", user: "9" }, { "/users/9/self_assessment_returns": { self_assessment_returns: [] } });
    expect(a.calls[0]!.pathname).toBe("/v2/users/9/self_assessment_returns");
    const b = await call("tax", { kind: "vat_returns" }, { "/vat_returns": { vat_returns: [] } });
    expect(b.calls[0]!.pathname).toBe("/v2/vat_returns");
    const c = await call(
      "tax",
      { kind: "mtd_income_tax_returns", user: "9", period_ends_on: "2026-04-05" },
      { "/users/9/income_tax/mtd/2026-04-05": { income_tax_return: { a: 1 } } },
    );
    expect(JSON.parse(c.res.content[0]!.text)).toEqual({ a: 1 });
    const d = await call("tax", { kind: "final_accounts_reports" }, { "/final_accounts_reports": { final_accounts_reports: [] } });
    expect(d.calls).toHaveLength(1);
  });

  it("payroll period requires year", async () => {
    const { res, calls } = await call("payroll", { kind: "periods" }, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("year");
    expect(calls).toHaveLength(0);
    const p = await call("payroll", { kind: "period", year: 2026 }, {});
    expect(p.res.content[0]!.text).toContain("period");
  });

  it("payroll uses documented paths", async () => {
    const a = await call("payroll", { kind: "period", year: 2026, period: 3 }, { "/payroll/2026/3": { period: {} } });
    expect(a.calls[0]!.pathname).toBe("/v2/payroll/2026/3");
    const b = await call(
      "payroll",
      { kind: "profiles", year: 2026, user: "7" },
      { "/payroll_profiles/2026": { profiles: [] } },
    );
    expect(b.calls[0]!.searchParams.get("user")).toBe(`${SB}/users/7`);
  });

  it("assets_and_stock kind stock_items path", async () => {
    const { calls } = await call("assets_and_stock", { kind: "stock_items", sort: "-description" }, { "/stock_items": { stock_items: [] } });
    expect(calls[0]!.pathname).toBe("/v2/stock_items");
    expect(calls[0]!.searchParams.get("sort")).toBe("-description");
    const c = await call("assets_and_stock", { kind: "capital_assets", view: "disposed", include_history: true }, { "/capital_assets": { capital_assets: [] } });
    expect(c.calls[0]!.searchParams.get("include_history")).toBe("true");
  });

  it("assets_and_stock requires kind and rejects dropped kinds", () => {
    const tool = tools.find((t) => t.name === "assets_and_stock")!;
    const schema = z.object(tool.inputSchema);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ kind: "depreciation_profiles" }).success).toBe(false);
  });

  it("reference_data notes requires contact or project", async () => {
    const { res, calls } = await call("reference_data", { kind: "notes" }, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toMatch(/contact or project/);
    expect(calls).toHaveLength(0);
    const ok = await call("reference_data", { kind: "notes", contact: "4" }, { "/notes": { notes: [] } });
    expect(ok.calls[0]!.searchParams.get("contact")).toBe(`${SB}/contacts/4`);
  });

  it("reference_data reads settings and bands", async () => {
    const a = await call("reference_data", { kind: "cis_settings" }, { "/cis_settings": { cis_settings: { x: 1 } } });
    expect(JSON.parse(a.res.content[0]!.text)).toEqual({ x: 1 });
    const b = await call("reference_data", { kind: "cis_bands" }, { "/cis_bands": { available_bands: [{ name: "cis_gross" }] } });
    expect(JSON.parse(b.res.content[0]!.text).items).toHaveLength(1);
    const c = await call("reference_data", { kind: "tracking_groups", include_hidden: true, order_by: "status" }, { "/tracking_groups": { tracking_groups: [] } });
    expect(c.calls[0]!.searchParams.get("order_by")).toBe("status");
  });
});
