import { z } from "zod";
import { history, type HistoricalBoard } from "./history.ts";
import { object, rows, type Env, type Row } from "./upstream.ts";

export const seriesSchema = z.strictObject({
  dashboard: z.enum(["earl", "economy", "etf-lsi"]),
  metric: z
    .string()
    .max(64)
    .regex(/^(?:\?|[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/)
    .describe(
      "如 m1.pct10、m14.ratio、M4、M13.1、hs300.spread、lsi.lsi、liquidity.dr007。输入 ? 列出可用序列。",
    ),
  window_days: z
    .int()
    .min(1)
    .max(1250)
    .default(60)
    .describe("截至序列末日的自然日数，含末日"),
  downsample: z.enum(["daily", "weekly", "monthly"]).default("daily"),
});
const columns: Record<string, string[]> = {
  m1: ["close", "ma1250", "pct10"],
  m1b: ["close", "ma1250", "ma20", "upper"],
  m2: ["ey_cn", "ey_us", "pe", "pr"],
  m12: ["hs300", "pe", "pr"],
  m3: ["hs300", "syn", "dev"],
  m3b: ["eq", "dm"],
  m4: ["r3", "index"],
  m5: ["eq", "bond", "ratio"],
  m5b: ["eq", "bond", "ratio"],
  m8: ["dy", "spread", "dy_long"],
  m9: ["d40", "d40ma"],
  m10: ["close", "fit", "up", "dn", "ma200"],
  m10b: ["close", "fit", "up", "dn", "ma200"],
  m11: ["d40", "d40ma"],
  m14: ["ratio", "estimate"],
};
const styleColumns: Record<string, string[]> = {
  ratio: ["ratio", "boll_mid", "boll_up", "boll_dn"],
  ma5: ["ratio", "ma5"],
  d40: ["d40", "d40ma"],
  indices: ["a", "b"],
};
const styleFields = Object.values(styleColumns).flat();
const earlFields: Record<string, string[]> = {
  ...columns,
  m6a: styleFields,
  m6b: styleFields,
  m6c: styleFields,
  m7: styleFields,
  m13: ["ratio"],
};
function validMetric(board: HistoricalBoard, metric: string) {
  if (metric === "?") return true;
  if (board === "earl") {
    const [id, field, extra] = metric.split(".");
    return (
      extra === undefined &&
      Object.hasOwn(earlFields, id) &&
      (field === undefined || earlFields[id].includes(field))
    );
  }
  // M12 只有状态，其他面板的多条序列按序号选择。
  if (board === "economy")
    return /^M(?:1b|[1-9]|1[013-9]|2[0-7])(?:\.[1-9]\d?)?$/.test(metric);
  return (
    /^(?:lsi|liquidity|rates|breadth|ratios)(?:\.[A-Za-z0-9_-]+)?$/.test(
      metric,
    ) ||
    /^(?:hs300|cyb|hldb)(?:\.(?:hold|idx|spread|(?:shares|chg)(?:\.\d{6})?))?$/.test(
      metric,
    )
  );
}

type Series = {
  dates: unknown[];
  values: unknown[];
  label?: unknown;
  unit?: unknown;
};
function catalog(board: HistoricalBoard, data: Row) {
  const result = new Map<string, Series>();
  function add(
    key: string,
    dates: unknown,
    values: unknown,
    label?: unknown,
    unit?: unknown,
  ) {
    if (
      !Array.isArray(dates) ||
      !Array.isArray(values) ||
      !dates.length ||
      dates.length !== values.length
    )
      return;
    result.set(key, { dates, values, label, unit });
  }
  function packed(id: string, block: Row, names: string[]) {
    if (Array.isArray(block.cols))
      block.cols.forEach((v, i) =>
        add(`${id}.${names[i] ?? i}`, block.dates, v),
      );
  }
  if (board === "earl")
    for (const [id, value] of Object.entries(object(data.modules))) {
      const m = object(value);
      packed(
        id,
        object(m.data),
        m.fb ? ["dy_long", "spread"] : (columns[id] ?? []),
      );
      add(id + ".ratio", m.dates, m.ratio);
      for (const [name, fields] of Object.entries(styleColumns))
        packed(id, object(m[name]), fields);
    }
  if (board === "economy")
    for (const g of rows(data.groups))
      for (const p of rows(g.panels)) {
        rows(p.series).forEach((s, i) =>
          add(
            String(p.id) + (i ? "." + i : ""),
            p.dates,
            s.values,
            s.name,
            p.unit,
          ),
        );
      }
  if (board === "etf-lsi") {
    const lsi = object(data.lsi);
    for (const [key, v] of Object.entries(object(lsi.hist)))
      add("lsi." + key, lsi.cal, v);
    for (const [key, value] of Object.entries(object(data.tracks))) {
      const track = object(value);
      for (const f of ["hold", "idx", "spread"])
        add(key + "." + f, track.dates, track[f]);
      for (const f of ["shares", "chg"])
        for (const [code, v] of Object.entries(object(track[f])))
          add(`${key}.${f}.${code}`, track.dates, v);
    }
    for (const [key, v] of Object.entries(object(object(data.ratios).items)))
      add("ratios." + key, object(v).dates, object(v).values, object(v).title);
    for (const key of ["liquidity", "rates", "breadth"]) {
      const signal = object(object(data.signals)[key]);
      const records = rows(signal.history ?? signal.data);
      const dates = records.map((r) => r.date);
      const fields = new Set(records.flatMap((r) => Object.keys(r)));
      for (const field of fields)
        if (records.some((r) => typeof r[field] === "number"))
          add(
            key + "." + field,
            dates,
            records.map((r) => r[field]),
            field,
            signal.unit,
          );
    }
  }
  return result;
}

// 每个实例只缓存三个看板的公开指标名，不保留原始历史或请求对象。
const discovery = new Map<
  HistoricalBoard,
  {
    base: string;
    expires: number;
    names: string;
  }
>();

const day = 86400000;
type Point = [string, number];
export async function querySeries(
  env: Env,
  { dashboard, metric, window_days, downsample }: z.infer<typeof seriesSchema>,
) {
  if (!validMetric(dashboard, metric))
    throw new Error("无效指标，请输入 ? 列出可用序列");
  if (metric === "?") {
    const cached = discovery.get(dashboard);
    if (cached?.base === env.INVEST_HUB_BASE && cached.expires > Date.now())
      throw new Error(cached.names);
  }
  const data = await history(env, dashboard, metric);
  const available = catalog(dashboard, data);
  const key = available.has(metric)
    ? metric
    : [...available.keys()].find((k) => k.startsWith(metric + "."));
  const series = key && available.get(key);
  if (!series) {
    const names = "可用指标：" + [...available.keys()].join(", ");
    if (metric === "?" && available.size)
      discovery.set(dashboard, {
        base: env.INVEST_HUB_BASE,
        expires: Date.now() + 60_000,
        names,
      });
    throw new Error(names);
  }
  const { dates, values, label, unit } = series;
  let last = values.length - 1;
  while (
    last >= 0 &&
    (!Number.isFinite(values[last]) || typeof dates[last] !== "string")
  )
    last--;
  if (last < 0) throw new Error("序列缺少有效数值");
  const end = Number(values[last]);
  const asof = String(dates[last]);
  const from = new Date(Date.parse(asof) - (window_days - 1) * day)
    .toISOString()
    .slice(0, 10);
  const points: Point[] = [];
  let total = 0,
    below = 0,
    rank = 0;
  let min: Point = [asof, end],
    max: Point = [asof, end];
  for (let i = 0; i <= last; i++) {
    const date = dates[i],
      value = values[i];
    if (
      typeof date !== "string" ||
      typeof value !== "number" ||
      !Number.isFinite(value)
    )
      continue;
    total++;
    if (value <= end) below++;
    if (date < from) continue;
    if (value <= end) rank++;
    if (value <= min[1]) min = [date, value];
    if (value >= max[1]) max = [date, value];
    points.push([date, value]);
  }
  const buckets = new Map<string | number, Point>();
  for (const point of points) {
    const date = point[0];
    const bucket =
      downsample === "monthly"
        ? date.slice(0, 7)
        : downsample === "weekly"
          ? Math.floor((Date.parse(date) / day + 3) / 7)
          : date;
    buckets.set(bucket, point);
  }
  const [start_date, start] = points[0];
  const change = end - start;
  return {
    dashboard,
    metric: key,
    label,
    unit,
    asof,
    stale:
      dashboard === "earl"
        ? Object.hasOwn(object(data.stale), metric.split(".")[0])
        : null,
    window_days,
    downsample,
    stats: {
      start_date,
      start,
      end_date: asof,
      end,
      change,
      change_pct: start === 0 ? null : (change / start) * 100,
      min: min[1],
      min_date: min[0],
      max: max[1],
      max_date: max[0],
      count: points.length,
      window_percentile: (rank / points.length) * 100,
      all_time_percentile: (below / total) * 100,
      history_count: total,
    },
    series: [...buckets.values()],
  };
}
