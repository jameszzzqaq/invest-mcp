export type Env = {
  [Key in keyof Pick<Bindings, "INVEST_HUB_BASE" | "A_STOCK_API_BASE">]: string;
} & {
  INVEST_MCP_TOKEN?: string;
  A_STOCK_API_KEY?: string;
  MCP_ALLOWED_ORIGINS?: string;
};
export type Tier = "public" | "personal";
export const boards = [
  "etf-flow",
  "rotation",
  "earl",
  "economy",
  "etf-lsi",
] as const;
export type Board = (typeof boards)[number];
export type Row = Record<string, unknown>;

export function object(value: unknown): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Row)
    : {};
}
export function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(object) : [];
}
export function pick(value: unknown, fields: string): Row {
  const data = object(value);
  return Object.fromEntries(
    fields
      .split(" ")
      .filter((key) => Object.hasOwn(data, key))
      .map((key) => [key, data[key]]),
  );
}
export function mapRows(
  value: unknown,
  project: (row: Row, key: string) => unknown,
) {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, v]) => [
      key,
      project(object(v), key),
    ]),
  );
}

export async function upstream(
  base: string,
  path: string,
  ttl: number,
  key?: string,
) {
  const response = await fetch(new URL(path, base), {
    headers: key ? { "X-API-Key": key } : {},
    redirect: "manual",
    signal: AbortSignal.timeout(12000),
    ...(ttl
      ? { cf: { cacheTtl: ttl, cacheEverything: true } }
      : { cache: "no-store" as const }),
  }).catch(() => {
    throw new Error("上游请求失败或超时");
  });
  if (
    !response.ok ||
    response.headers.get("content-type")?.includes("text/html")
  ) {
    await response.body?.cancel();
    throw new Error(
      response.ok ? "上游返回 HTML" : `上游 HTTP ${response.status}`,
    );
  }
  return response;
}
export async function json(response: Response): Promise<Row> {
  const value = object(await response.json().catch(() => null));
  if (!Object.keys(value).length || value.error)
    throw new Error("上游未返回有效数据");
  return value;
}
export async function hub(env: Env, path: string, ttl: number) {
  return json(await upstream(env.INVEST_HUB_BASE, path, ttl));
}
export async function plain(env: Env, path: string) {
  const text = await (await upstream(env.INVEST_HUB_BASE, path, 180)).text();
  if (!text.trim() || /^\s*</.test(text))
    throw new Error(`${path} 暂无有效文本`);
  return text;
}
