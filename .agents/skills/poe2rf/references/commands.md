# poe2rf 子命令与参数速查

所有命令均支持全局参数 `--pretty`（缩进 JSON 输出）。任意子命令可通过 `poe2rf <group> <command> --help` 查看最新选项。

## 1. `scheme` — 方案、规则、跳过物品、基础规则修改与预览

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf scheme new` | `--name` `--description` `--server <international\|tencent>` `--league <id>` `--game-version` `--strictness <0..6>` `--style` `--locale <cn\|tw\|us>` `--no-default-rules` `--out <file>` | `name`, `ruleCount`, `profile`, `out?` |
| `poe2rf scheme validate <profile>` | `<profile>`（文件路径、`@file` 或 `-`） | `valid`, `ruleCount`, `overlayCount`, `skippedCount`, `profile` |
| `poe2rf scheme rule list <profile>` | `<profile>` | `count`, `rules` |
| `poe2rf scheme rule add <profile>` | `--rule <json\|@file\|->` `--index <n>` `--out <file>` | `ruleId`, `ruleCount`, `expandedCount`, `skippedUnsupportedCount`, `profile` |
| `poe2rf scheme rule update <profile>` | `--id <ruleId>` `--patch <json\|@file\|->` `--out <file>` | `ruleId`, `ruleCount`, `expandedCount`, `profile` |
| `poe2rf scheme rule remove <profile>` | `--id <ruleId>` `--out <file>` | `ruleId`, `ruleCount`, `profile` |
| `poe2rf scheme rule reorder <profile>` | `--ids <id1,id2\|json\|@file>` `--out <file>` | `ruleCount`, `order`, `profile` |
| `poe2rf scheme skipped set <profile>` | `--ids <id1,id2\|json\|@file>` `--out <file>` | `skippedCount`, `profile` |
| `poe2rf scheme base-rules` | `--base <file.filter>` `--profile <json>` `--query` `--section` `--modified-only` `--limit <1..500>` | `baseName`, `total`, `truncated`, `blocks[]`（含 `blockKey`, `conditions`, `overlay?`）, `invalidOverlays[]` |
| `poe2rf scheme overlay list <profile>` | `<profile>` | `count`, `overlays` |
| `poe2rf scheme overlay upsert <profile>` | `--overlay <json\|@file\|->` `--base-name <name>` `--out <file>` | `overlayId`, `overlayCount`, `profile` |
| `poe2rf scheme overlay remove <profile>` | `--id <overlayId>` `--out <file>` | `overlayId`, `overlayCount`, `profile` |
| `poe2rf scheme preview <profile>` | `--base <file.filter>` `--snapshot <market.json>` `--out <out.filter>` `--include-excerpt` | `bytes`, `lines`, `safetyReport`, `appliedRules`, `marketIssue`, `soundFiles`, `filterExcerpt?`, `out?` |

## 2. `share` — 分享码（POE2F1 / POE2F2）

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf share encode <input>` | `<input>`（纯 `FilterProfile` 或 `{name,description,profile}`） `--name` `--description` `--out <file>` | `format` (`"POE2F2"`), `name`, `length`, `code`, `out?` |
| `poe2rf share decode <code>` | `<code>`（字符串、`@file` 或 `-`） `--assign-ids` `--leagues <list>` `--out <file>` | `format` (`"POE2F1"`\|`"POE2F2"`), `ignored`, `gameVersion`, `needsLeagueChoice`, `ruleCount`, `overlayCount`, `share` |
| `poe2rf share patch <code>` | `--name` `--description` `--league` `--strictness` `--style` `--locale` `--add-rule` `--update-rule <id>=<json>` `--remove-rule <id>` `--set-skipped` `--upsert-overlay` `--remove-overlay <id>` `--out-code <file>` `--out <file>` | `sourceFormat`, `format` (`"POE2F2"`), `length`, `code`, `share` |

## 3. `package` — 方案包（ZIP FORMAT=1）

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf package inspect <pkg.zip>` | `<pkg.zip>` | `verified`, `format`, `title`, `appVersion`, `server`, `schemes[]`, `bases[]` |
| `poe2rf package extract <pkg.zip>` | `--out-dir <dir>` | `verified`, `outDir`, `indexPath`, `baseCount`, `schemeCount`, `soundCount` |
| `poe2rf package pack` | `--scheme <json>`（可重复） `--base <[32hex-id=]path>`（可重复） `--sound <audio>`（可重复） `--title` `--out <pkg.zip>` `--replace` | `format`, `title`, `baseCount`, `schemeCount`, `out` |

## 4. `catalog` — 物品目录

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf catalog categories` | `--locale <cn\|tw\|us>` | `categories[]`（`path`, `name`, `count`, `children[]`） |
| `poe2rf catalog search` | `--query` `--category` `--priceable-only` `--limit <1..100>` `--locale <cn\|tw\|us>` | `total`, `truncated`, `items[]`（`id`, `name`, `englishName`, `categoryPath`, `priceable`, `stackable`） |

## 5. `market` — 双服行情

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf market leagues` | `--server <international\|tencent>` `--cache-dir <dir>` `--trade` `--cached` | `server`, `source`, `leagues[]`, `defaultLeague?` |
| `poe2rf market refresh` | `--server <international\|tencent>` `--league` `--minutes <60>` `--cache-dir <dir>` `--out <snapshot.json>` | `server`, `league`, `capturedAt`, `rates`, `priceCount`, `snapshot?`, `out?` |
| `poe2rf market query` | `--snapshot <file.json>`（或 `--cache-dir` + `--league`） `--query` `--item-ids` `--limit <1..100>` `--locale` | `available`, `rates`, `total`, `items[]`（`id`, `display`, `exalted`, `divines`） |

## 6. `regex` 与 `trade` — 换界石 / 碑牌正则、常用条件与集市链接

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf regex mods` | `--item <waystone\|tablet>` `--query` `--domain` `--affix <prefix\|suffix>` `--negative` `--server` `--locale <cn\|tw>` `--limit <1..120>` | `item`, `locale`, `domains`, `props`, `mods[]`（`id`, `affix`, `negative`, `text`, `tiers`, `hasTrade`） |
| `poe2rf regex build` | `--item <waystone\|tablet>` `--conditions <json\|@file\|->` `--server` `--league` `--status` | `dropped`, `regex`（`text`, `length`, `tooLong`, `limit: 250`）, `trade`（`url?`, `skipped[]`） |
| `poe2rf regex saved list\|save\|remove` | `--file <path>` 或 `--store <dir>`；`save` 需 `--name` `--item` `--conditions` `[--id]`；`remove` 需 `--id` | `file`, `count`, `items[]`, `saved?`, `removed?` |
| `poe2rf trade link` | `--item <waystone\|tablet>` `--conditions <json\|@file\|->` `--server <international\|tencent>` `--league <id>` `--status <securable\|available\|onlineleague\|online\|any>` | `item`, `server`, `league`, `status`, `dropped`, `query`, `url`, `skipped[]` |

## 7. `skills` — 技能管理

| 命令 | 关键参数 | 返回核心字段 |
| --- | --- | --- |
| `poe2rf skills list` | 无 | `skills[]`（`name`, `description`, `bytes`, `references[]`） |
| `poe2rf skills show <name>` | `[--ref <reference-name>]` | `name`, `reference?`, `content` |
| `poe2rf skills install` | `--target <dir>` `--name <poe2rf>` `--force` | `name`, `path`, `files[]`, `overwritten` |
