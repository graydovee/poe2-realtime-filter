# 项目约定

## UI 设计

设计界面、调整布局和修复视觉问题一律使用 `ui-ux-pro-max` skill。

- 动手前先用它的检索脚本查对应问题：先查交互结论（`--domain ux`），再查实现方式（`--stack shadcn` 或 `--stack html-tailwind`）。Windows 上命令用 `python`，不是 `python3`。
- 视觉方向以 [docs/design-system.md](docs/design-system.md) 为准，检索结果和它不一致时也以它为准。
- 检索结果对不上问题时如实说明，按通用原则处理。
- 改完界面要截图确认实际渲染效果。

## 术语

界面文案、文档、提示信息和代码注释的用词以 [docs/glossary.md](docs/glossary.md) 为准。「方案」是一套完整的过滤器配置，「规则」是方案内的一条过滤规则。新增文案和注释用术语表里的说法。

## 写法

代码、注释、提交与合并请求的标题和描述、文档，只描述当前生效的设计和行为，就像一开始就是这样设计的。

- 去掉功能、排除行为或否决方案时，直接删掉对应内容，只留最终采纳的做法。例如写 `标题：番茄炒蛋`，而非 `标题：番茄炒蛋（没有东坡肉）`。仅在重大破坏性迁移或用户明确要求时记录决策说明。
- 规则、提示词、工具结构与注释直接声明期望的唯一正面做法和触发条件；弃用的工具和旧概念直接物理删除。

## 分支与合并

所有改动从 `main` 切出独立分支开发，通过 Pull Request 经 CI 检查全部通过后合入 `main`。

## 发布与公告

每次发布新版本时，在 [data/announcements.json](data/announcements.json) 顶部新增一条该版本的更新公告，包含本次版本的改动日志信息。

- 新公告使用与版本号对应的唯一 `id`（如 `release-0.7.2`），确保曾忽略旧公告的用户升级后仍会弹出新公告。
- 公告的所有展示文本字段（`badge`、`title`、`summary`、`note`、`sections[].title`、`sections[].items[].label`、`sections[].items[].text`）必须提供三语对象 `{ "zh-CN", "zh-TW", "en-US" }`。
- 公告内容按用户可见的新功能、优化与修复分组整理，并用 `make validate` 校验格式。

## 构建与测试

构建与测试统一使用根目录 [Makefile](Makefile) 中定义的目标，保持前后端内嵌构建和环境变量一致：

- `make test`：依次运行数据校验（`make validate`）、前端测试（`make test-web`）与 Rust 测试（`make test-rust`）。
- `make test-server`：运行下载服务器 Go 单元测试。
- `make build`：通过 `tauri build --no-bundle -- --locked` 编译内嵌前端资源的 Release 二进制。
- `make bundle`：构建本地未签名 NSIS 安装包。
- `make dev` / `make dev-web`：分别启动 Tauri 桌面开发模式与 Next.js 前端开发服务。
