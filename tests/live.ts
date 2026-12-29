import assert from "node:assert/strict";
import { test } from "node:test";
import { call } from "./rpc.ts";
import { boards } from "../src/upstream.ts";
const env = {
  INVEST_HUB_BASE: "https://invest.yygq.me",
  A_STOCK_API_BASE: "https://stock-api.yygq.me",
};
test("生产看板只读检查", { timeout: 60000 }, async () => {
  const status = await call(env, "invest_status", {});
  assert.equal(status.tier, "public");
  const brief = await call(env, "invest_market_brief", { scope: "all" });
  for (const id of boards) {
    assert.ok(status.dashboards[id]);
    const snap = brief.dashboards[id];
    console.log(id, snap.source, snap.asof, snap.updated, snap.status);
    assert.ok(snap.updated && !snap.error);
  }
  assert.ok(brief.dashboards.earl.modules.m1);
  assert.ok(brief.dashboards.economy.panels.M4);
  assert.equal(typeof brief.dashboards["etf-flow"].today.net, "number");
  assert.equal(typeof brief.dashboards["etf-lsi"].lsi.score, "number");
  console.log("摘要字符数", JSON.stringify(brief).length);
  for (const [dashboard, metric] of [
    ["earl", "m1.close"],
    ["economy", "M4"],
    ["etf-lsi", "lsi.lsi"],
  ]) {
    const series = await call(env, "invest_query_series", {
      dashboard,
      metric,
    });
    assert.ok(series.series.length);
    assert.equal(series.series.at(-1)[1], series.stats.end);
    console.log(metric, series.asof, series.stats.count);
  }
});
