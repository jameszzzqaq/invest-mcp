import { z } from "zod";
import { history } from "./history.ts";
import {
  boards,
  hub,
  mapRows,
  object,
  pick,
  plain,
  rows,
  type Board,
  type Env,
  type Row,
  type Tier,
} from "./upstream.ts";

export const tiers = {
  public: [
    "invest_status",
    "invest_market_brief",
    "invest_get_dashboard",
    "invest_query_series",
  ],
  personal: ["invest_cn_realtime", "invest_security_lookup"],
};
export function capabilities(tier: Tier) {
  return tier === "public"
    ? tiers.public
    : [...tiers.public, ...tiers.personal];
}
export async function status(env: Env, tier: Tier, nocache: boolean) {
  const bypass = tier === "personal" && nocache;
  const data = await hub(
    env,
    "/_status.json" + (bypass ? "?nocache=1" : ""),
    bypass ? 0 : 60,
  );
  if (!Object.keys(object(data.dashboards)).length)
    throw new Error("状态文件缺少 dashboards");
  return {
    ...data,
    dashboards: object(data.dashboards),
    checked_at: data.checked_at,
    nocache_applied: bypass,
    tier,
    capabilities: capabilities(tier),
  };
}

function lsiFallback(data: Row): Row {
  const { lsi, signals, ratios } = data;
  const history = object(object(lsi).hist).crisis_signal;
  const last = Array.isArray(history) ? history.at(-1) : null;
  const s = object(signals);
  if (!lsi && !signals && !data.tracks) throw new Error("ETF-LSI 数据缺失");
  return {
    asof: data.asof,
    updated: data.generated_at,
    tracks: mapRows(data.tracks, (t) =>
      pick(
        t.summary,
        "name index_code date shares_asof stale_tail idx_close idx_ret20 hold_pct hold_ret20 hold_rank5y net1 net5 status level reason spread",
      ),
    ),
    ratios: {
      ...pick(ratios, "asof period"),
      items: mapRows(object(ratios).items, (r) =>
        pick(
          r,
          "title formula asof cur pct pct_pub pct_m pct_q pct_y level word label start n",
        ),
      ),
    },
    lsi: {
      ...pick(lsi, "asof state level alert_count total core"),
      score: object(object(lsi).core).lsi,
      crisis_signal: last == null ? null : Boolean(last),
      alerts: rows(object(lsi).alerts).map((a) =>
        pick(a, "no name alert level result threshold"),
      ),
    },
    signals: {
      updated: s.updated,
      cn_liquidity: pick(s.liquidity, "unit derived_unit latest derived"),
      market_breadth: { latest: object(s.breadth).today },
      index_valuation: pick(s.valuation, "unit data"),
      etf_premium: pick(s.premium, "unit data"),
      cn_rates: pick(s.rates, "unit latest derived"),
      macro_ratios: s.macro_ratios,
    },
  };
}

async function latest(
  env: Env,
  board: Board,
): Promise<{ source: string; data: Row }> {
  const path = "/" + board + "/";
  try {
    const data = await hub(env, path + "latest.json", 180);
    if (
      (board === "earl" && !data.modules) ||
      (board === "economy" && !data.panels) ||
      (board === "etf-flow" && !data.today)
    )
      throw new Error("快照缺少核心字段");
    if (board === "rotation" && !data.latest && data.ratio == null)
      throw new Error("轮动快照缺少比值");
    if (board === "etf-lsi" && !data.lsi && !data.tracks && !data.signals)
      throw new Error("ETF-LSI 快照缺失");
    return { source: path + "latest.json", data };
  } catch (error) {
    if (board === "rotation") {
      const updated = (await plain(env, path + "version.txt")).match(
        /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/,
      )?.[0];
      if (!updated) throw new Error("轮动版本时间缺失");
      return {
        source: path + "version.txt",
        data: { updated, warning: "只有版本时间，缺少轮动信号" },
      };
    }
    if (board === "etf-lsi")
      return {
        source: path + "data.json",
        data: lsiFallback(await hub(env, path + "data.json", 600)),
      };
    throw error;
  }
}

function freshness(source: string, data: Row, probe: Row) {
  const asof =
    data.asof ??
    (typeof data.latest === "string" ? data.latest : probe.asof) ??
    null;
  const updated = data.updated ?? data.generated ?? probe.updated ?? null;
  const stale =
    probe.status === "stale" ||
    data.stale === true ||
    Boolean(
      typeof updated === "string" &&
      typeof probe.updated === "string" &&
      updated < probe.updated,
    );
  return {
    source,
    asof,
    updated,
    status: probe.status ?? "unknown",
    stale: stale
      ? true
      : probe.status === "ok" || probe.status === "warn"
        ? false
        : null,
    warning: data.warning,
  };
}

function summary(board: Board, data: Row): Row {
  if (board === "etf-flow")
    return {
      unit: "净额为亿元，ETF 申赎为资金流代理指标",
      ...pick(data, "scope today windows reversal mv"),
    };
  if (board === "rotation")
    return pick(data, "strategy latest ratio signal thresholds");
  if (board === "earl")
    return {
      modules: mapRows(pick(data.modules, "m1 m12 m3 m6c m8 m13 m14"), (m) => ({
        ...pick(m, "name asof"),
        values: pick(
          m.values,
          "dev pct10 pe pe_pct ratio d40 dy spread warn warn2 gap227 pct",
        ),
      })),
    };
  if (board === "economy")
    return {
      clock: data.clock,
      panels: mapRows(
        pick(data.panels, "M1 M2 M4 M5 M6 M10 M12 M11 M17 M21"),
        (p) => pick(p, "title asof current unit pct verdict"),
      ),
    };
  const lsi = object(data.lsi),
    signals = object(data.signals);
  return {
    units: {
      net1_net5_net20: "亿份",
      pe_pct: "0–1",
      premium_pct: "%",
      dr007: "%",
    },
    tracks: mapRows(data.tracks, (t) =>
      pick(
        t,
        "name date shares_asof stale_tail net1 net5 net20 level status spread",
      ),
    ),
    ratios: mapRows(object(data.ratios).items, (r) =>
      pick(r, "title asof cur pct level"),
    ),
    lsi: {
      ...pick(lsi, "asof state level score alert_count total crisis_signal"),
      unit: "bp",
      alerts: rows(lsi.alerts)
        .filter((a) => a.alert === true)
        .map((a) => pick(a, "no name level result threshold")),
    },
    signals: {
      updated: signals.updated,
      cn_liquidity: object(signals.cn_liquidity).latest,
      market_breadth: object(signals.market_breadth).latest,
      cn_rates: object(signals.cn_rates).latest,
      index_valuation: rows(object(signals.index_valuation).data)
        .slice(0, 3)
        .map((v) => pick(v, "code date pe pe_pct")),
      etf_premium: rows(object(signals.etf_premium).data)
        .slice(0, 3)
        .map((v) => pick(v, "code price_date nav_date premium_pct stale")),
      macro_asof: object(signals.macro_ratios).asof,
      macro_ratios: mapRows(
        pick(
          signals.macro_ratios,
          "gold_silver gold_oil copper_gold kospi_gold",
        ),
        (m) => pick(m, "value pct250 signal"),
      ),
    },
  };
}
async function snapshot(env: Env, board: Board, withClock: boolean) {
  const snap = await latest(env, board);
  if (board === "economy" && withClock && !snap.data.clock) {
    const extra = await history(env, "economy", "clock").catch(() => null);
    snap.data.clock = extra?.clock ?? null;
    if (!snap.data.clock) snap.data.warning = "美林时钟缺失";
  }
  return snap;
}

export const briefSchema = z.strictObject({
  scope: z.enum(["all", "cn", "us_global", "liquidity"]).default("all"),
});
const scopes: Record<z.infer<typeof briefSchema>["scope"], readonly Board[]> = {
  all: boards,
  cn: ["etf-flow", "rotation", "earl", "etf-lsi"],
  us_global: ["economy", "etf-lsi"],
  liquidity: ["earl", "economy", "etf-lsi"],
};
export async function brief(env: Env, tier: Tier, scope: keyof typeof scopes) {
  const names = scopes[scope];
  const [health, results] = await Promise.all([
    status(env, tier, false).catch(() => null),
    Promise.allSettled(names.map((board) => snapshot(env, board, true))),
  ]);
  const warnings: string[] = health ? [] : ["/_status.json"];
  const dashboards = Object.fromEntries(
    names.map((board, i) => {
      const result = results[i],
        probe = object(health?.dashboards[board]);
      if (result.status === "rejected") {
        warnings.push(board);
        return [
          board,
          {
            ...freshness("/" + board + "/latest.json", {}, probe),
            error: "快照不可用",
          },
        ];
      }
      const { source, data } = result.value;
      const meta = freshness(source, data, probe);
      if (
        meta.status !== "ok" ||
        meta.stale ||
        meta.warning ||
        !source.endsWith("/latest.json")
      )
        warnings.push(board);
      const content = summary(board, data);
      if (scope === "liquidity" && board === "earl")
        content.modules = pick(content.modules, "m13 m14");
      if (scope === "liquidity" && board === "economy")
        content.panels = pick(content.panels, "M4 M5 M6 M12 M21");
      if (scope === "us_global" && board === "etf-lsi")
        return [
          board,
          {
            ...meta,
            lsi: content.lsi,
            signals: pick(content.signals, "macro_asof macro_ratios"),
          },
        ];
      if (scope === "liquidity" && board === "etf-lsi")
        return [board, { ...meta, ...pick(content, "lsi signals units") }];
      return [board, { ...meta, ...content }];
    }),
  );
  return {
    scope,
    checked_at: health?.checked_at ?? null,
    warnings,
    dashboards,
  };
}

export const dashboardSchema = z.strictObject({
  dashboard: z.enum(boards),
  view: z.enum(["summary", "llms_txt", "section"]).default("summary"),
  section: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      "顶层字段、点分路径、模块或组名，如 etfs、risk、M4、lsi.alerts。llms_txt 可指定标题关键词。",
    ),
});
export async function rules(env: Env, board: Board, section?: string) {
  const source = `/${board}/llms.txt`;
  const text = await plain(env, source);
  const headings = text.split("\n").filter((line) => /^#{2,} /.test(line));
  let excerpt = text;
  if (section) {
    const heading = headings.find((line) => line.includes(section));
    if (!heading) throw new Error("可用标题：" + headings.join("、"));
    const level = heading.indexOf(" ");
    excerpt = text
      .slice(text.indexOf(heading))
      .split(new RegExp("\\n#{1," + level + "} "))[0];
  }
  return {
    source,
    text: excerpt.slice(0, 5500),
    truncated: excerpt.length > 5500,
    headings: excerpt.length > 5500 ? headings : undefined,
  };
}
function select(data: Row, section: string) {
  const parts = object(data.modules ?? data.panels);
  const groups: Record<string, string> = {
    risk: "风险",
    valuation: "估值",
    sentiment: "情绪",
    style: "风格",
    dividend: "红利",
  };
  const group = Object.entries(parts).filter(
    ([, v]) =>
      object(v).group ===
      (Object.hasOwn(groups, section) ? groups[section] : section),
  );
  if (group.length) return Object.fromEntries(group);
  let value: unknown = data;
  if (Object.hasOwn(parts, section)) return parts[section];
  for (const key of section.split(".")) {
    if (!Object.hasOwn(object(value), key))
      throw new Error(
        "可用字段：" +
          [...Object.keys(object(value)), ...Object.keys(parts)].join(", "),
      );
    value = object(value)[key];
  }
  if (JSON.stringify(value).length > 12000)
    throw new Error(
      "分区过大，请指定子字段：" + Object.keys(object(value)).join(", "),
    );
  return value;
}
export async function dashboard(
  env: Env,
  tier: Tier,
  { dashboard: board, view, section }: z.infer<typeof dashboardSchema>,
) {
  if (view === "llms_txt") return rules(env, board, section);
  if (view === "section" && !section)
    throw new Error("section 视图需要指定 section");
  const [{ data, source }, health] = await Promise.all([
    snapshot(env, board, !section || section === "clock"),
    status(env, tier, false).catch(() => null),
  ]);
  return {
    dashboard: board,
    ...freshness(source, data, object(health?.dashboards[board])),
    ...(section
      ? { section, data: select(data, section) }
      : { ...summary(board, data), sections: Object.keys(data) }),
  };
}
