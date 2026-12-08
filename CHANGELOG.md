# Tracecraft — Release Notes

面向研究日常使用的版本记录，方便回溯每个版本真正落地的能力与修掉的卡点。

---

## v0.1.2 — 2026-12-09

这一版彻底解决初次上手导入的硬阻塞：不再要求手动查找或粘贴本机内部路径（也不再需要知道 ZCode 的 `路径::会话ID` 语法），直接在工作台里自动发现本机对话、实时预览、拖拽文件或调用系统原生文件/文件夹选择器即可导入。

### 导入与本机发现

- **双栏「本机最近对话」自动发现与大预览**：点击左侧「导入」（或空项目中央按钮）打开宽敞双栏面板，后端自动扫描本机 **Alt Theory、Codex、Antigravity (`agy`)、ZCode** 四个工具的历史会话；支持按工具筛选、按标题/首轮正文/工作目录搜索、自动标出「已导入」和「含书签」，点击任意一条在右侧实时预览前 16 轮真实对话内容，支持单条或批量勾选导入。
- **拖拽直传 + 系统原生文件/文件夹选择器**：支持把 `.md`、`.jsonl`、`.jsonl.zst` 文件或整个 Alt Theory 会话文件夹直接拖进导入面板或工作台任意位置；也可点「选择本地文件…」多选直传，或点「选择本地文件夹…」调用 Windows / macOS 原生文件夹对话框扫描整个目录并勾选导入。
- **导入选项按需出现**：`保留原文件副本到 raw-library` 默认开启并归入底部；`同步导入 Alt Theory 书签` 仅在所选条目含 Alt Theory 书签时才显示，不再干扰其他格式导入。
- **清理展示细节**：自动剥离 Antigravity 对话首轮的 `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` 包装与 `/compact` 噪音，避免把 ZCode 整库 SQLite 体积误显示为单条会话大小；`POST /import` 自动去掉 Windows「复制文件地址」自带的首尾引号。

### 本地接口扩展

- 新增 `GET /api/projects/:slug/import/discover`、`GET /api/projects/:slug/import/preview`、`POST /api/projects/:slug/import/scan-folder`、`POST /api/projects/:slug/import/upload`，以及 `POST /api/system/pick-folder`、`POST /api/system/pick-files`。

---

## v0.1.1 — 2026-12-09

这一版合入 ZCode 原生适配器，补齐日常与外部 Coding Agent 协作的快捷入口、跨设备原件归档、项目工作文档预览和桌面一键启动器。

### 多来源导入与跨设备保真

- **ZCode 原生适配器**：只读打开本机 SQLite（支持回撤分支还原、原生工具调用与思考顺序、保留工具附件、将压缩摘要投影为可检索 `compaction`）。
- **`raw-library` 原件副本归档**：导入单文件日志时可选按 SHA-256 去重拷入 OneDrive 数据目录下的 `raw-library/<harness>/` 并记录相对路径，避免 Windows ↔ Mac 换机后 `raw_ref` 断链。

### 协作与日常体验

- **网页一键「复制给代理 / 复制引用」**：在轨迹、轮次和批注卡片上提供轻量复制入口，方便把精简定位锚点贴给任意外部代理讨论或触发 Staging 建议。
- **项目级 `working_doc` 预览**：支持在项目配置里挂接自己的 Markdown / 文本编码笔记，工作台内随时只读查看与刷新。
- **一键应用窗口启动**：新增 `Start-Tracecraft.cmd` 与 `docs/getting-started.html` 使用入门指南，自动拉起服务并以独立应用窗口打开工作台。
- **修复**：修正 WP4 批注备忘与 token 显示细节。

---

## v0.1.0 — 2026-12-09

Tracecraft 首个可用端到端基线（WP1–WP4）：纯文件存储 + 本机可重建索引 + 多 Harness 无损导入 + CLI 与外部代理协作 + React 标注工作台。

### 核心存储与索引（`@tracecraft/core`）

- **纯文件真相源 + 本机可重建 SQLite**：项目配置、递归 Codebook（支持改名、移动、合并软归档、拆分并标记待复核）、3 级统一粒度 Quotation/Coding（整条 / 稳定 `block_id` 区间 / W3C 模糊重锚短语）、EvalGen 标准与逐条打分、不可变追加的 `staging.jsonl` 与 `calibration.jsonl` 均以纯文件存在 OneDrive；本机 `node:sqlite` FTS5 索引（免原生 C++ 编译）与 P90 离群基线随时可通过 `tracecraft reindex` 100% 重建。
- **轻量 QDA 版本快照（`snapshots/`）**：只备份编码树、标准与标注轻文件（不复制原始轨迹），支持语义 `diff`、自动安全备份恢复及跨版本局部拼装（冲突默认进 Staging 供人类裁决）。
- **Windows / OneDrive 并发防抖**：单项目写锁队列 + `atomicWrite` 遇 `EPERM/EBUSY` 指数退避重试。

### 无损多源适配器与 CLI（`@tracecraft/adapters`、`@tracecraft/cli`）

- 支持 **Alt Theory**（完整守住 6 条内部读取规则 + `marks.json` 书签导入）、**Codex**（含 `.jsonl.zst` 解压与 `history_base` 前史拼接）、**Antigravity (`agy`)**（优先 `transcript_full.jsonl`）、**Markdown** 与**通用 JSONL**。
- 提供紧凑 JSON 输出的 `tracecraft` CLI（`init`、`import`、`list`、`search`、`show`、`outline`、`code`、`criteria`、`annotate`、`stage` 含 ≥5 条冷启动门控、`calibrate`、`drift-context`、`snapshot`、`reindex`、`serve`）及配套 `skills/tracecraft/SKILL.md`。

### 标注工作台前端（`@tracecraft/web`）

- **默认方案 3 + 可切方案 1 随文边注**：无常驻顶栏、拖折/双击空白折成 28px 边缘条、绑定的左/右可吸附刻度导航条 + 可展开/置顶 DSH 轨迹带；用户浅灰底色 + 局部聚焦标识；AI 建议层默认关闭零干扰，开启后使用柔和浅蓝卡片并全部采用就地轻浮条（零 `window.prompt()`）。
- **长轨迹性能防雷**：首次加载与 `/annotations` 轻刷新分离、Turn/Block `React.memo`、折叠块按需挂载与超长 `tool_result` 头尾预览按需拉全文、CSS `content-visibility: auto`、纯 React `<mark>` 高亮。
