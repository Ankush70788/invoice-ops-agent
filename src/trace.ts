/** OpenTelemetry tracing. Always writes out/traces.jsonl; also exports over OTLP when an endpoint is set. */
import { context, trace, SpanStatusCode, type Attributes, type Span } from "@opentelemetry/api";
import { TracerProvider, SimpleSpanProcessor, BatchSpanProcessor, type SpanExporter, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { appendFileSync, mkdirSync } from "node:fs";

class JsonlExporter implements SpanExporter {
  export(spans: ReadableSpan[], done: (r: { code: number }) => void) {
    mkdirSync("out", { recursive: true });
    for (const s of spans)
      appendFileSync("out/traces.jsonl", JSON.stringify({
        trace: s.spanContext().traceId, span: s.spanContext().spanId, parent: s.parentSpanContext?.spanId, name: s.name,
        ms: s.duration[0] * 1000 + s.duration[1] / 1e6, attrs: s.attributes, error: s.status.code === SpanStatusCode.ERROR ? s.status.message : undefined,
      }) + "\n");
    done({ code: 0 });
  }
  async shutdown() {}
}

let provider: TracerProvider | undefined;
export function startTracing() {
  if (provider) return;
  provider = new TracerProvider({
    spanProcessors: [
      new SimpleSpanProcessor({ exporter: new JsonlExporter() }),
      ...(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? [new BatchSpanProcessor({ exporter: new OTLPTraceExporter() })] : []),
    ],
  });
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable()); // links child spans to parents
  trace.setGlobalTracerProvider(provider);
}
export const stopTracing = async () => { await provider?.shutdown(); };

export function span<T>(name: string, attrs: Attributes, fn: (s: Span) => Promise<T>): Promise<T> {
  return trace.getTracer("invoice-ops").startActiveSpan(name, { attributes: attrs }, async (s) => {
    try { return await fn(s); }
    catch (e) { s.setStatus({ code: SpanStatusCode.ERROR, message: String(e) }); throw e; }
    finally { s.end(); }
  });
}
