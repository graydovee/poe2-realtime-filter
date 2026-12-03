---
name: poe2-trade-search
description: 查询官方集市的在售挂单：按物品名称、基底、词缀搜索装备、宝石和珠宝，国际服回复最便宜的挂单和搜索链接，腾讯服回复带着完整条件的搜索链接。只要用户提到集市、集市搜、在售、挂单、卖家，或要找带某条词缀的某件装备、宝石、珠宝，应先读取本技能。
---

# 集市挂单查询

国际服的接口在 `https://www.pathofexile.com`，腾讯服（国服）在 `https://poe.game.qq.com`。请求都带 `Accept: application/json`。

- **国际服**：按步骤 1–7 查询，回复挂单和集市链接。
- **腾讯服**：按步骤 1–4、6、7 查询，回复集市链接。链接带着完整的查询条件，在浏览器里打开就是结果页。
- 数据表接口（`/api/trade2/data/...`）两个服都请求；挂单接口（`/api/trade2/search`、`/api/trade2/fetch`）在国际服请求。

## 步骤

1. **定服务器和赛季**
   - 用户说了国际服 / 国服（腾讯服）就用对应的，否则用 `app_status` 返回的当前服务器。
   - 赛季：`http_request` 请求 `{host}/api/trade2/data/leagues`，`result[0].id` 是最新赛季。用户说专家、永久服（标准）时取列表里对应的 `id`。同一会话里取过的赛季表直接复用。
2. **核对物品写法**（集市按准确名称匹配）
   - 中文名在国际服先用 `catalog_search` 换成英文名。
   - `http_request` 请求 `{host}/api/trade2/data/items`，`contains` 传名称，取条目里的准确写法：`name` 是传奇名，`type` 是基底名；带 `disc: "legacy"` 的是旧版物品。
   - 请求体里传奇同时填 `name` 和 `type`；基底、通货、宝石只填 `type`，值用基底名或宝石名。
3. **找词缀 id**（按词缀过滤时）
   - `http_request` 请求 `{host}/api/trade2/data/stats`，`contains` 传词缀文字。天赋的名字前面带「配置」（国际服是 `Allocates`），例如「奇术发生器」搜到的是 `配置 奇术发生器`。
   - 把搜到的全部 id 放进同一个 `count` 组，末尾的 `|数字` 是 id 的一部分。
   - 国际服的词缀库是英文的：中文词缀改查腾讯服的词缀库（`https://poe.game.qq.com/api/trade2/data/stats`）拿 id，两个服的 id 通用。
   - 对上含义不同的几条词缀时按用户的原意选，拿不准就把候选列给用户。
4. **拼请求体**

   ```json
   {
     "query": {
       "status": { "option": "securable" },
       "name": "Megalomaniac",
       "type": "Diamond",
       "stats": [
         { "type": "count", "value": { "min": 1 }, "filters": [ { "id": "enchant.stat_2954116742|56666" } ] }
       ]
     },
     "sort": { "price": "asc" }
   }
   ```

   - `status` 是交易方式：`securable` 即时买断（默认）、`available` 即时买断或当面、`online` 在线当面、`any` 不限。
   - 几条词缀都要满足时各放进一个 `and` 组（`{ "type": "and", "filters": [...] }`）；限定数值时在词缀上加 `"value": { "min": 30 }`。
   - 附加筛选放在 `query.filters`，写法见下表。
5. **国际服取挂单**（腾讯服从第 4 步直接到第 6 步）
   - `http_request` 用 `POST` 请求 `{host}/api/trade2/search/poe2/{赛季}`，`body` 是上面的请求体，`maxChars` 传 `8000`（返回的 100 个挂单 id 超过默认上限）。返回的 `total` 是挂单总数（最多显示 10000），`result` 是按价格从低到高的挂单 id。
   - 再用 `GET` 请求 `{host}/api/trade2/fetch/{前 10 个 id，逗号连接}?query={上一步返回的 id}`，`pick` 传 `result`，`fields` 传 `item.name`、`item.typeLine`、`item.corrupted`、`item.notableProperties.name`、`item.explicitMods`、`listing.price`、`listing.indexed`、`listing.account.name`、`listing.account.lastCharacterName`、`listing.account.online`。
   - 即时买断没有结果时把 `status` 改成 `online` 再查一次。
   - 用户要看某件装备的词缀数值或天赋说明时，再取 `item.properties`、`item.notableProperties.values`。
6. **给出链接**

   `[集市 · 国际服 · Forbidden Rites](https://www.pathofexile.com/trade2/search/poe2/Forbidden Rites?q={"query":{"status":{"option":"securable"},"name":"Megalomaniac","type":"Diamond"},"sort":{"price":"asc"}})`

   `q` 后面直接放请求体 JSON，写成一行；地址里的空格、中文和引号都原样写，界面会自动编码。
7. **写回复**：写法与下面的示例相同，内容换成这次查询的结果，回复到示例的最后一句为止。

   腾讯服的回复示例：

   ```markdown
   查询条件：蓝玉戒指（Sapphire Ring）· +#% 冰霜抗性 ≥ 30% · 即时买断 · 周年庆巅峰挑战

   [集市 · 腾讯服 · 周年庆巅峰挑战](https://poe.game.qq.com/trade2/search/poe2/周年庆巅峰挑战?q={...})

   要换赛季、交易方式或加价格上限，告诉我，我重新给你链接。
   ```

   ```markdown
   查询条件：火球（Fireball）· 20 级 · 品质 20 · 即时买断 · 周年庆巅峰挑战

   [集市 · 腾讯服 · 周年庆巅峰挑战](https://poe.game.qq.com/trade2/search/poe2/周年庆巅峰挑战?q={...})

   要换赛季、交易方式或加价格上限，告诉我，我重新给你链接。
   ```

   国际服的回复示例：

   ```markdown
   查询条件：Headhunter 猎首（Leather Belt）· 即时买断 · Forbidden Rites

   价格区间：3–6 神圣石，共 41 件

   - 3 神圣石 · 故人故事故纸堆
   - 4 神圣石 · 你再哇哇叫

   [集市 · 国际服 · Forbidden Rites](https://www.pathofexile.com/trade2/search/poe2/Forbidden Rites?q={...})

   要压低价格上限或只看在线卖家，告诉我，我重新查一次。
   ```

   回复的段落与示例一一对应：腾讯服是查询条件、链接和最后一句；国际服是查询条件、价格区间、挂单列表、链接和最后一句。查询条件写物品名、词缀名、交易方式和赛季；价格区间写最低价、最高价、币种和总数；列表按价格从低到高列最便宜的 10 件，每件写成「价格 · 其他的词缀或天赋 · 卖家」；最后一句照示例原样写。

## 常用筛选（放在 `query.filters`）

| 条件 | 写法 |
| --- | --- |
| 物品分类 | `"type_filters": { "filters": { "category": { "option": "jewel" } } }`（如 `accessory.ring`、`armour.helmet`、`gem.activegem`） |
| 稀有度 | `"type_filters": { "filters": { "rarity": { "option": "rare" } } }` |
| 物品等级 | `"type_filters": { "filters": { "ilvl": { "min": 80 } } }` |
| 品质 | `"type_filters": { "filters": { "quality": { "min": 20 } } }` |
| 符文孔数 | `"equipment_filters": { "filters": { "rune_sockets": { "min": 5 } } }` |
| 宝石等级 | `"misc_filters": { "filters": { "gem_level": { "min": 20, "max": 20 } } }` |
| 已腐化 / 未腐化 | `"misc_filters": { "filters": { "corrupted": { "option": "true" } } }`（`"false"` 为未腐化，`identified`、`mirrored` 同样写法） |
| 价格 | `"trade_filters": { "filters": { "price": { "max": 5, "option": "divine" } } }`（省略 `option` 按崇高等价计） |
| 挂单时间 | `"trade_filters": { "filters": { "indexed": { "option": "1day" } } }` |

其余筛选项用 `http_request` 请求 `{host}/api/trade2/data/filters`，`contains` 传中英文名称，查它的 id 和可选值。

## 汇报规范

- 回复里写的是集市页面上看得到的内容：物品名、词缀名、交易方式、赛季、价格、卖家和链接。国际服的物品名用集市返回的英文名，后面用括号写 `catalog_search` 查到的中文名。
- 卖家用 `listing.account.lastCharacterName`，为 `null` 时用 `listing.account.name`。
- 价格用原币种；需要折算时用 `market_query` 当轮取得的汇率并注明来源。
- 物品的属性和机制用 `poe2-wiki-search` 查证后写入回复。
- 没有匹配挂单时放宽条件再查一次，并说明放宽后的结果；挂牌极少时提醒供应少、价格波动大。
- `http_request` 返回 `ok: false` 时按 `error` 告诉用户原因，`retryAfter` 有值时告诉用户等待的秒数后再试。
- 一次提问只发必要的请求。
