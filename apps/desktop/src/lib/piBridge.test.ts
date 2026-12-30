import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";

const source = readFileSync(new URL("../../src-tauri/src/mcp/pi.mjs", import.meta.url), "utf8");

it("gives pi a plain object for a tool whose input is a union", async () => {
  const a = { type: "string" };
  const tools = [
    { name: "plain", inputSchema: { type: "object", properties: { a }, required: ["a"] } },
    { name: "either", inputSchema: { type: "object", properties: { a }, anyOf: [{ required: ["a"] }, { properties: { b: a } }] } },
  ];
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    for await (const part of req) body += part;
    const { id, method } = JSON.parse(body);
    const result = method === "tools/list" ? { tools } : { protocolVersion: "2025-06-18", capabilities: { tools: {} } };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  };
  const server = createServer((req, res) => void answer(req, res));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const code = source.replace("/* CARBON_SERVERS */", JSON.stringify({ test: url }));
    const bridge = await import(/* @vite-ignore */ `data:text/javascript,${encodeURIComponent(code)}`);
    const seen: Record<string, unknown> = {};
    await bridge.default({ on() {}, registerTool: (tool: { name: string; parameters: unknown }) => (seen[tool.name] = tool.parameters) });
    expect(seen).toEqual({
      mcp__test__plain: tools[0].inputSchema,
      mcp__test__either: { type: "object", properties: { a, b: a } },
    });
  } finally {
    server.close();
  }
});
