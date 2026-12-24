# PoE2 Realtime Filter

面向《流放之路 2》（Path of Exile 2）的 **Windows x64 实时物价掉落过滤器工具**。

[![GitHub Release](https://img.shields.io/github/v/release/graydovee/poe2-realtime-filter?style=flat-square&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&color=D7AA53)](https://github.com/graydovee/poe2-realtime-filter/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Windows%20x64-0078D6?style=flat-square&logo=windows&logoColor=white)](https://github.com/graydovee/poe2-realtime-filter/releases/latest)
![QQ群](https://img.shields.io/badge/QQ%E4%BA%A4%E6%B5%81%E7%BE%A4-1139913744-12B7F5?style=flat-square&logo=qq&logoColor=white)
[![Issues](https://img.shields.io/github/issues/graydovee/poe2-realtime-filter?style=flat-square&label=%E9%97%AE%E9%A2%98%E5%8F%8D%E9%A6%88&color=5865F2)](https://github.com/graydovee/poe2-realtime-filter/issues)

> [!TIP]
> **下载、交流与问题反馈**
> - 最新安装包：[GitHub Releases 下载页](https://github.com/graydovee/poe2-realtime-filter/releases/latest)
> - QQ 交流群：`1139913744`（使用疑问、Bug 反馈、方案分享都可以直接进群聊）
> - 问题追踪：[GitHub Issues](https://github.com/graydovee/poe2-realtime-filter/issues)

不用手写 `.filter` 语法，也不用每天手动改物价档位：

- **跟着实时行情自动刷新**：同时支持**国际服**（poe.ninja）与**腾讯服**（poecurrency.top），后台定时拉取最新物价与基础过滤器更新，自动重生成游戏里的过滤器。
- **直接叠加在 NeverSink 等基础过滤器上**：一键下载 NeverSink、复用游戏订阅或本地 `.filter`，还能可视化修改任意一条基础规则的显示、隐藏、条件与特效。
- **开箱自带洗图/碑牌正则工具**：点选词缀自动生成 250 字以内的仓库搜索正则，支持保存常用条件与一键直达官方集市。
- **内置 AI 助手与本地 MCP 服务**：直接用自然语言查物价、改过滤规则、配洗图正则、查百科或搜集市，也支持接入外部 Agent。
- **一键分享与同步**：支持**方案包**（带基础过滤器与音效，作者更新后再次导入自动同步）与轻量**分享码**。

---

## 怎么安装与更新？

1. 前往 [GitHub Releases](https://github.com/graydovee/poe2-realtime-filter/releases/latest) 下载 `poe2-realtime-filter-windows-x64-vX.Y.Z-setup.exe` 并安装。
2. 安装器会自动复用系统已有的 Microsoft Edge WebView2（缺少时会自动联网安装）。
3. **自动更新（默认开启）**：
   - 客户端在启动及运行期间定时检查更新，优先走国内加速节点下载并校验签名，同时保留 GitHub Releases 兜底。
   - 检测到新版本后会在后台静默下载暂存，**下次重启客户端时自动完成更新**；也可以随时点顶栏的「重启完成更新」立刻升级。
   - 在右侧检查器的「自动更新」中可随时关闭，改为弹窗手动确认升级（支持「立即升级」「下次再说」「忽略当前版本」）。

---

## 3 步做出你的第一个方案

1. **新建方案**：打开客户端，在顶栏选好「国际服 POE2」或「腾讯服 POE2」，点击「新建方案」并选择当前赛季。
2. **选基础过滤器并调规则**：
   - 在编辑器里点击「下载过滤器」一键获取 NeverSink，或选择本机/游戏订阅的 `.filter`（也可以不选，做纯自定义规则）。
   - 新方案自带**崇高石 / 混沌石 / 剥离石 / 神圣石**四条价格档规则，默认跟随基础过滤器里对应通货的字体、光柱、图标和音效；区间、物品范围、堆叠/装等/孔数/未鉴定阶级等掉落条件都可以自由调整。
   - 想改 NeverSink 自带的某条规则？打开「显示基础规则」，点选那条规则直接改即可。
3. **预览并安装到游戏**：
   - 点「预览」确认安全检查通过（自动拦截误藏高价物品或旧版失效物品类别），再点「保存方案」。
   - 回到「过滤器方案」点「安装到游戏」，进游戏在设置里选中同名过滤器即可。

> [!NOTE]
> 默认安装到 `文档\My Games\Path of Exile 2`，可在右侧检查器的「过滤器目录」里修改。选定基础过滤器后，未知物品、未匹配物品和被跳过的物品沿用基础规则；纯自定义方案中的未匹配物品使用游戏默认显示。已安装的方案在编辑器保存后会立刻重新生成游戏里的 `.filter` 文件；新赛季开服初期暂无行情时，会自动跳过暂无法换算的价格规则，其余普通规则与基础过滤器照常安装。

---

## 核心功能

### 实时行情与托盘自动刷新
- **双服行情**：国际服读取 `poe.ninja`（含交易站传奇挂牌），腾讯服读取 `poecurrency.top`（传奇报价参考国际服对应赛季并按国服神圣石汇率折算）。
- **精细定价**：未切割技能/精魂/辅助宝石按等级独立定价；同基底多件传奇自动取最高有效报价，避免高价传奇被低价传奇拉低。
- **无感后台刷新**：关闭窗口后常驻托盘，默认每 2 小时自动刷新行情与下载的基础过滤器（可在「刷新设置」调整间隔或暂停），支持在「启动」中开启**开机启动**（静默进入托盘）。
- **多版本隔离**：方案列表按赛季分组（最新赛季置顶，历史赛季默认折叠），`1.0.0` 与 `0.5.5` 等不同游戏大版本使用各自独立的物品目录。

### 可视化修改基础规则
- 打开规则面板的「显示基础规则」，即可搜索并原地修改基础过滤器的单条规则（显示/隐藏、匹配条件、颜色、字号、光柱、图标、音效）。
- 修改跟随方案保存；基础过滤器更新导致原规则变动时自动标记为「已失效」且不阻断生成。
- 顶栏提供「基础规则修改：开 / 关」总开关，以及批量复制、粘贴与一键还原。

### 地图碑牌工具
- 与「过滤器方案」平级，专门为**换界石（引路石）**和**碑牌（石板）**生成仓库搜索正则，实时校验 250 字符上限。
- 支持**简单模式**（点选包含/排除与数值门槛）和**高级模式**（多组且/或/非词缀组合，与官方集市一一对应）。
- 支持把常用洗图条件保存为**常用条件**一键复原，也支持带齐条件**一键打开官方集市**。
- 自动跟随顶栏服务器切换简繁体词条文本（国际服繁体 / 腾讯服简体）。

### 内置 AI 助手与 MCP 服务
- 顶栏点「AI 助手」（`Ctrl+Shift+A`）即可打开，宽屏下与检查器并排停靠，不遮挡主区操作。
- 支持配置 DeepSeek 等 OpenAI Responses 接口与模型列表，直接用自然语言让助手帮你**查物价、改方案规则、改基础规则、配洗图正则、查 poe2db 百科、搜官方集市在售装备**。
- 提供**手动确认**（高风险操作前出确认卡片）与**自动执行**两种模式；可选开启联网搜索（`web_search` / `web_fetch`）。
- 客户端启动时默认在 `127.0.0.1:17432/mcp` 提供本地 MCP 服务，可在「AI 设置」一键复制配置 JSON 接入外部 Agent；运行时自动加载程序目录 `.agents\skills\` 下的技能文档，放入新目录即可扩展。

### 分享、同步与备份
- **导出方案包**：按赛季分组多选方案（支持按赛季全选），连同基础过滤器与自定义音效打包为 ZIP。接收方导入后：
  - 作者更新包后再次导入，按方案 ID 自动同步更新；
  - 下载来源的基础过滤器（如 NeverSink）优先绑定本机缓存，本机未下载时直接写入下载缓存并后续自动更新；
  - 本机存在同名本地基础过滤器时，可自由选择「使用本机」「覆盖」或「重命名」。
- **分享码**：只包含规则、基础规则修改与方案设置，轻量易粘贴；导入时自动匹配本机下载缓存、游戏目录或导入副本。
- **下载 ZIP**：直接导出可直接解压到游戏目录使用的 `.filter` 与音效包。
- **一键备份**：全部方案、常用条件、设置、音效与缓存均在安装目录的 `data\` 下，重装或换机直接备份该目录即可（`data\ai-config.json` 中的 API 密钥使用 Windows DPAPI 加密，换机后需重新填写）。

---

## 独立命令行工具（poe2rf）

面向外部 Agent 与自动化脚本提供独立无界面命令行工具 `poe2rf`，通过标准 JSON 输入输出直接操作方案、分享码、方案包、物品目录、双服行情、仓库搜索正则与官方集市搜索链接（桌面客户端内置的 `127.0.0.1:17432/mcp` 本地 MCP 服务则面向已启动客户端与实时编辑器交互）。

| 命令组 | 主要能力 |
| --- | --- |
| `scheme` | 新建与校验方案、规则增删改排、设置跳过物品、检索基础规则、维护基础规则修改、生成预览与安全检查 |
| `share` | 解码 `POE2F1` / `POE2F2` 分享码、编辑后重新编码为 `POE2F2` |
| `package` | 检查、解包与打包 ZIP `FORMAT=1` 方案包（含 SHA-256 校验） |
| `catalog` | 浏览分类树路径与搜索物品目录 |
| `market` | 查询国际服与腾讯服赛季、刷新行情快照与查询汇率/单件价格 |
| `regex` | 查询换界石/碑牌词缀、生成 250 字符以内的仓库搜索正则、管理常用条件 |
| `trade` | 生成国际服与腾讯服官方集市搜索 URL、查询体 JSON 与 `skipped` 报告 |
| `skills` | 列出、查看并安装 `poe2rf` 技能文档 |

### 获取预编译二进制

每个 `vX.Y.Z` 正式版本在 [GitHub Releases](https://github.com/graydovee/poe2-realtime-filter/releases/latest) 同步发布 6 平台预编译归档与 `SHA256SUMS.txt`：Windows（x64 / arm64）、macOS（arm64 / x64）与 Linux（x64 / arm64），压缩包内包含 `poe2rf` 可执行文件与 `skills/` 目录。

### 从源码构建与安装技能

```powershell
# 使用 Makefile 构建并测试 CLI（需要先安装 Node.js 22 与 Rust stable）
make build-cli
make test-cli

# 或直接运行命令
npm run build:engine
cargo build --release -p poe2rf --locked
```

将 `.agents/skills/poe2rf` 安装到外部 Agent 技能目录：

```powershell
target\release\poe2rf.exe skills install
```

---

## 本地开发与进阶文档

<details>
<summary>展开查看本地构建命令与技术文档索引</summary>

环境要求：Windows、Node.js 22、Rust stable、Visual Studio Build Tools（C++ 工作负载）、WebView2。

```powershell
# 开发启动
npm ci
rustup target add x86_64-pc-windows-msvc
npm run tauri -- dev
```

```powershell
# 测试与本地构建安装包
npm test
npm run build:engine
cargo test --locked -p poe2-realtime-filter -p poe2-filter-core --target x86_64-pc-windows-msvc
npm run tauri -- build --ci --no-sign --target x86_64-pc-windows-msvc -- --locked
```

安装包输出在 `target/x86_64-pc-windows-msvc/release/bundle/nsis/`。推送 `vX.Y.Z` 标签将触发 [Windows 发布工作流](.github/workflows/release.yml) 构建签名安装包、生成 `latest.json` 并同步上传至 GitHub Releases 与私有阿里云 OSS，同时触发 [CLI 发布工作流](.github/workflows/release-cli.yml) 构建 6 平台 `poe2rf` 归档与 `SHA256SUMS.txt`（发布前需在 [data/announcements.json](data/announcements.json) 顶部新增对应版本公告并运行 `npm run validate:data`）。

- [术语表](docs/glossary.md)
- [设计系统](docs/design-system.md)
- [过滤器生成与更新](docs/filter-generation.md)
- [方案包规范](docs/scheme-package.md)
- [分享码协议](docs/share-code.md)

</details>
