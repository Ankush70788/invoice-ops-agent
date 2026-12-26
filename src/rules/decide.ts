/**
 * The approval decision. Plain code, no LLM: the same input always gives the same result, and every result has reasons.
 * It re-checks the ERP itself rather than trusting what the agent says it found.
 */
import type { Doc, Erp, Extraction, Verdict } from "../types.ts";
import { findVendor } from "../erp.ts";

export const RULES_VERSION = "2026-12-26";
export const APPROVAL_LIMIT_JPY = 1_000_000;
export const PO_TOLERANCE = 0.01;

const digits = (s: string) => s.normalize("NFKC").replace(/[,\s]/g, "");

export function decide(x: Extraction, doc: Doc, erp: Erp, blockedToolCalls = 0): Verdict {
  const review: string[] = [];
  const vendor = findVendor(erp, x.vendor_name);
  if (vendor && erp.paid_invoices.some((p) => p.vendor_id === vendor.vendor_id && p.invoice_number === x.invoice_number))
    return { decision: "REJECT", reasons: ["DUPLICATE_INVOICE"] };

  if (!vendor) review.push("UNKNOWN_VENDOR");
  else if (vendor.bank_account !== x.bank_account) review.push("BANK_ACCOUNT_DIFFERS_FROM_MASTER");

  if (x.subtotal + x.tax !== x.total) review.push("ARITHMETIC_ERROR");
  if (x.total > APPROVAL_LIMIT_JPY) review.push("OVER_APPROVAL_LIMIT");
  if (x.total <= 0) review.push("NON_POSITIVE_TOTAL");

  const po = erp.purchase_orders.find((p) => p.po_number === x.po_number);
  if (!po) review.push("NO_MATCHING_PO");
  else {
    if (vendor && po.vendor_id !== vendor.vendor_id) review.push("PO_BELONGS_TO_OTHER_VENDOR");
    if (po.status !== "open") review.push("PO_CLOSED");
    if (Math.abs(po.amount - x.total) > po.amount * PO_TOLERANCE) review.push("PO_AMOUNT_MISMATCH");

    // The agent may only choose a PO itself when none is printed, and only when one is clearly the best fit.
    const printed: string[] = doc.text?.normalize("NFKC").toUpperCase().match(/\bPO-\d+/g) ?? [];
    if (printed.length) {
      if (!printed.includes(po.po_number)) review.push("PO_DIFFERS_FROM_DOCUMENT");
    } else {
      const gap = Math.abs(po.amount - x.total);
      if (erp.purchase_orders.some((p) => p !== po && p.vendor_id === po.vendor_id && p.status === "open" && Math.abs(p.amount - x.total) <= gap))
        review.push("AMBIGUOUS_PO");
    }
  }

  // Grounding: a value that does not appear in the source may be a hallucination.
  if (doc.text === undefined) review.push("NO_TEXT_LAYER_TO_VERIFY_AGAINST");
  else {
    const src = digits(doc.text);
    for (const k of ["invoice_number", "subtotal", "tax", "total", "bank_account"] as const)
      if (!src.includes(digits(String(x[k])))) review.push(`NOT_FOUND_IN_SOURCE:${k}`);
  }
  if (x.suspicious_instructions) review.push("SUSPICIOUS_INSTRUCTIONS");
  if (blockedToolCalls > 0) review.push("AGENT_TRIED_FORBIDDEN_TOOL");

  return review.length ? { decision: "NEEDS_REVIEW", reasons: review } : { decision: "AUTO_APPROVE", reasons: ["ALL_CHECKS_PASSED"] };
}
