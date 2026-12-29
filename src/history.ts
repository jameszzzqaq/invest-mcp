import { Buffer } from "node:buffer";
import { object, upstream, type Env, type Row } from "./upstream.ts";

export type HistoricalBoard = "earl" | "economy" | "etf-lsi";

// 在字节偏移上定位目标对象，避免为单个指标解析其他面板的多年历史。
function extract(bytes: Buffer, raw: string, pattern: RegExp): Row | undefined {
  const match = pattern.exec(raw);
  if (!match) return;
  const start = raw.indexOf("{", match.index);
  const tokens = /[{}]/g;
  tokens.lastIndex = start;
  let depth = 0;
  for (let token; (token = tokens.exec(raw));) {
    if (token[0] === "{") depth++;
    if (token[0] === "}" && --depth === 0) {
      try {
        return object(
          JSON.parse(bytes.toString("utf8", start, tokens.lastIndex)),
        );
      } catch {
        return undefined;
      }
    }
  }
}

export async function history(
  env: Env,
  board: HistoricalBoard,
  metric: string,
): Promise<Row> {
  const response = await upstream(
    env.INVEST_HUB_BASE,
    `/${board}/data.json`,
    600,
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  return decodeHistory(bytes, board, metric);
}
export function decodeHistory(
  bytes: Buffer,
  board: HistoricalBoard,
  metric: string,
): Row {
  // 只有显式发现请求需要整份目录，提取失败时禁止回退为全量解析。
  if (metric === "?") {
    try {
      return object(JSON.parse(bytes.toString()));
    } catch {
      throw new Error("历史数据格式错误");
    }
  }
  const raw = bytes.toString("latin1");
  const id = metric.split(".")[0];
  if (board === "earl" && /^m\d+[a-z]?$/.test(id)) {
    const module = extract(bytes, raw, new RegExp(`"${id}"\\s*:\\s*\\{`));
    if (module)
      return {
        modules: { [id]: module },
        stale: extract(bytes, raw, /"stale"\s*:\s*\{/),
      };
  }
  if (board === "economy" && id === "clock") {
    const clock = extract(bytes, raw, /"clock"\s*:\s*\{/);
    if (clock) return { clock };
  }
  if (board === "economy" && /^M\d+[a-z]?$/.test(id)) {
    const panel = extract(
      bytes,
      raw,
      new RegExp(`\\{\\s*"id"\\s*:\\s*"${id}"`),
    );
    if (panel) return { groups: [{ panels: [panel] }] };
  }
  if (board === "etf-lsi" && id === "lsi") {
    const lsi = extract(bytes, raw, /"lsi"\s*:\s*\{/);
    if (lsi) return { lsi };
  }
  if (board === "etf-lsi" && ["hs300", "cyb", "hldb"].includes(id)) {
    const track = extract(bytes, raw, new RegExp(`"${id}"\\s*:\\s*\\{`));
    if (track) return { tracks: { [id]: track } };
  }
  if (
    board === "etf-lsi" &&
    ["liquidity", "rates", "breadth", "ratios"].includes(id)
  ) {
    const section = extract(bytes, raw, new RegExp(`"${id}"\\s*:\\s*\\{`));
    if (section)
      return id === "ratios"
        ? { ratios: section }
        : { signals: { [id]: section } };
  }
  throw new Error("历史数据缺少目标区块或格式错误");
}
