---
name: poe2rf
description: 使用独立无界面命令行工具 poe2rf 处理《流放之路 2》(PoE2) 过滤器。用于：(1) 新建或修改方案、规则与自定义音效（按物品、分类、价格、掉落条件隐藏或高亮，为通货与物品配置自定义音效）；(2) 编辑基础规则修改（NeverSink 等基础过滤器的 Overlay）并做安全检查、生成 .filter；(3) 导出、解析或修补分享码（POE2F1/POE2F2/POE2F3）、规则码（POE2R1）、方案包（ZIP）与音效包（ZIP）；(4) 查询物品目录、国际服 poe.ninja / 腾讯服 poecurrency.top 行情；(5) 生成换界石/碑牌洗图仓库搜索正则（250 字符上限）与官方集市 trade2 搜索链接。用户提到 poe2rf、PoE2 过滤器方案、自定义音效、音效包、规则码、分享码、方案包、洗图正则或集市链接时使用。
---

# poe2rf

所有子命令向 stdout 输出单条 JSON：成功 `{"ok":true,...}`（退出码 0），失败 `{"ok":false,"error":"...","code":"..."}`（业务错误 1，参数错误 2）。先跑 `poe2rf --version` 确认已安装；未安装时让用户从 GitHub Release 下载对应平台归档。

## 通用约定

- JSON 参数一律写入临时文件后用 `@<file>` 传入，规避 shell 转义；也可用 `-` 读 stdin。
- 编辑方案的命令都加 `--out <同一文件>` 原地写回，返回体里的 `profile` 是校验后的完整方案。
- `itemId`、`categoryPaths`、词缀 `id` 必须来自 `catalog search` / `catalog categories` / `regex mods` 的返回值，不要猜。
- 字段或参数不确定时读参考文档，不要臆造：
  - 子命令、参数与返回字段：[references/commands.md](references/commands.md)
  - 规则、掉落条件、特效、基础规则修改 JSON：[references/scheme-schema.md](references/scheme-schema.md)
  - 换界石/碑牌正则条件与集市 `skipped`：[references/regex-trade-schema.md](references/regex-trade-schema.md)

## 新建方案并导出

1. 查数据：`poe2rf catalog categories`、`poe2rf catalog search --query <词>`；按价格定阈值时先 `poe2rf market refresh --server <s> --league <l> --out market.json`，再 `poe2rf market query --snapshot market.json --query <词>` 换算汇率。
2. 建方案：`poe2rf scheme new --name <名> --server <international|tencent> --league <l> --out scheme.json`（默认带 4 条价格档规则，`--no-default-rules` 去掉）。
3. 加规则：`poe2rf scheme rule add scheme.json --rule @rule.json [--index 0] --out scheme.json`。整类物品写 `target.categoryPaths`，命令自动展开并剔除不兼容掉落条件的基底，返回 `expandedCount` / `skippedUnsupportedCount` 供核对。
4. 调整：`scheme rule update|remove|reorder`、`scheme sound list|set|remove|clear`（自定义音效覆盖全部自定义规则与基础过滤器音效，未设置则跟随规则）、`scheme skipped set`。
5. 检查：`poe2rf scheme preview scheme.json --base base.filter [--snapshot market.json] --out out.filter`。要求 `safetyReport.passed` 为 `true` 且 `baselineIssues` 为空；`hiddenHighValueItems` 非空时把名单列给用户确认。
6. 导出：分享码 `poe2rf share encode scheme.json --name <名> --out code.txt`（输出 `POE2F3`）；单条或多条规则导出规则码 `poe2rf rule encode <scheme.json|@rule.json> [--id <ruleId>] --out rule.txt`（输出 `POE2R1`）；需要带基础过滤器与自定义音效时 `poe2rf package pack --scheme scheme.json --base base.filter [--sound a.mp3] --out bundle.zip`；单独导出/应用音效包时用 `poe2rf sound-pack pack|inspect|extract|apply`。

## 修改现有分享码、规则码、方案包或音效包

- 分享码：`poe2rf share decode <code|@file> --assign-ids --out share.json`（兼容 `POE2F1`/`POE2F2`/`POE2F3`）查看规则 ID；简单改动直接 `poe2rf share patch <code|@file> [--name ..] [--strictness ..] [--add-rule @r.json] [--update-rule <id>=@p.json] [--remove-rule <id>] [--set-skipped ..] --out-code new.txt`，输出 `POE2F3`。复杂改动把 `share.json` 的 `profile` 存成方案文件，按上一节编辑、preview 后再 `share encode`。
- 规则码：`poe2rf rule decode <code|@file> [--apply-fallback] --out rules.json` 解析 `POE2R1` 规则码；`poe2rf rule encode <scheme.json|@rules.json> [--id <ruleId>] --out rule.txt` 生成 `POE2R1` 规则码；`poe2rf rule import scheme.json --code <code|@file> [--index 0] --out scheme.json` 将规则码导入方案。
- 方案包：`poe2rf package inspect bundle.zip` 校验 → `poe2rf package extract bundle.zip --out-dir work` 得到 `schemes/`、`bases/`、`sounds/`、`index.json` → 编辑 `schemes/<id>.json` 并 preview → `poe2rf package pack --scheme work/schemes/<id>.json --base <baseId>=work/bases/<baseId> --out new.zip`。保留原 `<baseId>` 与方案 `id`，桌面端导入时才会按更新处理。
- 音效包：`poe2rf sound-pack inspect pack.zip` 校验 → `poe2rf sound-pack pack --out pack.zip [--scheme scheme.json] [--sound a.mp3] [--base base.filter --include-base-mappings]` 打包方案音频文件、自定义音效映射或提取基础过滤器音效 → `poe2rf sound-pack apply pack.zip --scheme scheme.json [--mode merge|replace|library-only] [--sounds-out-dir sounds/] --out scheme.json` 导入并合并自定义音效。

## 基础规则修改（Overlay）

1. `poe2rf scheme base-rules --base base.filter --query <词>` 找到目标块，记下其 `conditions`。
2. 写 overlay JSON（`conditions` 原样复制，`effects` 必填，可为 `{}`），执行 `poe2rf scheme overlay upsert scheme.json --overlay @ov.json --base-name <基础过滤器文件名> --out scheme.json`。
3. 换了基础过滤器后跑 `poe2rf scheme base-rules --base new.filter --profile scheme.json`，按 `invalidOverlays` 重新定位或 `scheme overlay remove`。
4. 最后 preview。

## 洗图正则与集市链接

1. `poe2rf regex mods --item <waystone|tablet> --server <s> --query <词>` 取词缀 `id`；正则语言随服务器：国际服繁体、腾讯服简体。
2. `poe2rf regex build --item <i> --conditions @cond.json --server <s>`。`regex.tooLong` 为 `true` 时依次：设 `roundToTen: true` → 去掉非必要词缀的 `min`/`max` → 删次要排除词缀或拆成两组并用 `regex saved save --file <f>` 分别保存。
3. `poe2rf trade link --item <i> --conditions @cond.json --server <s> --league <l>`，向用户给出正则、`length/250`、集市 URL，并逐条说明 `skipped` 里集市表达不了的条件。

## 易错点

- 规则自上而下首条命中生效：高价值高亮放在低价值隐藏之前；需要叠加样式时设 `continue: true`。
- 价格区间左闭右开 `[min, max)`，币种只有 `exalted`/`chaos`/`annulment`/`divine`；隐藏规则必须有 `max`，否则会误隐藏高价值物品并被安全检查拦下。
- 启用 `dropConditions` 时必须 `itemEnabled: true` 且有 `itemIds` 或 `categoryPaths`。
- 跟随基础特效写 `baselineEffectItemId` 并留空 `effects`，只在绑定了基础过滤器时生效；固定特效不写 `baselineEffectItemId`。
