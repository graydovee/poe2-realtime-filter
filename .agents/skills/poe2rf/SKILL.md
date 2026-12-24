---
name: poe2rf
description: 使用独立无界面命令行工具 poe2rf 以 JSON 输入输出读写 PoE2 过滤器方案、规则、基础规则修改、分享码（POE2F1/POE2F2）、方案包（ZIP）、物品目录、双服行情、换界石/碑牌仓库搜索正则、常用条件与官方集市搜索链接，并管理 CLI 技能安装。适合外部 Agent 与自动化脚本调用。
---

# poe2rf 命令行工作流

`poe2rf` 是面向外部 Agent 与自动化脚本的**独立无界面命令行工具**，直接处理本地方案文件、分享码、方案包、物品目录、行情快照、换界石/碑牌正则与集市搜索链接（桌面客户端内置的本地 MCP 服务则面向已启动客户端与实时编辑器交互）。

所有业务术语与游戏概念统一采用：方案、规则、基础规则、基础规则修改、价格条件、掉落条件、安全检查、常用条件、换界石、碑牌、集市、国际服、腾讯服、分享码、方案包。

## 一、JSON 输入输出约定

- **输出格式**：所有子命令向 stdout 输出单条 JSON 对象；加 `--pretty` 输出缩进格式。
  - 成功：`{ "ok": true, ... }`
  - 失败：`{ "ok": false, "error": "...", "code": "..." }`
- **退出码**：
  - `0`：执行成功
  - `1`：业务、校验、解析或网络错误
  - `2`：命令行参数或用法错误
- **输入方式**：JSON 参数支持三种形式：
  - 内联 JSON 字符串
  - `@<file>`：从文件读取 JSON（避免 shell 转义问题，推荐用于多条规则或正则条件）
  - `-`：从 stdin 读取 JSON
- **输出落盘**：支持 `--out <path>` 将输出 JSON 或生成结果写入指定文件。
- **参数查询**：执行 `poe2rf <group> <command> --help` 获取该子命令的完整参数列表。

## 二、子命令总览

### 1. 方案、规则、跳过物品、基础规则与预览（`scheme`）

| 命令 | 用途 |
| --- | --- |
| `poe2rf scheme new` | 创建新方案 JSON（带默认价格档或自定义规则模板） |
| `poe2rf scheme validate` | 校验方案结构、规则合法性与字段约束 |
| `poe2rf scheme rule list` | 列出方案中的自定义规则与顺序 |
| `poe2rf scheme rule add` | 新增自定义规则 |
| `poe2rf scheme rule update` | 按规则 ID 更新规则 |
| `poe2rf scheme rule remove` | 按规则 ID 删除规则 |
| `poe2rf scheme rule reorder` | 按给定 ID 顺序重排规则 |
| `poe2rf scheme skipped set` | 设置跳过物品 ID 列表 |
| `poe2rf scheme base-rules` | 检索当前方案关联基础过滤器里的基础规则（返回 `blockKey` 与原始条件行） |
| `poe2rf scheme overlay list` | 列出方案中的基础规则修改（含生效状态与失效修改） |
| `poe2rf scheme overlay upsert` | 按 `blockKey` 新增或更新基础规则修改 |
| `poe2rf scheme overlay remove` | 按修改 ID 删除基础规则修改并还原原基础规则 |
| `poe2rf scheme preview` | 生成过滤器结果并返回安全检查报告、应用规则摘要与基础过滤器问题 |

### 2. 分享码（`share`）

| 命令 | 用途 |
| --- | --- |
| `poe2rf share decode` | 解码 `POE2F1` 或 `POE2F2` 分享码为结构化方案 JSON |
| `poe2rf share encode` | 将方案 JSON 编码为 `POE2F2` 分享码 |
| `poe2rf share patch` | 解码分享码、应用 JSON 修改并重新编码为 `POE2F2` |

### 3. 方案包（`package`）

方案包使用 ZIP `FORMAT=1` 结构，包含 `manifest.json`、基础过滤器文件与自定义音效，并通过 SHA-256 校验文件内容。

| 命令 | 用途 |
| --- | --- |
| `poe2rf package inspect` | 检查方案包清单、包含的方案、基础过滤器、音效与校验摘要 |
| `poe2rf package extract` | 解包方案包内容并校验 SHA-256 |
| `poe2rf package pack` | 将方案、关联基础过滤器与自定义音效打包为 ZIP `FORMAT=1` 方案包 |

### 4. 物品目录（`catalog`）

| 命令 | 用途 |
| --- | --- |
| `poe2rf catalog categories` | 列出物品分类树路径（用于 `categoryPaths`） |
| `poe2rf catalog search` | 搜索物品目录并获取准确 `itemId` 与可计价状态 |

### 5. 行情（`market`）

| 命令 | 用途 |
| --- | --- |
| `poe2rf market leagues` | 查询国际服（`poe.ninja`）或腾讯服（`poecurrency.top`）可用赛季列表 |
| `poe2rf market refresh` | 拉取最新公开行情并写入本地快照缓存 |
| `poe2rf market query` | 查询快照中的通货汇率与物品单件价格 |

### 6. 换界石与碑牌正则及常用条件（`regex`）

游戏仓库搜索框上限为 **250 字符**。正则文本语言随服务器切换：国际服为繁体中文（`tw`），腾讯服为简体中文（`cn`）。

| 命令 | 用途 |
| --- | --- |
| `poe2rf regex mods` | 查询换界石（`waystone`）或碑牌（`tablet`）词缀 ID、显示文本、档位区间与属性枚举 |
| `poe2rf regex build` | 根据固定条件与词缀条件生成正则，返回 `text`、`length`、`tooLong`（上限 250） |
| `poe2rf regex saved list` | 列出已保存的常用条件 |
| `poe2rf regex saved save` | 保存常用条件 |
| `poe2rf regex saved remove` | 删除指定常用条件 |

### 7. 官方集市链接（`trade`）

| 命令 | 用途 |
| --- | --- |
| `poe2rf trade link` | 为国际服（`www.pathofexile.com/trade2`）或腾讯服（`poe.game.qq.com/trade2`）生成官方集市搜索 URL、完整查询体 JSON 与 `skipped` 跳过报告 |

### 8. 技能管理（`skills`）

| 命令 | 用途 |
| --- | --- |
| `poe2rf skills list` | 列出可用技能 |
| `poe2rf skills show` | 输出指定技能的 `SKILL.md` 全文 |
| `poe2rf skills install` | 将 `poe2rf` 技能安装到目标 Agent 技能目录 |

## 三、核心规则约定

- **首条命中生效**：规则按列表顺序从上到下匹配，首条命中生效；设置 `continue: true` 时应用样式并继续向下匹配。高价值高亮规则应排在低价值隐藏规则之前。
- **价格条件**：区间为左闭右开 `[min, max)`，单位支持 `exalted`（E）、`chaos`（C）、`annulment`（剥离石）、`divine`（D）；`itemEnabled` 与 `priceEnabled` 同时开启时取交集。
- **分类与物品**：单件物品先用 `catalog search` 获取真实 `itemId`；整类物品优先使用 `catalog categories` 返回的 `categoryPaths` 与 `excludeCategoryPaths`。
- **掉落条件**：包含 `itemLevel`、`unidentifiedTier`、`sockets`、`stackSize`、`rarity`，需同时启用 `itemEnabled: true` 并指定 `itemIds` 或 `categoryPaths`。
- **特效与音效**：使用 `baselineEffectItemId` 时跟随基础过滤器中对应物品的特效；使用 `effects` 时配置固定特效（`beam`、`icon`、`font`、`sound`）。
- **安全检查**：修改规则或基础规则修改后执行 `scheme preview`，确认安全检查通过、关注高价值隐藏提示与失效修改清单。

## 四、常用端到端工作流

### 工作流 1：创建新方案、添加规则、检查并导出

1. 查询赛季与目录：运行 `poe2rf market leagues`、`poe2rf catalog categories`、`poe2rf catalog search` 确认目标赛季、分类路径与物品 ID。
2. 需要按物价定阈值时，运行 `poe2rf market refresh` 后用 `poe2rf market query` 查看汇率与单件价格。
3. 创建并编辑方案：运行 `poe2rf scheme new --out scheme.json`，通过 `poe2rf scheme rule add`、`poe2rf scheme rule update` 或 `poe2rf scheme rule reorder` 调整规则（复杂 JSON 用 `@rule.json` 或 `-` 传入）。
4. 预览与校验：运行 `poe2rf scheme validate` 与 `poe2rf scheme preview` 确认安全检查通过。
5. 导出：轻量分享使用 `poe2rf share encode` 生成 `POE2F2` 分享码；需要携带基础过滤器与自定义音效时使用 `poe2rf package pack` 生成 ZIP `FORMAT=1` 方案包。

### 工作流 2：解码分享码或解包方案包、修改并重新导出

- **分享码路径**：
  1. `poe2rf share decode` 读取 `POE2F1` 或 `POE2F2` 分享码，确认方案内容与规则 ID。
  2. 直接通过 `poe2rf share patch` 应用改动，或落盘后用 `scheme rule *` / `scheme skipped set` 编辑。
  3. 运行 `poe2rf scheme preview` 核对安全检查，再用 `poe2rf share encode` 输出 `POE2F2` 分享码。
- **方案包路径**：
  1. `poe2rf package inspect` 检查包内方案、基础过滤器与 SHA-256 摘要。
  2. `poe2rf package extract` 解包到工作目录，修改目标方案 JSON 并运行 `poe2rf scheme preview` 校验。
  3. `poe2rf package pack` 重新打包为 ZIP `FORMAT=1` 方案包。

### 工作流 3：修改基础规则（Overlay）并排查失效修改

1. 运行 `poe2rf scheme base-rules` 按关键词或分节定位目标基础规则，记录 `blockKey` 与原始条件行。
2. 运行 `poe2rf scheme overlay upsert` 写入修改（`hidden`、`enabled`、`conditionLines`、`effects`）；覆盖项仅填写需要改动的字段。
3. 需还原单条基础规则时运行 `poe2rf scheme overlay remove`。
4. 更换或升级基础过滤器后，运行 `poe2rf scheme overlay list` 定位失效修改，按最新 `blockKey` 重新 upsert 或移除。
5. 运行 `poe2rf scheme preview` 确认生成结果与安全检查通过。

### 工作流 4：生成换界石/碑牌正则与集市搜索链接

1. 运行 `poe2rf regex mods` 查询 `waystone` 或 `tablet` 的真实词缀 ID、档位区间与可用属性（避免猜测 ID）。
2. 组装条件 JSON（`mode: "simple"` 或 `mode: "advanced"`，通过 `@cond.json` 传入），运行 `poe2rf regex build` 检查 `text`、`length` 与 `tooLong`。
3. 当 `length > 250` 时，依次采用以下压缩策略后重新构建：
   - 换界石开启 `roundToTen: true`，将数值门槛向下取整到十位；
   - 移除非必需的词缀数值 `min`/`max`，仅保留词缀文本片段；
   - 精简次要排除词缀，或拆分为多条常用条件并通过 `poe2rf regex saved save` 分别保存。
4. 运行 `poe2rf trade link` 生成目标服务器（国际服 / 腾讯服）与赛季的集市搜索 URL 与查询体 JSON，同时检查返回的 `skipped` 数组，向用户明确说明集市无法表达的条件（多选或排除的稀有度、多选或排除的碑牌类型、碑牌剩余次数、缺少交易 ID 的词缀）。
