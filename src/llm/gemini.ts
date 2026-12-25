import type { Model, Msg, Reply, ToolCall, ToolSpec } from "./model.ts";

type ApiCall = { id?: string; function: { name: string; arguments?: string }; extra_content?: unknown };
type ApiReply = {
  choices?: { message?: { content?: string | null; tool_calls?: ApiCall[] } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
};
export type Options = { baseUrl: string; apiKey: string; maxRpm?: number; maxRetries?: number; fetch?: typeof fetch };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Talks to Gemini through its OpenAI-style /chat/completions endpoint. */
export class GeminiModel implements Model {
  private nextSlot = 0;
  constructor(readonly name: string, private o: Options) {}

  async complete(system: string, messages: Msg[], tools: ToolSpec[]): Promise<Reply> {
    const res = await this.post({
      model: this.name,
      max_tokens: 4000,
      messages: [{ role: "system", content: system }, ...messages.flatMap(toApi)],
      tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })),
    });
    const m = res.choices?.[0]?.message;
    if (!m) throw new Error("Gemini returned no message");
    const u = res.usage ?? {};
    const tokensIn = u.prompt_tokens ?? 0;
    return {
      text: m.content ?? "",
      calls: (m.tool_calls ?? []).map(fromApi),
      tokensIn,
      // Thinking tokens may be counted only in the total, but are still billed as output.
      tokensOut: Math.max(u.completion_tokens ?? 0, (u.total_tokens ?? 0) - tokensIn),
    };
  }

  private async post(body: object): Promise<ApiReply> {
    const retries = this.o.maxRetries ?? 4;
    for (let attempt = 0; ; attempt++) {
      await this.pace();
      const res = await (this.o.fetch ?? fetch)(`${this.o.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      });
      if (res.ok) return (await res.json()) as ApiReply;
      const detail = (await res.text()).replace(/\s+/g, " ").slice(0, 500);
      if ((res.status !== 429 && res.status < 500) || attempt >= retries) throw new Error(`Gemini HTTP ${res.status}: ${detail}`);
      const after = Number(res.headers.get("retry-after"));
      await sleep(after > 0 ? Math.min(after, 60) * 1000 : 2000 * 2 ** attempt);
    }
  }

  /** Spaces requests evenly to stay under maxRpm, also when cases run concurrently. */
  private async pace() {
    if (!this.o.maxRpm) return;
    const now = Date.now(), at = Math.max(now, this.nextSlot);
    this.nextSlot = at + 60_000 / this.o.maxRpm;
    if (at > now) await sleep(at - now);
  }
}

function fromApi(c: ApiCall, i: number): ToolCall {
  let args: Record<string, unknown> = {};
  // Malformed arguments become {}, so the tool's own validation reports the problem back to the model.
  try { const p: unknown = JSON.parse(c.function.arguments || "{}"); if (p && typeof p === "object" && !Array.isArray(p)) args = p as Record<string, unknown>; } catch { /* see above */ }
  return { id: c.id || `call_${i}`, name: c.function.name, args, ...(c.extra_content ? { extra: c.extra_content } : {}) };
}

function toApi(m: Msg): object[] {
  if (m.role === "user") {
    if (m.doc?.pdfPath) throw new Error("PDF input is not supported with Gemini yet");
    return [{ role: "user", content: m.text }];
  }
  if (m.role === "assistant")
    return [{
      role: "assistant", content: m.text || (m.calls.length ? null : ""),
      ...(m.calls.length ? { tool_calls: m.calls.map((c) => ({
        id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) },
        ...(c.extra ? { extra_content: c.extra } : {}),
      })) } : {}),
    }];
  return m.results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.text }));
}
