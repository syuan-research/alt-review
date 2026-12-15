# Tracecraft — Release Notes

面向研究日常使用的版本记录，方便回溯每个版本真正落地的能力与修掉的卡点。

---

## v0.3.2 — 2026-12-15

聚焦 **应用数据目录解耦与 CLI 易用性**、**选段总表（表格/对照双排布）与统一响应式选段编辑器**、**命名阅读轮次**、**编码树素材分组过滤** 以及 **REFI-QDA `pdf_region` 完整导出**。

### 应用数据目录解耦与外部 Agent CLI 改造

- **默认数据目录改为 `~/.tracecraft/data`**：移除过去硬编码探测 `<private-workspace>/<research-workspace>` 的逻辑，CLI 与桌面端共用同一套路径解析（优先级：`--data-dir` > `TRACECRAFT_DATA_DIR` > `~/.tracecraft/config.json` > `~/.tracecraft/data`）。
- **发现与配置命令 + 去警告**：新增 `tracecraft status`、`tracecraft projects`、`tracecraft config get | set data-dir <path> | unset data-dir`；本地 CLI 启动脚本屏蔽 Node `ExperimentalWarning: SQLite`，stdout 保持干净 JSON。
- **同段多批注与原子批量写入**：`tracecraft annotate` 默认允许同一段落/选区挂多条独立批注（类似 Word 批注），仅在显式传 `--quotation <id>` 时更新已有批注；单条与新增的 `tracecraft annotate-batch [--project <slug>] [--source <id>] (--stdin | --file <json>)` 均透明回报 `action: "created" | "updated"` 及紧凑的同目标共存计数（`coexisting_on_target`），且 `annotate-batch` 全批内存校验后再原子落盘，失败不会留下半截写入。
- **自包含 `skills/tracecraft/SKILL.md`**：按「定位 → 读取 → 写入 → 维护」重写并补齐高频命令输出字段提示，不再引导外部 Agent 去翻源码仓库。

### 选段总表、统一选段编辑器、命名阅读轮次与分组过滤

- **选段总表双排布（「表格 / 对照」）**：在总表左上角一键切换「表格」和「对照」，共享筛选、勾选、当前段与批量改码（支持整批一次撤销）；表格行点击直接展开/收起上下文，点击编码或 Memo 原地编辑，切去原文再点「← 总表」保留筛选和浏览位置。
- **统一响应式选段编辑器**：新划选、已有标注、PDF 框选、双轨与总表共用同一份表单（宽窗左编码右多行 Memo，<=540px 自动转上下排列，保留同一份草稿），取消黑色单行中转条。
- **命名阅读轮次与源文件变化解耦**：可按需命名一轮阅读并记录已看/暂缓/不看（写入 `reading-rounds.jsonl`，支持按文件回看与导出 CSV），不再用全局 `review_state` 干扰 Agent 建议门槛或编码复核；源文件更新与内容同步拆开，右键素材文件新增「打开源文件」。
- **PDF 重排就地插图 & 编码树按素材分组过滤**：重排视图新增基于 PDF 绘制边界与图题的自动插图裁切；左侧编码树在项目有素材分组时显示紧凑分组筛选条（`全部` / 各分组 / `未分组`），按组筛选编码树并展示组内计数（与「仅本篇」互斥）。

### REFI-QDA 区域导出补齐

- **`pdf_region` 正式导出为 REFI `<PDFSelection>`**：引入 MIT 协议 `pdf-lib` 正确解析继承的 `/MediaBox` 与 `/CropBox` 偏移及 `/UserUnit`，按 `(viewBox 原点 − MediaBox 原点) × userUnit + rect_pt` 换算并仅在输出时向外取整，严格按 REFI-QDA 1.0 XSD 顺序排在 `<Representation>` 之前；失锚或原件不可用时优雅回退至 `unexported` 并保留关联 Memo。

---

## v0.3.1 — 2026-12-14

把 **PDF 阅读与标注、图表/文字证据取用、双模式编码整理台** 以及 **REFI-QDA 互通** 全部串成完整工作流。日常读论文、框图表、整理编码本、把证据粘进 Word / Obsidian / PPT 或喂给外部 Agent，现在都在同一套界面里闭环。

### PDF 原页阅读、轻量重排与区域框选

- **原页视图 + 轻量重排双视图**：PDF 默认打开高清离线 **PDF.js 原页视图**（自带离线 worker、CJK cmaps、字体与 wasm，不依赖联网），顶栏一键切到 **重排视图**（正文随窗口宽度自然换行、去期刊跑眉和竖排侧栏、合并栏内硬换行和英文行尾断词），保留 **原始文本流** 作为排障入口；切换视图不丢页码和当前高亮。
- **双向划词与回跳**：原页和重排视图共用同一套底层坐标，两边划词都支持零点击直接打字写 Segment Memo、拖拽编码树打码；点右栏卡片、Memo 链接或左侧大纲跳回原页时，按双轴定位到具体引文（含 90°/270° 旋转页），不再只跳到页顶。
- **左栏 PDF 章节大纲**：优先读取 PDF 原生书签目录，无书签时自动使用重排识别的章节标题，再回退干净页码（`第 N 页`），不再出现一串跑眉预览字。
- **区域框选（`pdf_region`）**：默认划文字；按住 `Alt` 拖拽或点工具栏「框选区域」即可框选图、表、公式或扫描页区域（`Esc` 退出，无文字层扫描页自动启用框选），框选后可随时拖动边界调整大小，支持撤销和快照恢复。
- **旧版 PDF 一键升级双栏读序**：之前用旧读序导入的 PDF 在原页顶栏提供「升级双栏读序」，走无损 `Fork & Migrate` 升级为 `band-v2`（优先消费 PDF `StructTree`，其次按双栏几何读序）。

### 从选段、图表到写作和外部 Agent 的证据取用

- **临时选区与已存片段一键复制**（覆盖 PDF、Markdown、DOCX 和 Agent 轨迹）：划词或框选后不用先建编码、不用先保存，直接在浮条或按 `Ctrl+C`（快速 Memo 输入框为空时）就能拿走材料；已存高亮弹窗和右栏卡片 `…` 菜单同步补齐：
  - 文本片段：**复制原文**（默认 / `Ctrl+C`）、**复制清洁文本**（PDF 去断行/断词/跑眉）、**复制原文及出处**（自动带来源名与页码/段号，跨页记为 `p.2–3`，不连续选段间以 `[…]` 分隔，部分失锚会显式标出缺失段数）、**复制给外部 Agent**（自包含正文 + 出处 + 上下文 + 编码与 Memo），同时保留原有的本机定位「复制引用」。
  - 框选区域：**复制图片**（默认 / `Ctrl+C`，按原件高清干净裁切，不含高亮色、框线和编码徽章；Electron 走原生剪贴板直写，贴 Word / PPT / Obsidian 稳定）、**保存为 PNG**、**复制图片及出处**、**复制区域文字**（严格按框内读序取字，不串邻栏；扫描/纯图区域明确提示仍可复制图片）。
- **右栏区域缩略图与放大预览**：已存的 PDF 框选区域在右栏直接展示干净裁图缩略图（离开该页或切到重排也能照常显示），点击可放大预览、复制/存图、取字或跳回原页；重排视图遇到带坐标的复杂块也会懒加载内嵌原页裁图。

### 编码整理台（Creative Coding）与日常标注顺手度

- **双模式编码整理台（「整理台」）**：从编码树右上角进入，自动折叠冗余左栏腾出空间，同时保留右栏 Agent 讨论。提供 **自由画布**（2D 拖放位置持久化、分支自动排版、框选多选、拖到另一编码上弹出「设为子编码 / 合并入（带实时合并预览）/ 放旁边」）和 **多选对照**（宽树勾选 + 右侧 1–3 列并排对比证据与编辑 Code Memo + 显式「合并至此」拖放区），批量建父级、移顶层、改色、合并全支持撤销。
- **Code Memo 成为一等字段**：编辑编码时直接展示 **Code Memo**，把不常用的「正式定义（Definition）」和「允许直接贴码（`is_codable`）」收纳到折叠区，不再白白占地方。
- **更顺手的交互细节**：
  - 划完选段直接打字即写 Segment Memo；按 `Esc` 可退出编码过滤遮罩；
  - 导入器支持直接粘贴本地路径（兼容正反斜杠）并减少切换文件导入的点击次数；
  - 段落级编码徽章恢复可点击改码和 `×` 删除；把编码树里的码直接拖到已有行内编码徽章上默认改为**替换**该码（拖到高亮底色上仍是追加）。

### REFI-QDA 互通与 CLI / Agent 增强

- **`.qdc` 编码本 & `.qdpx` 项目包互通**：支持双向导入/导出 REFI-QDA `.qdc` 编码本（带 dry-run 预览与 GUID 幂等去重）及 `.qdpx` 项目包流式导出（附可视化导出报告弹窗，保留双语树、编码与 Memo，`is_codable=false` 分类节点受守卫保护）。
- **CLI Agent 清洁读本与批量命令**：新增 `tracecraft show <source-id> --reflow [--pages 2-4] [--json]`，让 Agent 直接读到去跑眉、去断词、带章节标题和原页区间坐标的清洁 PDF 正文；同步补充批量编码与项目级 CLI 操作，并更新 `skills/tracecraft/SKILL.md`。

---

## v0.3.0 — 2026-12-12

完成 **一般 QDA 文档格式（`.txt` / `.docx` / `.pdf`）Phase 1 端到端支持** 与 **第四天架构审查核心收口**，为通用社科 QDA、未来 REFI-QDA 互通与原生 PDF 阅览器奠定稳定底座。

### 一般 QDA 文档格式（`.txt` / `.docx` / `.pdf`）

- **DOCX 语义解析与表格编码**：基于 `mammoth` + `htmlparser2` 保留 Word 标题、段落、嵌套清单与 Markdown 表格（在 `block.fields` 保存结构序号，不依赖易变页码）；前端 `MarkdownText` 新增 GFM 表格渲染，`anchoring.ts` 与前端重锚兼容表格分隔符与跨格选区；旧版二进制 `.doc` 明确提示转存 `.docx`。
- **PDF 双栏抽取、跨页引文与标准点坐标 Sidecar**：基于 Node 版 `pdfjs-dist` 保留页界、常见双栏阅读顺序与跨页 `multi_span` 编码；每份 PDF 保存原件 + SHA-256 及版本化 `pdf-layout.json`（CropBox 相对、左下角原点的 PDF 点 `width_pt`/`height_pt` 与 UTF-16 偏移，预留未来原生 PDF 页面渲染与 REFI-QDA `<PDFSelection>` 互通契约）；无文字层扫描页优雅降级为页占位并标注 `scanned_pages`。
- **纯文本（`.txt`）、原件直开与大文件上传**：支持 UTF-8 / BOM UTF-16 `.txt` 按段落与字数分块；DOCX/PDF 默认保存原件至 `raw-library` 且纯重排页版本可被变更检测识别；新增 `GET /api/projects/:slug/sources/:id/original` 与 `/pdf-layout`（CLI `source original` / `source pdf-layout`）、标题下方「打开原件」按钮、PDF 页码大纲（`p.N`）与 12 MiB+ 二进制上传支持；更新桌面端与浏览器文件选择器过滤器。

### 架构审查收口（前后端统一契约）

- **统一 Quotation 证据解析（审查 §2）**：`core` 新增 `resolveQuotationEvidence`，工作台、右栏卡片与离线 HTML 共用同一份完整性与缺失摘录判断（跨段引文部分失锚时离线 HTML 与卡片同步标注「部分待核对」）；离线 HTML 对 `document` 类型来源按 `§N` / `p.N` 标注，不再泄漏 `Turn N · user`。
- **来源切换竞速与跨来源 Undo 防护（审查 §1）**：主窗 `App.tsx` 引入项目/来源请求序号与当前归属校验，避免快速切源时慢响应覆盖新源，且在 B 源撤销 A 源操作时不会把 A 的标注写入 B 的视图；双读窗 `DualTraceReader` 去除首次打开时冗余的 `annotations` 请求。
- **共享导航算法与异步解码（审查 §3.1 / §3.3）**：`HarnessAdapter.decode` 升级为异步，移除 `cli/src/import-source.ts` 的 `Object.create(store)` 绕路，由 `importPathIntoStore` 显式承接全部导入政策；前端 `App.tsx` 直接复用浏览器安全的 `@tracecraft/core/outline`（`buildOutlineMarks`），消除前后双份导航配色算法。

---

## v0.2.4 — 2026-12-12

完成 **本地 Agent 连接器二期**：右栏 Agent 线程支持绑定真实的命名多文件夹工作区（Alt Theory 命名项目 & Codex Desktop 项目 / 自定义目录）、聚合 Provider 的 `provider/model` 消歧显示，以及 **选段拖拽引用与盲审证据读取**全链路。

### 真实多文件夹工作区与模型消歧

- **命名项目工作区绑定（`PATCH /api/projects/:slug/agent/workspace`）**：不再默认把 Agent 对话塞进空的 `projects/<slug>` 目录；右栏 Agent 配置条新增「新对话工作区」选择，可直接绑定 Alt Theory 命名项目（含主文件夹与多辅助文件夹）或 Codex Desktop 命名项目，也支持自定义绝对路径目录回退，按项目与 Provider 持久化。
- **`provider/model` 模型消歧**：模型列表与提交参数统一以 `provider/id` 标识和展示，避免接入聚合 Provider 后同名模型冲突。

### 选段拖拽引用与盲审证据读取

- **CLI `quotation show --blind`**：新增 `tracecraft quotation show <quotation-id> [--project <slug>] [--blind] [--context <N>]`，默认可读取选段与既有编码/Memo，开启 `--blind` 后仅返回原文选段（与可选前后 N 轮上下文），不泄露人工编码与 Memo。
- **拖拽引用与盲审开关**：右栏片段卡底部摘录条支持直接拖入 Agent 侧栏生成引用标签（默认开启 **`盲审`**），也可点 Composer 内的 **`+ 当前选段`** 一键附带；每个选段引用标签上可直接点击切换 **`盲审` / `含注`**，对应传递 `evidence_refs[].blind` 与轻量 CLI 提示契约。

---

## v0.2.3 — 2026-12-11

基于真实文档重分段标注走查与 Alt Theory UX 交互模式研究报告，完成**片段卡组件大一统**、**拖拽编码全链路（选区 / 高亮 / 徽章 / 卡片）**、**素材分组与可折叠固定筛选区**、**多色/彩虹导航滑轨**与 **Agent 侧栏顺滑度**升级。

### 统一片段卡、拖拽编码与重分段精度

- **「当前段」与「全文」卡片彻底统一**：两处共用同一套 `MarginNoteCard`（消除双份维护、支持在「全文」中直接原地改码、写 Memo、设案例与删掉点不中的旧 `block_range` 编码）；编码徽章限宽 `122px` 省略并排展示（tooltip 含完整名称与定义）；Segment Memo 平时空卡 1 行、长文本默认折叠约 4 行（`80px` + 底端淡出）、悬停 0.42s 临时展开移开恢复、点击进入编辑，展开与编辑均统一限高 `280px` 内滚动。
- **拖拽编码全模式贯通**：支持从编码树直接拖码到**未编码的浅蓝选区**（`pending-highlight` 及选区浮条）即刻建码；拖到**已有高亮、行内编码徽章、或右栏卡片及单个徽章**时，支持默认**追加 (`+`)**、按住 **`Alt`** 替换（拖到具体徽章精准替换该码，拖到高亮/卡片替换全部）、按住 **`Shift`** 从该片段移除该码，并配蓝/赭/红三种实时悬停边框提示；修复全局文件拖拽监听器拦截内部码拖拽的问题。
- **重分段列表引文定位与多色/彩虹滑轨**：前端 `locateTextSpanInText` 新增 Markdown 块前缀回退（`stripMdCompact`），消除重分段后列表项引文的误报黄色失锚横幅；右侧导航滑轨 2–4 色硬切分段展示、>4 色显示低饱和彩虹条；整篇 `block_range` 不再污染每段滑轨颜色；Markdown 文档左栏改称 **「段落大纲」** 并使用 `§1`/`§2`（去掉 `用` 徽标）。

### 左侧素材分组、可折叠固定筛选与交互卫生

- **项目内素材分组（`source.fields.group`）**：无分组时零视觉负担；右键任意素材可新建/移入/移出分组，支持拖拽素材到分组标题跨组整理，为后续按分组过滤编码树铺路。
- **默认折叠的固定筛选区**：`轨迹` 模块筛选区默认折叠释放空间；展开后固定在素材列表上方（不再随列表滚动半截裁切），带底部 `Grab` 上拉收起条；收起状态下若挂着筛选条件，标题行显示紧凑可一键清空的活动标签。
- **满屏收起边栏与降噪边界**：补齐双击边栏拖动竖线（sash）、顶栏 0.3s 悬停显现 `‹` 按钮、列表底部 40px 留白双击及快捷键 **`Alt+[`** / **`Alt+]`** 四种收起方式；仅最左栏启用 30s 空闲柔和变暗（**编码树绝不变暗**）；编码树行尾 `+编 / 详 / 编` 改为紧凑符号 icon `+` / `↗` / `✎`；引入空白双击排除清单、高亮单击 220ms 防双击误触延迟与 `Grab` 拖拽折叠条。

### Agent 侧栏顺滑度

- **`useStickToBottom` 智能吸底**：距底 `<120px` 且仅在内容高度增长时吸底，流式输出不再抢占向上回看和选字。
- **固定 `ApprovalDock` 与草稿持久化**：审批卡与待补充输入脱离消息流固定置顶于 Composer 正上方（命令/路径放可滚动 `<pre>`）；Thinking 块点击内部空白处即可折叠（4px 阈值防误伤拖选）；最新一条回复动作条常显；Composer 草稿按项目+会话 400ms 防抖写入 `localStorage`（发送失败自动回填）。

---

## v0.2.2 — 2026-12-11

上线 **Electron 桌面端**、**Zotero 式跨块字符级编码（`multi_span`）与高亮边界直接拖拽缩放**、**快照不可变 `Fork & Migrate` 无损更新/重切**、**Option A 英文 `Memo` 术语统一**，并完成首轮真实桌面端走查修复与两轮 Codex 核心后端复核闭环。

### Electron 桌面端与本机系统集成

- **独立桌面应用（`packages/desktop` + `Start-Tracecraft.cmd`）**：进程内嵌 `WorkspaceStore` 与本地 HTTP 网关（与 CLI 同构的 OneDrive + hashed `indexPath` 路径解析，无黑窗直启、单实例锁、macOS `activate` 重建窗口、`will-navigate` 防误拖文件导航走）。
- **单写者保护与本地凭证复用**：CLI `tracecraft serve` 与 Electron 共享按工作区隔离的 `server-<rootKey>.json` 实例凭证，经 `GET /api/health` 校验 `pid` + `data_root` + `instance_token` 后安全复用，拒绝信任未验证页面并拦截与旧版后台同时写同一工作区；`TRACECRAFT_DESKTOP_SMOKE=1` 按路径独立隔离至 `os.tmpdir()`。
- **拖拽保留真实磁盘路径与本地文件直开 IPC**：拖拽文件/文件夹经 `webUtils.getPathForFile` 保留真实 `raw_ref.original_path`（使 Obsidian 本地修改的 `检查更新` 完整生效）；新增 `tc:openPath`（对齐 Alt Theory 可执行文件安全守卫）与 `tc:openInEditor`（优先 VS Code / 记事本）。

### 跨块字符级编码、边界拖拽与快照安全 `Fork & Migrate`

- **Zotero 式跨块字符级编码（`multi_span`）**：取消“选区不可跨段/跨块”的限制，全链路支持 `MultiSpanTarget`（强校验 `>=2` 段且块序严格递增、单段自动降级 `text_span`、`anchoring.ts` 追踪代码围栏内外跳过 Markdown 前缀但不破坏代码内 `# comment`、Outline 与离线 HTML 导出完整投影）；单块高亮选中后可直接拖拽两端圆点实时扩大/缩小边界。
- **快照不可变 `Fork & Migrate`（无损重切与源文件更新）**：严格坚守 `sources/<oldId>/blocks.jsonl` 永不原地改写；自动保存带 `migration_rollback` 的安全备份 → 建新源 → 纯重切按精确绝对偏移映射（避免重复句被偷走、合并块自动收窄 `block_range` 防吞邻段）、正文编辑按全文上下文竞争与跨块升级 `multi_span`、局部失锚保留活证据且持续携带 `migration_unmatched_segments` 与 `migration_needs_reanchor` → 同步迁移 `imported-marks.jsonl` 账本防已排除书签复活 → 自动重写 Memo `[[quote:old]]` → 软回收旧源；通过自动备份回滚（及再撤回滚）同步对称切回新旧源活跃态与 SQLite 索引。
- **后端稳健性加固**：`importFromSnapshot` 将 `target` 纳入冲突判断（`overwrite` 与 `stage` 审批均同步恢复选区）；`undoSplitQuotation` 在 REST 与 Core 层校验左右两半修改时间、target、Exemplar、Memo 引用与 Coding 变更（有后续工作返回 `409`）；`LocalSqliteIndex` 将 `PRAGMA busy_timeout = 5000` 提前至 `WAL` 初始化之前消除并发 CLI 锁冲突。

### Memo 术语收敛、Agent 侧栏可用性与走查打磨

- **Option A 英文 `Memo` 术语统一与 `Definition` 拆分**：全站统一使用 `Memo`（`Segment Memo` / `Code Memo` / `Free Memo`），分离 `Code.definition`（正式定义）与 `Code Memo`（左栏编码树右键一键在右栏打开）；空 `Segment Memo` 卡片 1 行紧凑自增高。
- **Agent 侧栏 P0 可用性补齐**：恢复右栏 Agent 自由选字、接上 `marked` GFM Markdown/表格（横向滚动）/带一键复制的代码块/流式 `splitFinishedAndTail` 冻结防闪烁/选区复制保留 Markdown 链接/链接与行内反引号本地路径右键菜单（默认应用/文本编辑器/文件浏览器/复制路径）；修复 Alt Theory `TranscriptWindow { messages }` 历史加载错配与 `↻` / 窗口聚焦自动同步。
- **走查界面细节**：暂定去圆角复古直角风格；高亮默认 **`short` 简标**并持久化；非进度滑轨侧阅读区留白减半；段落底 `.inline-footer` 仅保留整段编码去重；左栏编码树新增 **「仅本篇」** 过滤；右栏「全文」编码筛选条对标 Alt Theory `MarksPanel`（色点 + 计数、单行横滚、底部抓手、有界网格与双击空白收起）；原生选区统一浅蓝并在 `mouseup` 清空防双蓝割裂。

---

## v0.2.1 — 2026-12-10

基于首轮真实 Markdown 笔记与质性标注上手反馈的 QDA 核心工作流与交互细节打磨，彻底打通阅读与 Memo 并存、编码树 QDA 手感、跨段落划词重锚与全局界面降噪。

### 核心概念、编码流与高亮交互

- **三概念收敛与中文去拗口**：统一收敛为「编码（中性「说明」字段，无 problem/判据偏见） / 片段（高亮 + 可选 0–N 编码 + 可选短评） / Memo（富文本长笔记）」，全面替换 `贴码` / `升格为编码` / `擦边反例` / `本条汇总` / `判据释义` 为更自然的 **`编码`**、**`+ 添加编码`**、**`边界反例`**、**`说明`** 与右栏 **`当前段 | 全文 | Memo | Agent`**。
- **编码流去阻塞与跨块划词修复**：划词弹窗无匹配候选时直接点「保存」自动创建并挂载新编码（不再静默丢码），同时搜索勾选已有编码不会误建多余码；前后端同步补齐跨段落/跨标题/跨列表 Markdown 划词重锚，消除误报「需重新定位」；修复开启高亮编码标签后的 Element 选区边界偏差。
- **高亮原地浮条与编码名 3 态显示**：单击高亮片段直接弹出原地操作条（改编码/短评、重框边界、插入当前 Memo、删除）；顶栏托盘新增高亮编码名 3 态切换（**`高亮:纯色` → `高亮:简标` → `高亮:全名`**）；代表案例按钮改为未加入空心 **`☆ 案例`** / 已加入实心 **`★ 已为案例`**；右栏缩略摘录悬停显示完整原文 tooltip，悬停批注卡在右侧导航刻度条同步高亮。
- **Word 式右侧对齐边注列**：开启「正文展开批注」时，正文右侧边注卡片按对应 `<mark>` 高亮实际垂直位置对齐并自动防重叠顺移，且点进边注输入框不再强行弹开右栏。

### 编码树 QDA 手感与阅读 × Memo 同屏

- **编码树升级**：新建表单默认极简只露「名称 + 18 色低饱和色板 + 自定义取色器」（父级/说明/常用短语默认折叠）；新增右键菜单、**「子编码同步此颜色」（支持 `u` 撤销）**、**按住 `Alt` 拖拽到另一编码触发合并预览**，以及从编码树拖到正文高亮或片段卡上打标（默认追加、`Alt` 替换）。
- **阅读器 × Memo 双路径同屏**：右栏新增保活 **`Memo`** Tab，同时泛化「双轨」模式使右窗格可在「对比轨迹」与「并排写 Memo」间自由切换；从任意高亮或片段卡一键「插入当前 Memo」，且在双轨或右栏 Memo 内点 `[[quote]]` 跳转保持当前布局不踢出。

### 文档模式、评测层开关与界面静默细节

- **独立 `content_kind` 与 Markdown 自然结构切段**：数据层新增 `content_kind?: "conversation" | "document"`（不写死 `.md` 非轨迹，为后续 Markdown 对话适配器留口）；`document` 模式隐藏 `用户/助手` 角色头并按结构边界 + 160–800 字区间字节无损自然切段。
- **评测判卷层按需开启**：右上角托盘新增 **`评测打分`** 开关（默认关闭），关闭时首屏零 `Pass / Fail` 与右栏 `打分` 干扰，开启后一键调出整条判定与 EvalGen 逐标准打分。
- **静默细节与全局窄滚动条**：文章标题栏下 3 个整篇操作按钮（`+ 整条编码` / `复制给代理` / `检查更新`）30 秒无操作自动收成 `⋯`（点或悬停 0.3s 展开）；右侧刻度导航条顶部 `⇄` / `▤` 按钮默认隐藏、悬停 0.3s 才显现；右上角可折叠托盘右侧留出空白区支持双击就地收起；全局统一启用 Alt Theory 式细窄滚动条（`scrollbar-width: thin`）。

---

## v0.2.0 — 2026-12-10

完整打通质性标注闭环、多视图跨轨迹工作台、富文本分析 Memo、单 Code 代表案例、双轨并排对比、逐条快照挑回、离线只读 HTML 导出与本机 Alt Theory / Codex Agent 右栏接入，并完成首轮界面层级与交互收敛。

### 阅读器与精细标注（WP-B / WP-F）

- **重叠/嵌套高亮与消歧**：重写 `sliceTextWithHighlights` 为原子边界点切分与 3 级抗混色渲染，点击重叠区弹出轻消歧列表；未定位选区展示角标不再静默丢失。
- **原地修剪与拆分片段**：选中已有片段支持重框边界（保持 `quotation_id`、编码与 Memo 零断链）及原地一拆二（`text_span` / `block_range`，3 种编码策略，支持 `u` 键无损撤销）。
- **本机双阅读位置与续聊更新**：用 `localStorage` 独立维护「跳转位置 vs 连续阅读进度」胶囊；支持持久化 `append_markers` 续聊分割线，以及 `reviewed` 确认 / 历史分叉 / 回收站重导 / 同名多源 4 类安全确认流；支持先记未编码短注再一键升格为编码。

### 跨轨迹总表、编码整理、Memo 与代表案例（WP-A / WP-C / WP-D）

- **Notion/飞书式多视图分析总表**：统一提供「标注片段表 / 会话与 Triage / 单 Code 聚焦（含 `close_but_no` 擦边反例区）」，默认 Side-Peek 侧抽屉并支持一键切左右分屏。
- **分级回收站与快照扩展**：软移入回收站保留源与引用（Memo 芯片变灰可查看/恢复），彻底清空前二次确认并汇报断开引用数；快照纳入 `memos/` 与 `exemplars.jsonl`，回滚时可一键顺带拉回回收站会话。
- **CodeTree 与真可撤销合并**：每节点展示项目级 `own (branch_total)` 计数、支持拖拽重挂父节点、合并前预览去重 `|A ∪ B|` 与迁移数且合并后支持 100% 无损 Undo，以及未用/缺定义/近似重名编码清理检查。
- **TipTap 富文本 Memo 工作区**：落盘为 `projects/<slug>/memos/*.md`，支持所见即所得富 Markdown 与源码一键切换、409 磁盘冲突保护、以及 `[[quote:<qid>]]` 三态可点击证据芯片跳转。
- **单 Code `Key Cases` 与 Judge 导出**：支持在单 Code 详情与边注中管理 `typical / atypical / close_but_no` 代表案例，接入 AI Staging 审批，并在导出 Judge 切片时给出分布失衡告警。

### 双轨对比、快照挑回、本机快搜与本地 Agent 侧栏（WP-E / WP-F / WP-G / Track F5）

- **独立双轨并排对比阅读器与逐条 Snapshot Diff**：左右两栏完全独立的滚动、选区与撤销栈，支持拖动分隔条与一键互换；快照对比弹窗支持按会话/编码勾选挑回（冲突默认进 Staging 逐条复核）。
- **本机快发现缓存与早停全文搜**：`discovery_cache_v1` 本机 `mtime + size` 缓存（严禁落入 OneDrive）、导入弹窗可取消早停全文检索与批量检查原始文件更新。
- **离线只读 HTML 导出**：通过项目菜单弹窗说明用途（只读不写回），支持按编码筛选、浏览器新标签页预览或下载零外部依赖单文件 `.html`。
- **右栏本机 Agent 侧栏（Track F5）**：通过本地网关连接本机 **Alt Theory** 与 **Codex**（SSE 流式、实时审批、跑中追问 Steering、Alt Theory 列表前景/后台可见性切换、当前轮次证据附带），采用对标 Alt Theory 的防跳动多行自增高内嵌发送 Composer，并在 Agent 写入新 Staging 建议时一键提示审核。

### 界面层级与交互收敛

- **左栏与菜单降噪**：项目下拉与 `⚙` 项目菜单独立成顶行，将新建项目、检查源文件更新、工作文档、导出离线网页、回收站收进齿轮菜单；轨迹行只留 `+ 导入`，编码树检查收进 `⋯` 菜单，边注卡片次级动作收进 `⋯` 菜单。
- **可折叠 30s 自动隐藏顶栏**：右上角工具胶囊瘦身并加入 Alt Theory 式左端折叠抓手与 30 秒无操作自动收起托盘；彻底区分「正文展开批注」与右栏「当前批注 / 打分 / 本条汇总 / Agent」命名。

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
