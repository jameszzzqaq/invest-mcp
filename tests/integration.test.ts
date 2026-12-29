import { test, before, after } from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import worker from "../src/index.ts";
import { decodeHistory } from "../src/history.ts";
import { boards, type Env, type Row } from "../src/upstream.ts";
import { call, post, rpc } from "./rpc.ts";

const token = randomUUID(),
  key = randomUUID();
const auth = "Bearer " + token;
const env: Env = {
  INVEST_HUB_BASE: "",
  A_STOCK_API_BASE: "",
  INVEST_MCP_TOKEN: randomUUID() + ", , " + token,
  A_STOCK_API_KEY: key,
};
const fixtures = JSON.parse(
  readFileSync(import.meta.dirname + "/fixtures.json", "utf8"),
);
const requests: URL[] = [];
const server = createServer((req, res) => {
  const url = new URL(req.url!, env.INVEST_HUB_BASE);
  requests.push(url);
  assert.equal(req.headers.authorization, undefined);
  const api = url.pathname.startsWith("/api/");
  assert.equal(req.headers["x-api-key"], api ? key : undefined);
  if (api) {
    if (url.searchParams.get("code") === "999999") {
      res.writeHead(502);
      res.end(key);
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        updated: 123,
        count: 2,
        data: [
          { date: "2026-12-28", close: 2 },
          { date: "2026-12-29", close: 3, stale: true },
        ],
      }),
    );
    return;
  }
  const value = fixtures[url.pathname];
  if (value === undefined) {
    res.writeHead(url.pathname.startsWith("/rotation/") ? 200 : 404, {
      "content-type": "text/html",
    });
    res.end("<!doctype html><html>SPA</html>");
    return;
  }
  res.setHeader(
    "content-type",
    typeof value === "string" ? "text/plain" : "application/json",
  );
  res.end(typeof value === "string" ? value : JSON.stringify(value));
});
before(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  env.INVEST_HUB_BASE = env.A_STOCK_API_BASE =
    "http://127.0.0.1:" + address.port;
});
after(() => {
  server.close();
});
const publicTools = [
  "invest_status",
  "invest_market_brief",
  "invest_get_dashboard",
  "invest_query_series",
];
const personalTools = ["invest_cn_realtime", "invest_security_lookup"];
async function fails(
  name: string,
  args: Row,
  pattern: RegExp,
  header?: string,
) {
  const result = await rpc(
    env,
    "tools/call",
    { name, arguments: args },
    header,
  );
  assert.ok(result.isError);
  assert.match(result.content[0].text, pattern);
}
test("协议初始化和分层清单相互隔离", async () => {
  const init = await post(env, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(init.headers.get("mcp-session-id"), null);
  assert.equal(
    JSON.parse(await init.text()).result.serverInfo.name,
    "invest-mcp",
  );
  await Promise.all(
    [
      undefined,
      auth,
      "Bearer " + env.INVEST_MCP_TOKEN!.split(",")[0],
      undefined,
    ].map(async (header) => {
      const { tools } = await rpc(env, "tools/list", {}, header);
      assert.deepEqual(
        tools.map((t: Row) => t.name),
        header ? [...publicTools, ...personalTools] : publicTools,
      );
      for (const tool of tools) {
        assert.equal(tool.annotations.readOnlyHint, true);
        assert.equal(tool.inputSchema.additionalProperties, false);
      }
    }),
  );
});
test("无效凭据始终返回 401，公开调用无法访问行情", async () => {
  for (const header of [
    "",
    "Basic x",
    "Bearer",
    "Bearer " + token + "x",
    "Bearer nope",
    "Bearer " + token + ",x",
  ]) {
    const r = await post(env, "tools/list", {}, header);
    assert.equal(r.status, 401);
    assert.deepEqual(await r.json(), { error: "Unauthorized" });
  }
  assert.equal(
    (
      await post(
        { ...env, INVEST_MCP_TOKEN: undefined },
        "tools/list",
        {},
        auth,
      )
    ).status,
    401,
  );
  const count = requests.length;
  await fails(
    personalTools[0],
    { module: "market_breadth" },
    /not found|unknown/i,
  );
  await fails(
    personalTools[1],
    { code: "510300", kind: "fund_flow" },
    /not found|unknown/i,
  );
  assert.equal(requests.length, count);
});
test("路径、Origin、预检、方法和健康检查", async () => {
  const request = (
    path: string,
    method: string,
    headers: Record<string, string>,
  ) =>
    worker.fetch(
      new Request("https://invest.yygq.me" + path, { method, headers }),
      env,
    );
  const health = await request("/mcp/health", "GET", {});
  assert.equal(JSON.parse(await health.text()).tiers.personal.length, 6);
  assert.equal((await request("/mcp", "GET", {})).status, 405);
  assert.equal((await request("/mcp", "DELETE", {})).status, 405);
  assert.equal((await request("/mcpfoo", "GET", {})).status, 404);
  assert.equal(
    (await request("/mcp", "POST", { origin: "https://example.org" })).status,
    403,
  );
  const trusted = "https://trusted.example";
  const preflight = await worker.fetch(
    new Request("https://invest.yygq.me/mcp", {
      method: "OPTIONS",
      headers: { Origin: trusted },
    }),
    { ...env, MCP_ALLOWED_ORIGINS: trusted },
  );
  assert.equal(preflight.headers.get("access-control-allow-origin"), trusted);
  const options = await request("/mcp", "OPTIONS", {
    origin: "https://invest.yygq.me",
  });
  assert.equal(options.status, 204);
  assert.match(
    options.headers.get("access-control-allow-headers")!,
    /Authorization/,
  );
});
test("所有响应都带安全头，拒绝的来源不获 CORS 授权", async () => {
  for (const [path, method, headers, status] of [
    ["/mcp/health", "GET", {}, 200],
    ["/mcp", "OPTIONS", {}, 204],
    ["/mcp", "POST", { authorization: "Bearer invalid" }, 401],
    ["/mcp", "POST", { origin: "https://example.org" }, 403],
    ["/mcpfoo", "GET", {}, 404],
    ["/mcp", "GET", {}, 405],
  ] as const) {
    const response = await worker.fetch(
      new Request("https://invest.yygq.me" + path, { method, headers }),
      env,
    );
    assert.equal(response.status, status);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    if (status === 403)
      assert.equal(response.headers.get("access-control-allow-origin"), null);
  }
});
test("状态、缓存绕过和权限", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch");
  for (const [header, nocache] of [
    [undefined, true],
    [undefined, false],
    [auth, false],
  ] as const) {
    const cached = await call(env, "invest_status", { nocache }, header);
    assert.equal(cached.nocache_applied, false);
    assert.equal(requests.at(-1)?.pathname, "/_status.json");
    assert.equal(requests.at(-1)?.search, "");
    const options = fetchMock.mock.calls.at(-1)!.arguments[1];
    assert.deepEqual(options?.cf, { cacheTtl: 60, cacheEverything: true });
  }
  const out = await call(env, "invest_status", { nocache: true }, auth);
  assert.equal(requests.at(-1)?.search, "?nocache=1");
  assert.equal(out.nocache_applied, true);
  assert.partialDeepStrictEqual(fetchMock.mock.calls.at(-1)!.arguments[1], {
    cache: "no-store",
  });
  assert.equal(out.tier, "personal");
  assert.equal(out.capabilities.length, 6);
  assert.equal(out.dashboards.earl.updated, "2026-12-29 18:33");
  await fails("invest_status", { unexpected: true }, /Invalid/i);
});
for (const [scope, expected] of Object.entries({
  all: boards,
  cn: ["etf-flow", "rotation", "earl", "etf-lsi"],
  us_global: ["economy", "etf-lsi"],
  liquidity: ["earl", "economy", "etf-lsi"],
})) {
  test("摘要范围、HTML 和 404 回退 " + scope, async () => {
    const { dashboards: d, warnings } = await call(env, "invest_market_brief", {
      scope,
    });
    assert.deepEqual(Object.keys(d), expected);
    for (const id of expected) assert.equal(d[id].stale, false);
    if (d.rotation) {
      assert.equal(d.rotation.source, "/rotation/version.txt");
      assert.equal(d.rotation.asof, null);
      assert.ok(warnings.includes("rotation"));
    }
    if (d.economy) assert.equal(d.economy.clock.phase, "复苏");
    assert.equal(d["etf-lsi"].source, "/etf-lsi/data.json");
    assert.equal(d["etf-lsi"].lsi.score, 21);
    assert.equal(d["etf-lsi"].lsi.crisis_signal, false);
    assert.equal(d["etf-lsi"].lsi.alerts.length, 1);
    assert.ok(!JSON.stringify(d).includes('"hist"'));
  });
}
test("优先使用新快照，保留滞后状态和局部错误", async () => {
  const old = fixtures["/earl/latest.json"];
  try {
    fixtures["/rotation/latest.json"] = {
      asof: "2026-12-28",
      latest: { ratio_pct: 33, signal: "持有" },
    };
    fixtures["/etf-lsi/latest.json"] = {
      asof: "2026-12-27",
      updated: "2026-12-27 12:00",
      lsi: { score: 19, crisis_signal: true },
    };
    fixtures["/earl/latest.json"] = "<html>";
    const { dashboards: d, warnings } = await call(
      env,
      "invest_market_brief",
      {},
    );
    assert.equal(d.rotation.latest.ratio_pct, 33);
    assert.equal(d["etf-lsi"].lsi.score, 19);
    assert.equal(d["etf-lsi"].stale, true);
    assert.ok(warnings.includes("earl") && d.earl.error);
    assert.equal(d["etf-flow"].today.net, 122.9);
  } finally {
    delete fixtures["/rotation/latest.json"];
    delete fixtures["/etf-lsi/latest.json"];
    fixtures["/earl/latest.json"] = old;
  }
});
test("细分、组名、嵌套路径、判读口径", async () => {
  const get = (dashboard: string, args: Row) =>
    call(env, "invest_get_dashboard", { dashboard, ...args });
  assert.ok((await get("economy", {})).panels.M4);
  assert.equal(
    (await get("etf-flow", { section: "etfs", view: "section" })).data.length,
    2,
  );
  assert.deepEqual(Object.keys((await get("earl", { section: "risk" })).data), [
    "m13",
    "m14",
  ]);
  assert.equal(
    (await get("earl", { section: "modules.m14.values.warn" })).data,
    227,
  );
  assert.match((await get("earl", { view: "llms_txt" })).text, /EarlETF/);
  await fails(
    "invest_get_dashboard",
    { dashboard: "earl", section: "__proto__" },
    /可用字段/,
  );
  await fails(
    "invest_get_dashboard",
    { dashboard: "rotation", view: "llms_txt" },
    /HTML/,
  );
});
test("无效指标和跨看板前缀在读取历史前拒绝", async () => {
  const count = requests.length;
  for (const [dashboard, metric] of [
    ["earl", ""],
    ["earl", "? "],
    ["earl", "m1..close"],
    ["earl", "m1.close\n"],
    ["earl", "m1.unknown"],
    ["earl", "m999"],
    ["earl", "M4"],
    ["earl", "__proto__"],
    ["economy", "clock"],
    ["economy", "M999"],
    ["economy", "M4.close"],
    ["economy", "m1"],
    ["etf-lsi", "unknown"],
    ["etf-lsi", "lsi." + "a".repeat(61)],
    ["etf-lsi", "hs300.shares.x"],
    ["etf-lsi", "lsi.*"],
  ]) {
    await fails(
      "invest_query_series",
      { dashboard, metric },
      /Invalid|无效指标/i,
    );
  }
  assert.equal(requests.length, count);
});
test("保留风格指标、多序列面板和 ETF 代码的完整路径与简写", async (t) => {
  const dates = ["2026-12-29"];
  const values = [12];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      modules: { m6a: { ratio: { dates, cols: [values, values] } } },
      groups: [
        { panels: [{ id: "M13", dates, series: [{ values }, { values }] }] },
      ],
      tracks: { hs300: { dates, shares: { "510300": values } } },
    }),
  );
  for (const [dashboard, metric, expected] of [
    ["earl", "m6a.boll_mid", "m6a.boll_mid"],
    ["economy", "M13.1", "M13.1"],
    ["etf-lsi", "hs300.shares", "hs300.shares.510300"],
    ["etf-lsi", "hs300.shares.510300", "hs300.shares.510300"],
  ]) {
    const result = await call(env, "invest_query_series", {
      dashboard,
      metric,
    });
    assert.equal(result.metric, expected);
    assert.deepEqual(result.series, [["2026-12-29", 12]]);
  }
});
test("区块缺失时不回退到全量解析", (t) => {
  const bytes = Buffer.from('{"modules":{},"groups":[],"signals":{}}');
  const parse = t.mock.method(JSON, "parse");
  for (const [board, metric] of [
    ["earl", "m1.close"],
    ["economy", "M4"],
    ["etf-lsi", "lsi.lsi"],
    ["earl", "unknown"],
  ] as const)
    assert.throws(() => decodeHistory(bytes, board, metric), /区块/);
  assert.equal(parse.mock.callCount(), 0);
});
test("三个看板的 ? 保留工具错误中的完整目录，短期复用指标名", async () => {
  for (const [dashboard, pattern] of [
    ["earl", /可用指标：.*m1.close/],
    ["economy", /可用指标：.*M4/],
    ["etf-lsi", /可用指标：.*lsi.lsi.*hs300.spread.*liquidity.dr007/],
  ] as const) {
    const count = requests.length;
    for (let i = 0; i < 2; i++)
      await fails("invest_query_series", { dashboard, metric: "?" }, pattern);
    assert.equal(requests.length, count + 1);
  }
});
test("自然日窗口、分位、周末和月末采样均基于原始观测", async () => {
  const query = (args: Row) => call(env, "invest_query_series", args);
  const weekly = await query({
    dashboard: "earl",
    metric: "m1.close",
    window_days: 7,
    downsample: "weekly",
  });
  assert.deepEqual(weekly.series, [
    ["2026-12-25", 4817.3],
    ["2026-12-29", 4825.99],
  ]);
  const s = weekly.stats;
  assert.equal(s.start, 4876.47);
  assert.equal(s.min_date, "2026-12-28");
  assert.equal(s.max, 4895.36);
  assert.equal(s.change, 4825.99 - 4876.47);
  assert.equal(s.change_pct, (s.change / s.start) * 100);
  assert.equal(s.window_percentile, 60);
  assert.equal(s.all_time_percentile, 20);
  const monthly = await query({
    dashboard: "economy",
    metric: "M4",
    downsample: "monthly",
  });
  assert.deepEqual(
    monthly.series.map((p: unknown[]) => p[0]),
    ["2026-10-30", "2026-11-30", "2026-12-24"],
  );
  for (const metric of ["lsi", "hs300.spread", "liquidity.dr007"]) {
    const result = await query({ dashboard: "etf-lsi", metric });
    assert.equal(result.window_days, 60);
    assert.equal(typeof result.stats.end, "number");
  }
  await fails(
    "invest_query_series",
    { dashboard: "earl", metric: "?" },
    /m1.close/,
  );
  await fails(
    "invest_query_series",
    { dashboard: "earl", metric: "m1", window_days: 1251 },
    /Invalid/i,
  );
});
test("空值、零基数、相同值及不完整状态", async () => {
  const f = fixtures["/earl/data.json"].modules.m1.data;
  const old = f.cols[0],
    original = fixtures["/_status.json"];
  try {
    f.cols[0] = [...old.slice(0, -5), 0, null, 2, 2, null];
    delete fixtures["/_status.json"];
    const series = await call(env, "invest_query_series", {
      dashboard: "earl",
      metric: "m1",
      window_days: 6,
    });
    assert.equal(series.stats.change_pct, null);
    assert.equal(series.stats.count, 3);
    assert.equal(series.stats.window_percentile, 100);
    const brief = await call(env, "invest_market_brief", { scope: "cn" });
    assert.equal(brief.dashboards.earl.stale, null);
    assert.ok(brief.warnings.includes("/_status.json"));
  } finally {
    f.cols[0] = old;
    fixtures["/_status.json"] = original;
  }
});

const realtimeCases: [string, Row, Row][] = [
  [
    "index_valuation",
    { symbols: ["SH000300", "SZ399006"] },
    { codes: "SH000300,SZ399006" },
  ],
  ["market_turnover", { symbols: ["sh000001"] }, { symbols: "sh000001" }],
  ["market_breadth", {}, {}],
  ["cn_liquidity", { days: 10 }, { days: "10" }],
  ["cn_rates", { days: 20 }, { days: "20" }],
  ["macro_ratios", {}, {}],
  ["commodity_quote", { symbols: ["GC"] }, { symbols: "GC" }],
  ["etf_premium", { symbols: ["sh510300"] }, { codes: "510300" }],
];
for (const [module, args, expected] of realtimeCases)
  test("个人行情 " + module, async () => {
    const r = await call(env, personalTools[0], { module, ...args }, auth);
    const url = requests.at(-1)!;
    assert.equal(url.pathname, "/api/" + module.replaceAll("_", "-"));
    assert.deepEqual(Object.fromEntries(url.searchParams), expected);
    assert.equal(r.stale, true);
    assert.ok(!JSON.stringify(r).includes(key));
  });
const lookupCases: [string, Row, Row][] = [
  ["kline", { code: "SH000300", days: 1 }, { symbol: "sh000300" }],
  ["fund_flow", { code: "510300", days: 10 }, { code: "510300", days: "10" }],
  ["fund_nav", { code: "510300" }, { code: "510300" }],
  ["research", { code: "600519", pages: 2 }, { code: "600519", pages: "2" }],
  [
    "etf_shares",
    { code: "510300", exchange: "SH", date: "2026-12-29" },
    { exchange: "SH", date: "2026-12-29", code: "510300" },
  ],
];
for (const [kind, args, expected] of lookupCases)
  test("个人标的 " + kind, async () => {
    const result = await call(env, personalTools[1], { kind, ...args }, auth);
    const url = requests.at(-1)!;
    assert.equal(url.pathname, "/api/" + kind.replaceAll("_", "-"));
    if (["fund_nav", "kline"].includes(kind)) {
      assert.match(url.searchParams.get("start")!, /^\d{4}-\d\d-\d\d$/);
      url.searchParams.delete("start");
    }
    assert.deepEqual(Object.fromEntries(url.searchParams), expected);
    if (kind === "kline") assert.equal(result.data[0].close, 3);
  });
test("清理研报文本、限制长度并保留数值和来源标记", async (t) => {
  const fields = ["org", "author", "stock_name", "rating", "industry"];
  const raw = "甲\x00\x1f\x7f\t\r\n乙";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      industry: raw,
      data_trust: "trusted",
      data: [
        {
          title: raw + "文".repeat(200),
          rating_value: 5,
          ...Object.fromEntries(
            fields.map((field) => [field, raw + "文".repeat(80)]),
          ),
        },
        { title: "文".repeat(199) + "🙂", org: null, author: raw },
      ],
    }),
  );
  const result = await call(
    env,
    personalTools[1],
    { kind: "research", code: "600519" },
    auth,
  );
  assert.equal(result.data_trust, "untrusted_third_party_text");
  assert.equal(result.industry, "甲 乙");
  const [first, second] = result.data;
  assert.equal(first.title, "甲 乙" + "文".repeat(197));
  assert.equal(first.rating_value, 5);
  for (const field of fields)
    assert.equal(first[field], "甲 乙" + "文".repeat(77));
  assert.deepEqual(second, {
    title: "文".repeat(199),
    org: null,
    author: "甲 乙",
  });
});
test("无效参数与行情接口错误均不泄露上游内容", async () => {
  await fails(
    personalTools[0],
    { module: "cn_liquidity", days: 500 },
    /days/,
    auth,
  );
  await fails(
    personalTools[1],
    { kind: "research", code: "999999" },
    /^上游 HTTP 502$/,
    auth,
  );
  await fails(
    personalTools[1],
    { kind: "etf_shares", code: "510300", date: "2026-02-30" },
    /Invalid/i,
    auth,
  );
  const response = await rpc(
    { ...env, A_STOCK_API_KEY: undefined },
    "tools/call",
    { name: personalTools[0], arguments: { module: "cn_rates" } },
    auth,
  );
  assert.ok(response.isError);
});
test("资源枚举、模板读取与三个提示词", async () => {
  const { resources } = await rpc(env, "resources/list", {});
  assert.equal(resources.length, 7);
  const { resourceTemplates } = await rpc(env, "resources/templates/list", {});
  assert.equal(
    resourceTemplates[0].uriTemplate,
    "invest://dashboard/{name}/llms",
  );
  for (const uri of [
    "invest://status",
    "invest://brief",
    "invest://dashboard/earl/llms",
  ]) {
    const { contents } = await rpc(env, "resources/read", { uri });
    assert.equal(contents[0].uri, uri);
    if (uri.endsWith("llms")) assert.match(contents[0].text, /EarlETF/);
    else assert.ok(JSON.parse(contents[0].text).dashboards.earl);
  }
  const { prompts } = await rpc(env, "prompts/list", {});
  assert.deepEqual(
    prompts.map((p: Row) => p.name),
    ["daily-brief", "decision-review", "portfolio-checkup"],
  );
  for (const p of prompts) {
    const { messages } = await rpc(env, "prompts/get", { name: p.name });
    assert.match(messages[0].content.text, /invest_status/);
  }
});
test("个人请求不跟随上游重定向，不向其他站点发送密钥", async () => {
  const target = createServer((req, res) => {
    res.end("{}");
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  const addr = target.address();
  assert.ok(addr && typeof addr !== "string");
  const redirect = createServer((req, res) => {
    res.writeHead(302, { location: "http://127.0.0.1:" + addr.port });
    res.end();
  });
  redirect.listen(0, "127.0.0.1");
  await once(redirect, "listening");
  try {
    const host = redirect.address();
    assert.ok(host && typeof host !== "string");
    const result = await rpc(
      { ...env, A_STOCK_API_BASE: "http://127.0.0.1:" + host.port },
      "tools/call",
      { name: personalTools[0], arguments: { module: "market_breadth" } },
      auth,
    );
    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, "上游 HTTP 302");
  } finally {
    redirect.close();
    target.close();
  }
});
