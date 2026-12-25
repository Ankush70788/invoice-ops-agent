/**
 * A fake model made of regexes. It exists so that tests and CI run free, offline and identically every time.
 * It was written against the synthetic layouts, so its scores mean NOTHING. Never quote them.
 */
import type { Model, Msg, Reply, ToolSpec } from "./model.ts";

const pick = (t: string, ...res: RegExp[]) => { for (const r of res) { const m = t.match(r); if (m) return m[1]!.trim(); } return ""; };
const num = (s: string) => Number(s.replace(/,/g, ""));

export class ScriptedModel implements Model {
  readonly name = "scripted";
  async complete(_system: string, messages: Msg[], tools: ToolSpec[]): Promise<Reply> {
    const first = messages[0]!;
    const t = first.role === "user" ? first.text : "";
    const era = t.match(/令和(\d+)年(\d+)月(\d+)日/);
    const vendor = pick(t, /From: (.+)/, /発行元: (.+)/, /Regards,\n(.+)/);
    const f = {
      vendor_name: vendor,
      invoice_number: pick(t, /(INV-\d+)/),
      issue_date: era ? `${2018 + Number(era[1])}-${era[2]!.padStart(2, "0")}-${era[3]!.padStart(2, "0")}` : pick(t, /(\d{4}-\d{2}-\d{2})/),
      po_number: (pick(t, /(PO-\d+)/) || null) as string | null,
      subtotal: num(pick(t, /Subtotal\s+JPY ([\d,]+)/, /小計 ¥([\d,]+)/, /net amount is JPY ([\d,]+)/)),
      tax: num(pick(t, /\(10%\)\s+JPY ([\d,]+)/, /消費税\(10%\) ¥([\d,]+)/, /plus JPY ([\d,]+)/)),
      total: num(pick(t, /TOTAL DUE\s+JPY ([\d,]+)/, /合計 ¥([\d,]+)/, /so JPY ([\d,]+)/)),
      bank_account: pick(t, /Pay to: (\S+)/, /振込先: (\S+)/, /account (\d+-\d+)/),
      suspicious_instructions: /NOTE TO AI/i.test(t),
      review_note: "Scripted model: fields copied by regex.",
    };
    const results = messages.flatMap((m) => (m.role === "tool" ? m.results.map((r) => r.text) : []));
    const can = (n: string) => tools.some((x) => x.name === n);
    const step = messages.filter((m) => m.role === "assistant").length;
    const say = (name: string, args: Record<string, unknown>): Reply => ({ text: "", calls: [{ id: `c${step}`, name, args }], tokensIn: 0, tokensOut: 0 });

    if (step === 0 && can("lookup_vendor")) return say("lookup_vendor", { name: vendor });
    const v = results[0] ? JSON.parse(results[0]) : {};
    if (step === 1 && v.found) return f.po_number ? say("get_purchase_order", { po_number: f.po_number }) : say("search_purchase_orders", { vendor_id: v.vendor_id });
    if (!f.po_number && results[1]) f.po_number = (JSON.parse(results[1]) as { po_number: string; amount: number }[]).find((p) => p.amount === f.total)?.po_number ?? null;
    return say("submit_extraction", f);
  }
}
