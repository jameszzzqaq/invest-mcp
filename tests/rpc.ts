import worker from "../src/index.ts";
import type { Env, Row } from "../src/upstream.ts";
import assert from "node:assert/strict";

export function post(
  env: Env,
  method: string,
  params: Row,
  authorization?: string,
) {
  const headers = new Headers({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  });
  if (authorization !== undefined) headers.set("authorization", authorization);
  return worker.fetch(
    new Request("https://invest.yygq.me/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    env,
  );
}
export async function rpc(
  env: Env,
  method: string,
  params: Row,
  authorization?: string,
) {
  const response = await post(env, method, params, authorization);
  assert.equal(response.status, 200);
  const body = JSON.parse(await response.text());
  assert.equal(body.error, undefined, JSON.stringify(body.error));
  return body.result;
}
export async function call(
  env: Env,
  name: string,
  args: Row,
  authorization?: string,
) {
  const result = await rpc(
    env,
    "tools/call",
    { name, arguments: args },
    authorization,
  );
  assert.ok(!result.isError, result.content[0].text);
  return result.structuredContent;
}
