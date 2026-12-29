import { z } from "zod";
import { json, rows, upstream, type Env, type Row } from "./upstream.ts";

export const realtimeSchema = z.strictObject({
  module: z.enum([
    "index_valuation",
    "cn_liquidity",
    "market_breadth",
    "market_turnover",
    "etf_premium",
    "cn_rates",
    "macro_ratios",
    "commodity_quote",
  ]),
  symbols: z
    .array(z.string().regex(/^[A-Za-z0-9]{1,10}$/))
    .min(1)
    .max(12)
    .optional()
    .describe(
      "仅估值、成交额、折溢价、商品报价可用。如 SH000300、sh000001、510300、AU0。",
    ),
  days: z
    .int()
    .min(5)
    .max(1200)
    .optional()
    .describe("资金面 5–250，利率 20–1200"),
});
export const lookupSchema = z.strictObject({
  code: z
    .string()
    .regex(/^(sh|sz|bj)?\d{6}$/i)
    .describe("六位证券代码。指数 K 线显式指定市场，如 sh000300。"),
  kind: z.enum(["kline", "fund_flow", "fund_nav", "research", "etf_shares"]),
  days: z
    .int()
    .min(1)
    .max(240)
    .optional()
    .describe("K 线、净值或资金流的最近记录数，默认 20"),
  pages: z.int().min(1).max(10).optional().describe("研报页数，默认 1"),
  exchange: z
    .enum(["SH", "SZ", "ALL"])
    .optional()
    .describe("ETF 份额交易所，或 K 线市场"),
  date: z.iso
    .date()
    .optional()
    .describe("上交所 ETF 份额历史日，深交所仅有快照"),
});

function sanitizeResearch(row: Row) {
  for (const field of [
    "title",
    "org",
    "author",
    "stock_name",
    "rating",
    "industry",
  ]) {
    const value = row[field];
    if (typeof value !== "string") continue;
    const limit = field === "title" ? 200 : 80;
    row[field] = value
      .replace(/[\r\n\t]+/g, " ")
      .replace(/[\x00-\x1f\x7f]/g, "")
      .trim()
      .slice(0, limit)
      .replace(/[\uD800-\uDBFF]$/, "");
  }
}

async function stock(
  env: Env,
  name: string,
  params: URLSearchParams,
  limit: number,
) {
  if (!env.A_STOCK_API_KEY?.trim()) throw new Error("服务端未配置行情密钥");
  const path = "/api/" + name.replaceAll("_", "-");
  const url = params.size ? path + "?" + params : path;
  const data = await json(
    await upstream(env.A_STOCK_API_BASE, url, 0, env.A_STOCK_API_KEY),
  );
  const items = rows(data.data);
  const recent = ["research", "fund_flow"].includes(name)
    ? items.slice(0, limit)
    : items.slice(-limit);
  if (name === "research") {
    sanitizeResearch(data);
    recent.forEach(sanitizeResearch);
    data.data_trust = "untrusted_third_party_text";
  }
  return {
    ...data,
    source: path,
    stale:
      data.stale ?? (items.some((row) => row.stale === true) ? true : null),
    ...(Array.isArray(data.data)
      ? {
          data: recent,
          returned: recent.length,
          truncated: items.length > recent.length,
        }
      : {}),
  };
}

export function realtime(
  env: Env,
  { module, symbols, days }: z.infer<typeof realtimeSchema>,
) {
  const params = new URLSearchParams();
  if (symbols) {
    const allowed: Record<string, RegExp> = {
      index_valuation: /^(?:(?:SH|SZ|BJ)?\d{6}|HKHSTECH|CSIH30269|NDX|SP500)$/i,
      market_turnover: /^(SH|SZ|BJ)\d{6}$/i,
      etf_premium: /^(SH|SZ)?\d{6}$/i,
      commodity_quote: /^(AU0|AG0|SC0|GC|SI|CL|OIL)$/i,
    };
    if (!allowed[module] || !symbols.every((s) => allowed[module].test(s)))
      throw new Error("当前模块不支持所给 symbols");
    const codes = symbols.map((s) =>
      module === "etf_premium"
        ? s.slice(-6)
        : module === "market_turnover"
          ? s.toLowerCase()
          : s.toUpperCase(),
    );
    params.set(
      ["index_valuation", "etf_premium"].includes(module) ? "codes" : "symbols",
      codes.join(","),
    );
  }
  if (days != null) {
    if (!(
      (module === "cn_rates" && days >= 20) ||
      (module === "cn_liquidity" && days <= 250)
    ))
      throw new Error("当前模块不支持所给 days");
    params.set("days", String(days));
  }
  return stock(env, module, params, days ?? (module === "cn_rates" ? 250 : 60));
}

export function lookup(
  env: Env,
  { kind, code, days, pages, exchange, date }: z.infer<typeof lookupSchema>,
) {
  if (
    (pages && kind !== "research") ||
    (days && !["kline", "fund_flow", "fund_nav"].includes(kind)) ||
    (exchange && !["kline", "etf_shares"].includes(kind)) ||
    (date && kind !== "etf_shares")
  )
    throw new Error("参数与 kind 不匹配");
  const digits = code.slice(-6);
  const prefix = code.slice(0, -6).toUpperCase();
  if (prefix && exchange && exchange !== "ALL" && prefix !== exchange)
    throw new Error("交易所与代码前缀冲突");
  const count = days ?? 20;
  const params = new URLSearchParams();
  if (kind === "kline") {
    const market =
      prefix ||
      (exchange !== "ALL" && exchange) ||
      (/^92|^[48]/.test(digits) ? "BJ" : /^[569]/.test(digits) ? "SH" : "SZ");
    params.set("symbol", market.toLowerCase() + digits);
  } else params.set("code", digits);
  if (kind === "kline" || kind === "fund_nav") {
    const start = new Date(
      Date.now() + 8 * 3600000 - (count * 2 + 15) * 86400000,
    );
    params.set("start", start.toISOString().slice(0, 10));
  }
  if (kind === "fund_flow") params.set("days", String(count));
  if (kind === "research") params.set("pages", String(pages ?? 1));
  if (kind === "etf_shares") {
    if (prefix === "BJ") throw new Error("仅支持沪深 ETF 份额");
    params.set("exchange", exchange || prefix || "ALL");
    if (date) params.set("date", date);
  }
  return stock(env, kind, params, kind === "research" ? 30 : count);
}
