import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { ToolSpec } from "../llm/model.ts";

export type Toolbox = {
  specs: ToolSpec[];
  call(name: string, args: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
};

export async function connectErp(dataDir = "data"): Promise<Toolbox> {
  const client = new Client({ name: "invoice-ops-agent", version: "0.1.0" });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ["--import", "tsx", "src/mcp/server.ts"],
    env: { PATH: process.env.PATH ?? "", DATA_DIR: dataDir }, // the API key is deliberately not passed on
  }));
  const { tools } = await client.listTools();
  return {
    specs: tools.map((t) => ({
      name: t.name, description: t.description ?? "", schema: t.inputSchema as Record<string, unknown>,
      readOnly: t.annotations?.readOnlyHint === true,
    })),
    async call(name, args) {
      const r = await client.callTool({ name, arguments: args });
      const text = r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      return r.isError ? `ERROR: ${text}` : text;
    },
    close: () => client.close(),
  };
}
