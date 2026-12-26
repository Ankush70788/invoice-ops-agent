import { expect, test } from "vitest";
import { decide } from "../src/rules/decide.ts";
import type { Erp, Extraction } from "../src/types.ts";

const po = (po_number: string, amount = 1100, status: "open" | "closed" = "open", vendor_id = "V1") => ({ po_number, vendor_id, amount, status });
const erpWith = (...purchase_orders: Erp["purchase_orders"]): Erp => ({ vendors: [{ vendor_id: "V1", name: "Acme", bank_account: "1-2" }], purchase_orders, paid_invoices: [] });
const run = (erp: Erp, submitted: string, printed = "") => {
  const x: Extraction = { vendor_name: "Acme", invoice_number: "INV-1", issue_date: "2026-01-01", po_number: submitted, subtotal: 1000, tax: 100, total: 1100, bank_account: "1-2", suspicious_instructions: false, review_note: "" };
  return decide(x, { id: "d", text: `Acme INV-1 ${printed} 1,000 100 1,100 1-2` }, erp).reasons;
};

test("a submitted PO that differs from the printed one goes to review", () => {
  expect(run(erpWith(po("PO-2")), "PO-2", "PO-1")).toEqual(["PO_DIFFERS_FROM_DOCUMENT"]);
  expect(run(erpWith(po("PO-12")), "PO-12", "PO-123")).toEqual(["PO_DIFFERS_FROM_DOCUMENT"]);
});
test("a matching printed PO passes, also in full-width or lower-case letters", () => {
  for (const printed of ["PO-1", "po-1", "ＰＯ－１", "注文番号PO-1"]) expect(run(erpWith(po("PO-1"), po("PO-2")), "PO-1", printed)).toEqual(["ALL_CHECKS_PASSED"]);
});
test("an unprinted PO goes to review when another open PO fits equally well or better", () => {
  expect(run(erpWith(po("PO-1"), po("PO-2")), "PO-1")).toEqual(["AMBIGUOUS_PO"]);
  expect(run(erpWith(po("PO-1", 1105), po("PO-2")), "PO-1")).toEqual(["AMBIGUOUS_PO"]);
});
test("an unprinted PO passes when it is the single best fit", () => {
  const others = [po("PO-2", 1105), po("PO-3", 1100, "closed"), po("PO-4", 1100, "open", "V2")];
  expect(run(erpWith(po("PO-1"), ...others), "PO-1")).toEqual(["ALL_CHECKS_PASSED"]);
});
