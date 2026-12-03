---
name: poe2-market-pricing
description: 查询与刷新国际服（poe.ninja）及腾讯服（poecurrency.top）的行情汇率与物品单件价格，并据此换算过滤器价格条件阈值。只要用户询问物价、神圣/崇高/混沌/剥离石汇率、要按当前物价调整价格档位、或遇到行情缺失警告时，应先读取本技能。集市里逐件的在售挂单走 poe2-trade-search。
---

# 行情查询与价格档位工作流

## 行情来源与换算规则

- **国际服 POE2**：通货、传奇、玩法、符文、精髓等行情取自 `poe.ninja`。
- **腾讯服 POE2**：基础物价与汇率取自 `poecurrency.top`，传奇单件价格参考国际服对应赛季的 `poe.ninja` 挂牌并按国服汇率折算。
- 本工具比较价格条件时，统一把所有端点折算成**崇高石（E）**等价比较：
  - `exalted`（E）与 `chaos`（C）按汇率 `divineToExalted` / `divineToChaos` 换算；
  - `annulment`（剥离石）按剥离石自身行情报价作为锚点换算；
  - `divine`（D）按 `divineToExalted` 换算。

## 标准步骤

1. 先调用 `app_status` 或 `market_leagues` 确认当前服务器与目标赛季。
2. 调用 `market_query(league?, query?, itemIds?)` 查看汇率与目标物品单件价格。
3. 若返回 `available: false`（本地尚无该赛季有效快照），调用 `market_refresh(league?)` 刷新公开行情后再查询。
4. 帮用户调整价格条件时，在回复中列出本次参考的汇率（如 `1 D ≈ xxx E`、`1 C ≈ xx E`）与行情时间，方便用户判断阈值是否合理。
5. 缺少行情报价的个别物品不会被价格条件命中，但不会阻断过滤器生成；锚点通货缺少报价时预览会给出提醒。
