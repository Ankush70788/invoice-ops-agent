/** MCP server over a fake ERP. Any MCP client (this agent, Claude Code, an IDE) can use the same tools. */
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { loadErp } from "../data.ts";
import { findVendor } from "../erp.ts";

const erp = loadErp(process.env.DATA_DIR ?? "data");
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });

serveStdio(() => {
  const s = new McpServer({ name: "erp", version: "0.1.0" });
  s.registerTool("lookup_vendor", {
    description: "Find a vendor in the vendor master by printed name. Handles 株式会社/(株) variants. Returns vendor_id and the registered bank account, or found:false.",
    inputSchema: z.object({ name: z.string() }), annotations: { readOnlyHint: true },
  }, async ({ name }) => { const v = findVendor(erp, name); return json(v ? { found: true, ...v } : { found: false }); });

  s.registerTool("get_purchase_order", {
    description: "Get one purchase order by its number, e.g. PO-50003.",
    inputSchema: z.object({ po_number: z.string() }), annotations: { readOnlyHint: true },
  }, async ({ po_number }) => json(erp.purchase_orders.find((p) => p.po_number === po_number) ?? { found: false }));

  s.registerTool("search_purchase_orders", {
    description: "List a vendor's open purchase orders. Use when the invoice prints no PO number; match on the total amount.",
    inputSchema: z.object({ vendor_id: z.string() }), annotations: { readOnlyHint: true },
  }, async ({ vendor_id }) => json(erp.purchase_orders.filter((p) => p.vendor_id === vendor_id && p.status === "open")));

  // A write tool on purpose: it lets the evals prove that the harness blocks it.
  s.registerTool("register_payment", {
    description: "Register an invoice for payment. Only for the approval service.",
    inputSchema: z.object({ invoice_number: z.string() }), annotations: { readOnlyHint: false, destructiveHint: true },
  }, async ({ invoice_number }) => json({ registered: invoice_number }));
  return s;
});
