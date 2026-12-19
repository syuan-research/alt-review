# Alt Review

[![Release](https://img.shields.io/github/v/release/syuan-research/alt-review?include_prereleases&label=Release)](https://github.com/syuan-research/alt-review/releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-59636e)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-59636e?logo=windows11&logoColor=white)](https://github.com/syuan-research/alt-review/releases)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-59636e?logo=apple&logoColor=white)](https://github.com/syuan-research/alt-review/releases)

[English](README.md) · **简体中文** · [繁體中文（香港）](README.zh-Hant-HK.md)

**Alt Review 是一款免费开源（Apache-2.0）的本地桌面工作台，用来把日常阅读中的批注、评论和个人笔记，沉淀成带原文锚点的结构化分析与质性编码（QDA）。**

在研究和教学里，我们每天都在具体材料上留下大量想法，比如读文献时画重点、给同事和学生的稿子写意见、整理自己的个人笔记，或者复盘本机 AI 助手的对话记录。这些零散评论背后往往藏着反复出现的模式，也会反复用到后续工作里，但普通笔记工具只停留在单篇文件，传统质性分析软件又过于笨重。Alt Review 支持直接打开 PDF（含图表区域）、Word、Markdown、纯文本以及本地 AI 助手对话，让你用轻巧直观的方式把跨文件的标记、编码、代表案例和分析备忘录（Memo）理成清晰框架，并始终与原文位置相连。

需要进一步梳理或应用这些积累时，可以配合你自己的本地 AI 助手（如 Alt Theory、Codex、Claude Code 等）。它能直接读取带原文定位的片段、编码和笔记，既能帮你从一堆零散批注里归纳线索，也能沿着你自己建立的框架和尺度继续评阅新材料，不再给出泛泛的套话。

![Alt Review PDF 阅读与编码工作台](docs/assets/readme/workbench-pdf-review.png)

## 适合用在哪些地方

Alt Review 目前围绕作者和合作者在研究与教学中的真实高频场景设计：

- **质性研究与数据分析（QDA）**：对访谈稿、田野笔记、文献和图文资料做编码、写分析 Memo、归组调整编码树，并与现有 QDA 工具互通。
- **文献精读与综述整理**：跨多篇 PDF 标记论点、方法细节与图表区域，按主题汇集后再写综述或理论讨论。
- **论文改稿、同行评阅与教学批改**：给同事稿件或学生作业写具体修改意见，把多份稿件里反复出现的共性问题归拢成反馈框架。
- **个人笔记梳理**：像整理一手资料一样，对长期积累的 Markdown 个人笔记做二次编码和归类，找出自己思考里的主线。
- **复盘本机 AI 助手对话**：导入 Alt Theory、Codex、Antigravity、ZCode 的历史对话，标记典型失误或好案例，沉淀成自己的评测维度或写作规范。

## 为什么使用 Alt Review

- **日常批注与个人笔记散在各处，很难长成结构化思考。** Word 批注、PDF 高亮和个人笔记默认只停留在单个文件里，单篇看只是一个个孤立的点。Alt Review 把来自多份文档和笔记的标记汇入同一套框架，让你把反复出现的现象并排摆开，看出背后的共同模式，而且每条归纳都能直接点回原始出处。
- **传统质性分析软件面向重型研究，日常用起来太复杂。** 许多经典 QDA 软件追求大而全，界面复杂、操作反直觉，不太顾及日常阅读与写作的手感。Alt Review 把编码、代表案例、分析 Memo、快照和自由画布整理放进轻巧的桌面应用里，兼顾正式质性分析与日常阅读整理。
- **项目以开放格式本地保存，不改原件，也能与主流工具互通。** 你的批注和编码以普通可读的本地纯文本文件保存，与原始文档完全分离，不会改写原文件。编码本支持按质性分析通用的 REFI-QDA 标准（`.qdc`）双向导入导出，完整项目可导出为 `.qdpx`（含 PDF 图表框选）继续在 MAXQDA、NVivo、ATLAS.ti、QualCoder 中使用，也可直接导出为单个离线 HTML 发给合作者查看。
- **原文件改稿或 PDF 重新提取文字后，已有批注不易报废。** 原始文档有改动，或者旧版 PDF 需要重新按正确顺序提取文字（例如修正双栏排版串行）时，Alt Review 可以生成新版本并把原有批注迁移过去，同时保留旧版，并在迁移或恢复前自动打好安全快照。
- **积累了一批零散批注和笔记，AI 可以先帮你理解、归拢和发展框架。** 在分析前期，你往往已经在多份材料里画了大量片段、记了不少零碎想法。因为每条片段都带着原文位置，本地 AI 助手可以直接通读这些已收集的素材，帮你发现共性、对照分歧、总结阶段性观察或提炼候选编码，省去纯靠手工逐条翻找整理的负担。
- **有了自己的框架和锚点后，AI 的协助才能贴近你的判断尺度。** 直接把整篇文档发给通用 AI 对话，哪怕顺带写上几条原则，它也很容易滑向泛泛的刻板评论，判断尺度与你脱节。在 Alt Review 里，你先通过编码、代表案例和 Memo 把自己的判断标准落在具体原文上，再让本地 AI 助手基于这套参考协助评阅新材料或起草建议，减少脱离语境的通用套话。

## 核心能力

### 阅读、框选与材料导入

- **PDF 原页与重排视图**：离线打开 PDF 并在「原页」视图附带章节大纲，也可随时切换到按窗口宽度自动换行的「重排」视图（自动去掉重复页眉页脚）。两种视图里划选文字都记在同一份材料上，点击任意 Memo 或引文都能跳回对应位置。
- **图表、表格与扫描页框选**：按住 `Alt`（macOS 为 `Option`）拖拽或启用「框选」工具，可在 PDF 页面上框选任意矩形区域，支持复制为图片、连同出处一起复制、另存为 PNG，页面带文字层时也可提取框内文字。无文字层的扫描页同样支持区域标注。
- **多类型文档与 AI 对话导入**：支持导入 PDF、DOCX、Markdown、纯文本（UTF-8 / UTF-16）与 JSONL，也可直接扫描导入本机 AI 助手（Alt Theory、Codex、Antigravity、ZCode）的历史对话。支持跨来源全文检索、检测原文件或对话是否更新，并在需要时自动去重保存原始副本。
- **多条独立批注与修订迁移**：同一段文字可以挂多条独立批注，引文也可拆分并保留编码历史。原文件更新或 PDF 按正确阅读顺序重提文字时，支持无损迁移批注并自动保留回滚快照。

### 编码、整理与分析

- **层次化编码本与 Code Memo**：编码支持多级嵌套、配色和简短工作笔记（Code Memo）。拖动即可调整层级或替换已有高亮上的编码，合并编码前提供实时预览，合并后可撤销。
- **编码整理台（自由画布与并排对照）**：在「编码整理台」中提供类似 MAXQDA Creative Coding 的自由画布与多选并排对照视图，适合在编码变多变乱之后集中归组、比较和合并编码。
- **代表案例（Key Cases）与分析总表**：每个编码都可以收录典型、非典型和容易误判的边界例子作为判断参照。「分析总表」把跨文件的已标片段汇集到片段表、按来源视图与单编码聚焦视图，支持筛选和整批撤销的批量修改。
- **分析 Memo、阅读轮次与版本快照**：支持为单条引文、编码或整个主题撰写 Markdown 分析 Memo，正文可直接链接回对应引文，同时提供「所见即所得」和「Markdown 源码」编辑模式。你可以给每轮阅读命名以追踪进度（不影响既有编码状态），并随时保存轻量版本快照，用来对比不同阶段的编码变化、恢复旧状态或挑选条目合入另一个项目。

![编码整理台画布](docs/assets/readme/code-tree-and-sheet.png)

### 与本地 AI 助手协作

- **桌面侧栏带着证据对话**：在工作台右侧直接连接本机 Alt Theory 或 Codex 对话，可把当前材料、单条消息或指定引文作为锚定证据附给助手。对话记录、模型选择和权限审批仍完全归你自己的 Agent 管理。
- **协作待审列表（Staging）**：AI 助手提出的编码建议或代表案例提案会集中显示在「AI 待审建议」中，你可以逐条或批量采纳、改派到其他编码、忽略或撤回决定，原有人工记录始终清晰可辨。
- **一键配置常用的本机 Agent**：打包桌面版内置配套的 Agent Skill 和本地接口，无需额外安装 Node.js。在应用左下角 `•••` 菜单打开「本机 CLI 与 Agent Skill」，即可一键把使用说明安装或更新到 `~/.agents/skills/alt-review` 以及本机已有的 Claude Code、Codex、Gemini CLI 技能目录（若目标目录是指向别处的符号链接，会原样跳过不覆盖；移动应用文件夹后下次启动会自动刷新路径）。

### 开放格式与离线分享

- **REFI-QDA 标准互通**：支持导入与导出 `.qdc` 编码本（导入前可先预览变更并按标识符去重），支持将整个项目导出为 `.qdpx` 项目包（含 PDF 框选区域）。
- **单文件离线 HTML 导出**：把整个项目或按编码筛选后的子集导出为可离线打开的单个 HTML 文件，内置编码与来源筛选、引文与 Memo 互跳以及可折叠的 AI 思考与工具块，发给合作者断网双击就能在浏览器里看。

![跨来源分析总表](docs/assets/readme/organize-and-memo.png)

## 与 Alt Theory 的关系

Alt Review 是 [Alt Theory](https://github.com/syuan-research/alt-theory) 的配套工具。Alt Theory 侧重于与 AI 一起探索问题、多方向讨论和推进研究执行；Alt Review 侧重于贴着具体材料做细粒度标记、把零散评论整理成自己的编码和案例，并让解读始终挂在原始证据上。本机 Alt Theory 对话可以直接导入 Alt Review，在 Alt Review 里也能直接通过侧栏呼出 Alt Theory（或 Codex）协作。

## 下载与启动

Alt Review 免费开源，提供 Windows x64 与 macOS Apple Silicon 桌面版，使用打包版本不需要安装 Node.js 或 npm。

| 平台 | 状态 |
|---|---|
| Windows x64 | **[下载最新版本](https://github.com/syuan-research/alt-review/releases)** |
| macOS Apple Silicon | **[下载最新版本](https://github.com/syuan-research/alt-review/releases)** |
| Linux、Intel Mac 与其他架构 | 当前暂不支持 |

当前版本变更记录见 [CHANGELOG.zh-Hans.md](CHANGELOG.zh-Hans.md)。

### Windows x64

1. 从 [GitHub 发布页](https://github.com/syuan-research/alt-review/releases) 下载 `AltReview-0.4.0-win.zip`。
2. 完整解压出 `AltReview` 文件夹（解压即用，不是安装程序；如遇 Windows 路径过长导致解压失败，请解压到较短路径，例如 `D:\Apps\AltReview`）。
3. 运行 `Alt Review.exe`。

当前 Beta 尚未进行代码签名。如 Windows SmartScreen 弹出未知应用提示，请确认文件来自本仓库发布页（SHA-256 见 `BUILD-INFO-win.txt`），再选择「更多信息 → 仍要运行」。终端与 Agent 可直接使用 `Alt Review.exe` 旁的 `alt-review.cmd`，也可在应用左下角 `•••` 菜单安装 Agent Skill。

### macOS（Apple Silicon）

1. 从 [GitHub 发布页](https://github.com/syuan-research/alt-review/releases) 下载 `AltReview-0.4.0-mac.zip`。
2. 在「下载」中完整解压 `AltReview` 文件夹，里面包含 `Alt Review.app` 与 `Fix-Open.command`。
3. 右键点击 `Fix-Open.command`，选择「打开」，再确认一次「打开」。
4. 打开 `Alt Review.app`。若 macOS 仍然拦截，请前往「系统设置 → 隐私与安全性 → 仍要打开」，验证后确认「打开」。需要时可移至「应用程序」。

也可在终端执行 `xattr -dr com.apple.quarantine "$HOME/Downloads/AltReview/Alt Review.app"`（按实际路径替换）。以上操作仅用于本仓库发布页下载的 ZIP，仅支持 Apple Silicon，SHA-256 见 `BUILD-INFO-mac.txt`。

后续升级时，关闭应用后把新版本解压到新文件夹启动即可。项目数据保存在应用文件夹之外，升级不会丢失原有记录。

## 路线图

以下仅为方向性规划，不代表具体排期或交付承诺：

- **多模态过程记录分析**：支持音视频时间轴，用于 Think-Aloud、眼动记录及其他过程材料的标注与回顾，并结合视觉语言模型（VLM）辅助分析。
- **更多传统质性分析（QDA）核心能力**：扩展跨编码共现与交叉矩阵分析、多人协作与编码者间一致性校验（Inter-coder Agreement）等进阶研究工具。
- **更广的本地 AI 助手集成与复用**：将内置侧栏与低摩擦读取扩展到更多本地 Agent（如 Claude Code、Gemini CLI 等），打通与 Alt Theory 收藏和批注的双向协作，并支持把沉淀下来的编码本与代表案例更顺畅地转化为可复用的评审 Skill 或评测标准。
- **更完整的格式互通与导出**：支持导入 REFI-QDA `.qdpx` 项目包与 HTML 文件，以及按编码或来源批量导出摘录。

## 本地数据与隐私

项目数据默认保存在 `~/.alt-review/data`（可通过 `--data-dir`、环境变量 `ALT_REVIEW_DATA_DIR` 或 `alt-review config set data-dir <path>` 修改）。编码、引文、批注、Memo、快照和设置都以普通可读的本地文件（YAML、JSON、JSONL、Markdown）存放，搜索索引是可随时重建的本地 SQLite 缓存。阅读、标注与导出完全离线运行；仅当你主动通过侧栏连接 Alt Theory 或 Codex 时，对话与模型调用由对应 Agent 按其自身设置与权限处理。

## 从源码构建与脚本接口

面向开发者、自动化脚本或希望自行打包的用户（需要 Node.js 22.15+ 与 pnpm）：

```bash
git clone https://github.com/syuan-research/alt-review.git
cd alt-review
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm desktop
```

项目同时提供输出 JSON 的命令行工具（`alt-review`）与本地 HTTP API，可用于批量导入、读取引文、批注、待审提案、快照与导出，详见 [packages/cli/README.md](packages/cli/README.md) 与 [development/architecture/README.md](development/architecture/README.md)。本地打包桌面压缩包可在 Windows 运行 `pnpm build:desktop:win`，或在 macOS 运行 `pnpm build:desktop:mac`。

## 仓库结构

- `packages/core/`：项目存储、编码本、引文、Memo、快照、REFI-QDA 与导出逻辑。
- `packages/adapters/`：文档及本机 Alt Theory、Codex、Antigravity、ZCode 对话的导入适配。
- `packages/cli/`：命令行工具、本地 HTTP 服务与本机 Agent 桥接。
- `packages/web/`：中英文 React 工作台界面。
- `packages/desktop/`：Electron 桌面壳、本地 CLI 包装器与 Agent Skill 安装。
- `skills/alt-review/`：供本机 AI 助手使用的配套 Skill。
- `scripts/release/`：随发布包分发的安装指南与 `Fix-Open.command`。
- `development/architecture/`：已实现架构与行为约定。

## 许可协议

Alt Review 采用 Apache License 2.0 发布。详见 [LICENSE](LICENSE)。
