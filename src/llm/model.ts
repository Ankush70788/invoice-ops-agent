import type { Doc } from "../types.ts";

export type ToolSpec = { name: string; description: string; schema: Record<string, unknown>; readOnly: boolean };
/** extra: opaque provider data that must be sent back unchanged with the call (Gemini thought signatures). */
export type ToolCall = { id: string; name: string; args: Record<string, unknown>; extra?: unknown };
/** Provider-neutral transcript, so it can be checkpointed as JSON and replayed on any model. */
export type Msg =
  | { role: "user"; text: string; doc?: Doc }
  | { role: "assistant"; text: string; calls: ToolCall[] }
  | { role: "tool"; results: { id: string; text: string; isError: boolean }[] };
export type Reply = { text: string; calls: ToolCall[]; tokensIn: number; tokensOut: number };

export interface Model {
  readonly name: string;
  complete(system: string, messages: Msg[], tools: ToolSpec[]): Promise<Reply>;
}

export async function getModel(name = process.env.MODEL ?? "scripted"): Promise<Model> {
  if (name === "scripted") return new (await import("./scripted.ts")).ScriptedModel();
  const { LLM_BASE_URL: baseUrl, LLM_API_KEY: apiKey, MAX_RPM } = process.env;
  if (baseUrl) {
    if (!apiKey) throw new Error("LLM_BASE_URL is set but LLM_API_KEY is missing");
    return new (await import("./gemini.ts")).GeminiModel(name, { baseUrl, apiKey, maxRpm: Number(MAX_RPM) || undefined });
  }
  return new (await import("./anthropic.ts")).AnthropicModel(name);
}
