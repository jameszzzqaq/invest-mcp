import { createHash, timingSafeEqual } from "node:crypto";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { capabilities } from "./dashboards.ts";
import { createServer } from "./server.ts";
import type { Env, Tier } from "./upstream.ts";

function authenticate(
  header: string | null,
  tokens: string | undefined,
): Tier | null {
  if (header === null) return "public";
  const match = /^Bearer +([A-Za-z0-9._~+/-]+=*)$/i.exec(header);
  if (!match || !tokens) return null;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  const supplied = digest(match[1]);
  let valid = 0;
  for (const token of tokens
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean))
    valid |= Number(timingSafeEqual(supplied, digest(token)));
  return valid ? "personal" : null;
}

const info = {
  status: "ok",
  service: "invest-mcp",
  endpoint: "https://invest.yygq.me/mcp",
  tiers: { public: capabilities("public"), personal: capabilities("personal") },
};
function allowedOrigin(request: Request, env: Env) {
  const origin = new URL(request.url).origin;
  const source = request.headers.get("origin");
  if (source === null || source === origin) return origin;
  const allowed = env.MCP_ALLOWED_ORIGINS?.split(",").map((item) =>
    item.trim(),
  );
  return source !== "null" && allowed?.includes(source) ? source : null;
}
async function route(request: Request, env: Env) {
  const { pathname } = new URL(request.url);
  if (pathname !== "/mcp" && pathname !== "/mcp/health")
    return Response.json({ error: "Not found" }, { status: 404 });
  const tier = authenticate(
    request.headers.get("authorization"),
    env.INVEST_MCP_TOKEN,
  );
  if (!tier)
    return Response.json(
      { error: "Unauthorized" },
      {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="invest-mcp"' },
      },
    );
  if (request.method === "OPTIONS") return new Response(null, { status: 204 });
  if (pathname === "/mcp/health" && request.method === "GET")
    return Response.json(info);
  if (pathname !== "/mcp" || request.method !== "POST")
    return Response.json(
      { error: "Method not allowed", endpoint: info.endpoint },
      {
        status: 405,
        headers: {
          Allow: pathname === "/mcp" ? "POST, OPTIONS" : "GET, OPTIONS",
        },
      },
    );
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: 16384,
  });
  const server = createServer(env, tier);
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const origin = allowedOrigin(request, env);
    const response = origin
      ? await route(request, env)
      : Response.json({ error: "Forbidden origin" }, { status: 403 });
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Vary", "Origin, Authorization");
    if (!origin) return response;
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    response.headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID",
    );
    return response;
  },
} satisfies ExportedHandler<Env>;
