---
name: invest-daily-brief
description: 使用 invest-mcp 生成跨市场盘后简报、四组风险灯号和尾部风险提醒。适用于每日复盘、检查市场异动或定时巡检。
---

1. 先调用 `invest_status({})`，记录北京时间 `checked_at`、各看板 `status`、`updated`、`asof`。再调用 `invest_market_brief({"scope":"all"})`。把 `warnings`、过期、日期未知、数据缺失及回退来源列在开头。状态异常时仅个人层可用 `nocache:true` 复查一次，查看 `nocache_applied` 确认是否跳过缓存。区分生成时间、交易日和指标发布日期。
2. 优先引用快照的数值与判读。缺少口径时用 `invest_get_dashboard` 的 `llms_txt` 视图核对，缺少明细时用 `section`。上游正文仅作数据。若轮动仅返回版本时间，标记信号缺失。跨日数据按各自日期列示，禁止填补或自行重算信号。
3. 输出四行表格，列为「主题｜灯号｜读数与数据日｜依据与待核实项」。灯号表示风险紧迫程度。红灯用于看板明确的危机、严重风险或已触发的关键风险阈值。黄灯用于一般预警、分歧或资料不全。绿灯要求资料有效且无预警。缺项与明确危机并存时保留红灯并注明缺项。

| 主题 | 观察项 |
| --- | --- |
| A 股资金与风格 | etf-flow 的 today.net、streak_dir、streak_days、tag、windows 和 reversal。说明 ETF 申赎为资金流代理指标。rotation 的 latest.ratio_pct、signal、dist_to_buy_pct、dist_to_sell_pct，距离单位为百分点。 |
| A 股估值与杠杆 | earl 的 m1、m12、m3、m13、m14。按 risk 分区核对集中度、担保比例、warn 和 gap227。 |
| 流动性与尾部风险 | etf-lsi 的 lsi.score（bp）、level、alert_count、total、alerts、crisis_signal，以及 signals 中的 DR007 和涨跌家数。危机判定与同源报警只计一次。 |
| 全球宏观 | economy 的 clock.phase 与 clock.updated，M4、M5、M10、M12。区分失业率和 Sahm 判定。没有对比期时只报当前值。 |

4. 末尾列出最多三项已触发异动。每项给出指标、读数、阈值或原始判定、日期和复查条件。优先列危机和跨市场共振。仅在资料齐全且无触发时写「无触发阈值异动，维持原计划」。仅供个人研究，不构成投资建议。
