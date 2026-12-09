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

describe("sales tools", () => {
  it("registers the eight tools", () => {
    for (const n of ["company", "users", "contacts", "projects", "timeslips", "invoices", "estimates", "credit_notes"]) {
      expect(tools.find((t) => t.name === n)).toBeDefined();
    }
  });

  it("invoices lists recurring with contact as URL", async () => {
    const { calls } = await call("invoices", { kind: "recurring", contact: "12" }, { "/recurring_invoices": { recurring_invoices: [] } });
    expect(calls[0]!.pathname).toBe("/v2/recurring_invoices");
    expect(calls[0]!.searchParams.get("contact")).toBe(`${SB}/contacts/12`);
    expect(calls[0]!.searchParams.get("per_page")).toBe("100");
    expect(calls[0]!.searchParams.get("page")).toBe("1");
  });

  it("invoices passes view and dates", async () => {
    const { calls } = await call("invoices", { view: "overdue", from_date: "2026-01-01" }, { "/invoices": { invoices: [] } });
    expect(calls[0]!.pathname).toBe("/v2/invoices");
    expect(calls[0]!.searchParams.get("view")).toBe("overdue");
    expect(calls[0]!.searchParams.get("from_date")).toBe("2026-01-01");
  });

  it("invoices fetches one by id", async () => {
    const { res, calls } = await call("invoices", { id: 5 }, { "/invoices/5": { invoice: { url: "u" } } });
    expect(calls[0]!.pathname).toBe("/v2/invoices/5");
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "u" });
  });

  it("invoices rejects a bad date", () => {
    const tool = tools.find((t) => t.name === "invoices")!;
    expect(z.object(tool.inputSchema).safeParse({ from_date: "01/01/2026" }).success).toBe(false);
  });

  it("projects kind tasks passes project as URL", async () => {
    const { calls } = await call("projects", { kind: "tasks", project: "3" }, { "/tasks": { tasks: [] } });
    expect(calls[0]!.pathname).toBe("/v2/tasks");
    expect(calls[0]!.searchParams.get("project")).toBe(`${SB}/projects/3`);
  });

  it("projects kind tasks works without a project", async () => {
    const { res, calls } = await call("projects", { kind: "tasks" }, { "/tasks": { tasks: [] } });
    expect(res.isError).toBeUndefined();
    expect(calls[0]!.pathname).toBe("/v2/tasks");
    expect(calls[0]!.searchParams.has("project")).toBe(false);
  });

  it.each(["abc/def", "https://evil.example/v2/contacts/1"])("rejects invalid contact %s without calling the API", async (bad) => {
    const { res, calls } = await call("invoices", { contact: bad }, { "/invoices": { invoices: [] } });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("That contact is not a valid FreeAgent ID or URL.");
    expect(calls).toHaveLength(0);
  });

  it("projects lists projects by default with contact", async () => {
    const { calls } = await call("projects", { contact: "2", view: "active" }, { "/projects": { projects: [] } });
    expect(calls[0]!.pathname).toBe("/v2/projects");
    expect(calls[0]!.searchParams.get("contact")).toBe(`${SB}/contacts/2`);
  });

  it("company defaults to details and unwraps", async () => {
    const { res, calls } = await call("company", {}, { "/company": { company: { name: "Acme" } } });
    expect(calls[0]!.pathname).toBe("/v2/company");
    expect(JSON.parse(res.content[0]!.text)).toEqual({ name: "Acme" });
  });

  it("company section me calls /users/me", async () => {
    const { res, calls } = await call("company", { section: "me" }, { "/users/me": { user: { email: "a@b.c" } } });
    expect(calls[0]!.pathname).toBe("/v2/users/me");
    expect(JSON.parse(res.content[0]!.text)).toEqual({ email: "a@b.c" });
  });

  it("company tax_timeline and business_categories", async () => {
    const a = await call("company", { section: "tax_timeline" }, { "/company/tax_timeline": { timeline_items: [1] } });
    expect(JSON.parse(a.res.content[0]!.text)).toEqual([1]);
    const b = await call("company", { section: "business_categories" }, { "/company/business_categories": { business_categories: [2] } });
    expect(JSON.parse(b.res.content[0]!.text)).toEqual([2]);
  });

  it("contacts 403 says permission", async () => {
    const { res } = await call("contacts", {}, { "/contacts": () => new Response("{}", { status: 403 }) });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toContain("permission");
  });

  it("contacts passes view and sort", async () => {
    const { calls } = await call("contacts", { view: "clients", sort: "-updated_at" }, { "/contacts": { contacts: [] } });
    expect(calls[0]!.searchParams.get("view")).toBe("clients");
    expect(calls[0]!.searchParams.get("sort")).toBe("-updated_at");
  });

  it("users lists with view", async () => {
    const { calls } = await call("users", { view: "staff" }, { "/users": { users: [] } });
    expect(calls[0]!.pathname).toBe("/v2/users");
    expect(calls[0]!.searchParams.get("view")).toBe("staff");
  });

  it("timeslips converts user, task and project to URLs", async () => {
    const { calls } = await call(
      "timeslips",
      { user: "1", task: "2", project: "3", view: "unbilled", to_date: "2026-02-01" },
      { "/timeslips": { timeslips: [] } },
    );
    const p = calls[0]!.searchParams;
    expect(p.get("user")).toBe(`${SB}/users/1`);
    expect(p.get("task")).toBe(`${SB}/tasks/2`);
    expect(p.get("project")).toBe(`${SB}/projects/3`);
    expect(p.get("view")).toBe("unbilled");
    expect(p.get("to_date")).toBe("2026-02-01");
  });

  it("estimates passes contact URL and view", async () => {
    const { calls } = await call("estimates", { contact: "4", view: "sent" }, { "/estimates": { estimates: [] } });
    expect(calls[0]!.searchParams.get("contact")).toBe(`${SB}/contacts/4`);
    expect(calls[0]!.searchParams.get("view")).toBe("sent");
  });

  it("credit_notes reconciliations path", async () => {
    const { calls } = await call(
      "credit_notes",
      { kind: "reconciliations", from_date: "2026-01-01" },
      { "/credit_note_reconciliations": { credit_note_reconciliations: [] } },
    );
    expect(calls[0]!.pathname).toBe("/v2/credit_note_reconciliations");
    expect(calls[0]!.searchParams.get("from_date")).toBe("2026-01-01");
  });

  it("credit_notes lists credit notes by default", async () => {
    const { calls } = await call("credit_notes", { view: "open" }, { "/credit_notes": { credit_notes: [] } });
    expect(calls[0]!.pathname).toBe("/v2/credit_notes");
    expect(calls[0]!.searchParams.get("view")).toBe("open");
  });

  it("descriptions have no dashes and name an access level", () => {
    for (const t of tools.filter((x) => x.name !== "disconnect")) {
      expect(t.description).not.toMatch(/[–—]/);
      expect(t.description).toContain("Requires FreeAgent access level:");
    }
  });
});
