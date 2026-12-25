import Anthropic from "@anthropic-ai/sdk";
import { expect, test } from "vitest";
import { AnthropicModel } from "../src/llm/anthropic.ts";

test("adapter maps the neutral transcript to the API format and back (stubbed network)", async () => {
  let sent: any;
  const client = new Anthropic({ apiKey: "test", fetch: async (_u: any, init: any) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", model: "x", stop_reason: "tool_use", stop_sequence: null,
      content: [{ type: "tool_use", id: "t2", name: "lookup_vendor", input: { name: "A" } }], usage: { input_tokens: 5, output_tokens: 3, cache_read_input_tokens: 10, cache_creation_input_tokens: null } }),
      { headers: { "content-type": "application/json" } });
  } });
  const r = await new AnthropicModel("x", client).complete("sys", [
    { role: "user", text: "hi" },
    { role: "assistant", text: "", calls: [{ id: "t1", name: "get_purchase_order", args: { po_number: "P" } }] },
    { role: "tool", results: [{ id: "t1", text: "{}", isError: false }] },
  ], [{ name: "lookup_vendor", description: "d", schema: { type: "object" }, readOnly: true }]);
  expect(r).toEqual({ text: "", calls: [{ id: "t2", name: "lookup_vendor", args: { name: "A" } }], tokensIn: 15, tokensOut: 3 });
  expect(sent.messages[1].content).toEqual([{ type: "tool_use", id: "t1", name: "get_purchase_order", input: { po_number: "P" } }]);
  expect(sent.messages[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "t1" });
});
