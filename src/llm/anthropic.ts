import Anthropic from "@anthropic-ai/sdk";
import { readFileSync } from "node:fs";
import type { Model, Msg, Reply, ToolSpec } from "./model.ts";

export class AnthropicModel implements Model {
  /** The default client reads ANTHROPIC_API_KEY and retries rate limits. Tests pass their own. */
  constructor(readonly name: string, private client = new Anthropic({ maxRetries: 4 })) {}

  async complete(system: string, messages: Msg[], tools: ToolSpec[]): Promise<Reply> {
    const res = await this.client.messages.create({
      model: this.name,
      max_tokens: 2000,
      // The system prompt and tools never change between steps, so they are cached.
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Tool.InputSchema })),
      messages: messages.map(toApi),
    });
    const u = res.usage;
    return {
      text: res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n"),
      calls: res.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, name: b.name, args: b.input as Record<string, unknown> }] : [])),
      tokensIn: u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
      tokensOut: u.output_tokens,
    };
  }
}

function toApi(m: Msg): Anthropic.MessageParam {
  if (m.role === "user") {
    const content: Anthropic.ContentBlockParam[] = [];
    if (m.doc?.pdfPath)
      content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: readFileSync(m.doc.pdfPath).toString("base64") } });
    content.push({ type: "text", text: m.text });
    return { role: "user", content };
  }
  if (m.role === "assistant")
    return {
      role: "assistant",
      content: [
        ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
        ...m.calls.map((c) => ({ type: "tool_use" as const, id: c.id, name: c.name, input: c.args })),
      ],
    };
  return { role: "user", content: m.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.id, content: r.text, is_error: r.isError })) };
}
