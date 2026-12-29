import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const endpoint = new URL(process.argv[2] ?? "https://invest.yygq.me/mcp");
const health = await fetch(endpoint.href + "/health", {
  signal: AbortSignal.timeout(10000),
});
assert.equal(health.status, 200);
assert.equal(health.headers.get("x-content-type-options"), "nosniff");
assert.equal(health.headers.get("referrer-policy"), "no-referrer");
assert.equal(
  ((await health.json()) as { service: string }).service,
  "invest-mcp",
);
const client = new Client({ name: "invest-smoke", version: "1.0" });
try {
  await client.connect(new StreamableHTTPClientTransport(endpoint));
  assert.equal(client.getServerVersion()?.name, "invest-mcp");
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "invest_get_dashboard",
    "invest_market_brief",
    "invest_query_series",
    "invest_status",
  ]);
  console.log(
    "health、initialize、tools/list 通过",
    tools.map((t) => t.name),
  );
} finally {
  await client.close();
}
