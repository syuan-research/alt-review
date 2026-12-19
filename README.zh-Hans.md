# Alt Review

[![Release](https://img.shields.io/github/v/release/syuan-research/alt-review?include_prereleases&label=Release)](https://github.com/syuan-research/alt-review/releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-59636e)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-59636e?logo=windows11&logoColor=white)](https://github.com/syuan-research/alt-review/releases)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-59636e?logo=apple&logoColor=white)](https://github.com/syuan-research/alt-review/releases)

[English](README.md) · **简体中文** · [繁體中文（香港）](README.zh-Hant-HK.md)

**Alt Review 是一款免费开源（Apache-2.0）的本地细粒度审阅与质性数据分析（QDA）工作台，面向研究者与教育者。**

你可以对着论文草稿、文献、一组材料，或本机 Coding Agent（能读写本地文件并执行命令的 AI 助手，如 Alt Theory 或 Codex）的对话轨迹，在段落、图面或单条消息上标记值得留意的地方。每处标记会变成一条保留原文位置的引文，可以归入编码、标为代表案例（Key Cases，某个编码的典型或边界例子），并配上指回原文位置的分析备忘录（Memo）。需要协助解读或起草时，可以接入本机 Coding Agent：它读得到你已经记录的编码、引文与 Memo，给出的建议能沿着你的判断方向，并指回具体证据。

Alt Review 把项目保存为普通的本地文件：YAML、JSON、JSONL 与 Markdown。批注与原始文档分开存放。编码本与项目还可以通过质性分析软件通用的 REFI-QDA 标准（`.qdc` 编码本与 `.qdpx` 项目包）与其他工具互通，也能把项目或编码筛选结果导出为单个离线 HTML 文件。

![Alt Review PDF 阅读与编码工作台](docs/assets/readme/workbench-pdf-review.png)

## 为什么使用 Alt Review

Alt Review 围绕细粒度审阅与质性分析中反复出现的几处卡点设计：

- **审阅笔记被困在单篇文件里。** Word 批注、PDF 高亮与阅读笔记各自留在单个文件内。Alt Review 让你把多份文档中的批注汇集到同一套编码本，并排对照，并让每条解读都能点回对应的引文。
- **大型质性分析软件不适合高频日常审阅。** 改一篇学位论文、批一批学生作业或过一轮文献筛选，往往不值得打开带封闭项目数据库的庞大 QDA 程序。Alt Review 是轻量桌面应用，项目文件开放可读，同时覆盖编码、Memo、快照与 REFI-QDA 互通。
- **原始文档修订或 PDF 重新提取文字时容易丢掉批注。** 原始文档更新，或旧版 PDF 按正确顺序重新提取文字（例如修正双栏页面的阅读顺序）时，可以把批注迁移到新版本，旧版本保持完整。迁移或恢复前会先保存安全快照，操作失误时能够回滚。
- **通用聊天容易脱离具体材料。** 把整篇文档丢进聊天框，建议很容易丢掉具体段落与审阅者自己的分类标准。Alt Review 把带原文锚点的引文，以及你已写下的编码与 Memo 提供给本机 Agent；它的建议会先进入待审列表（Staging），等你批准、改派到其他编码或忽略后才生效。

## 核心能力

### 阅读与批注

- **PDF 原页视图与重排视图。** PDF 在离线原页视图中打开，带章节大纲，并可切换到重排视图：正文随窗口宽度自动换行，去掉重复页眉页脚。两种视图里划选文字都记在同一份来源上，点击 Memo 或引文会跳回阅读器中的对应位置。
- **图面、表格与扫描页。** 按住 `Alt`（macOS 上为 `Option`）拖拽或使用框选工具，可以在 PDF 页面上框出矩形区域。区域可复制为图片、连同出处一起复制、另存为 PNG；页面有文字层时还可复制区域内文字。没有文字层的扫描页同样支持区域批注。
- **文档与本机对话。** 可导入 PDF、DOCX、Markdown、TXT（UTF-8 或带 BOM 标记的 UTF-16）与 JSONL 文件，也可导入 Alt Theory、Codex、Antigravity、ZCode 的本机对话。支持跨来源搜索、检查原始文件或对话是否已更新，并可选择保留一份去重的原始副本，与提取后的内容一并存放。
- **批注与修订。** 同一段文字（引文）可以挂多条独立批注，引文也可以拆分并保留既有编码记录。来源发生变化时，可以建立新版本并迁移已有批注；旧版 PDF 可以按正确顺序重新提取文字（例如修正双栏页面的阅读顺序），提取前自动保存回滚快照。移除的来源会进入回收站，可随时恢复；若仍有 Memo 指向它，会给出提示。

### 编码、案例与 Memo

- **层次化编码本。** 编码按层级组织，可设颜色，并有附在编码上的简短 Code Memo（工作笔记）。拖动即可把编码嵌套到另一个编码下，或替换已有高亮上的编码；合并编码前可实时预览，合并之后仍可撤销。编码整理台额外提供自由画布与多选对照布局，用于归组和合并编码。
- **代表案例与分析总表。** 每个编码可以保存典型、非典型与容易误判的边界例子，作为代表案例（Key Cases）。分析总表把跨来源的已标注片段集中到片段表、按来源视图与单编码聚焦视图，筛选与批量修改可以整批撤销。
- **分析 Memo。** 可以为单条引文、编码或独立 Memo 写笔记。Memo 是 Markdown 文件，可链接回所讨论的引文；来源进入回收站或被移除后，链接状态仍会显示；Memo 工作区同时支持所见即所得编辑与 Markdown 源码编辑。
- **阅读轮次与快照。** 你可以给每轮阅读命名，记录哪些材料已看过、暂缓或跳过，不影响编码状态。快照保存批注、Memo 与代表案例，可对比不同版本、恢复旧状态，或把其中部分条目复制到另一个项目；恢复和导入前都会自动备份。

![编码整理台画布](docs/assets/readme/code-tree-and-sheet.png)

### 本机 Agent 与命令行

- **Agent 侧栏。** 桌面端可在侧栏连接本机 Alt Theory 与 Codex 对话，把选中的来源、单条消息或引文作为证据附在消息里。对话历史与模型访问仍由对应 Agent 按其设置和审批机制处理；Agent 可以调用 Alt Review 命令行读取材料并提出修改。
- **Staging 待审。** 编码建议与其他 Agent 提案会先进入 Staging 待审列表，不会直接改动记录。你可以批准、改派到其他编码、忽略，或撤回一次决定；未经确认，原有的人工编码保持不变。
- **CLI 与 Agent Skill。** 打包后的桌面应用内置终端可用的 `alt-review` 命令，以及一份 Agent Skill：它是一份随应用打包的说明文件，教 Coding Agent（能读写本地文件并执行命令的 AI 助手，如 Codex 或 Claude Code）在项目里使用这条命令行。左下角 `•••` 菜单中的「本机 CLI 与 Agent Skill」可查看安装状态，并安装或更新这两项。命令包装器安装在 `~/.local/bin`（Windows 为 `%USERPROFILE%\.local\bin`）；Skill 安装在 `~/.agents/skills/alt-review` 以及本机已经存在的 Claude Code、Codex、Gemini CLI 技能目录。如果某个技能目录本身是指向其他位置的链接，它会保持原样，不会被覆盖；移动应用文件夹后，下次启动会自动更新记录的 CLI 路径。
- **可脚本化接口。** 同一份项目数据可通过输出 JSON 的 CLI 命令访问，覆盖导入、阅读、批注、批量批注、Staging、快照、搜索、更新检查与导出；也可通过本地 HTTP API 访问，供工作台与 Agent 桥接使用。命令与路由见 [packages/cli/README.md](packages/cli/README.md)。

### 互通与导出

- **REFI-QDA 互通。** 编码本可按 REFI-QDA `.qdc` 格式导入与导出，导入前可先做试运行预览，并基于标识符去重。项目可导出为 REFI-QDA `.qdpx` 项目包，其中包括框选的 PDF 区域。
- **离线 HTML 导出。** 可把整个项目或某个编码筛选结果导出为单个自包含 HTML 文件，带编码与来源筛选、引文与 Memo 互跳，以及可折叠的 Agent 思考与工具调用块。该文件直接在浏览器打开，不需要服务器或联网。

![跨来源分析总表](docs/assets/readme/organize-and-memo.png)

## 适用范围与边界

Alt Review 围绕作者与合作者能够直接验证的工作构建：社会科学中的质性研究与数据分析、精读与文献综述、论文与草稿评阅、教学与作业反馈，以及复盘本机 AI 助手对话以整理失败模式或评测材料。在具体材料上做标记，再沉淀出一套稳定的诊断编码，这种模式在其他需要细致复核的领域同样存在，底层方法也可能适用。Alt Review 不宣称对尚未验证的领域或工作流提供开箱即用的支持。图面审阅适用于 PDF 材料，框选的区域可另存为 PNG 图片；暂不支持直接导入 PNG 图片、原生 CAD 文件或三维模型。

## 与 Alt Theory 的关系

Alt Review 与 [Alt Theory](https://github.com/syuan-research/alt-theory) 互为补充。Alt Theory 是面向研究探索、讨论与执行的桌面 AI 工作台；Alt Review 更贴近具体材料：标出精确的段落、区域或消息，把观察归入编码与案例，并让解读始终连着背后的证据。本机的 Alt Theory 对话可以直接导入 Alt Review，桌面侧栏也可以边做项目边连接 Alt Theory（以及 Codex）。

## 下载与启动

Alt Review 是面向 Windows x64 与 macOS Apple Silicon 的免费桌面软件，使用打包应用不需要安装 Node.js 或 npm。

| 平台 | 状态 |
|---|---|
| Windows x64 | **[下载最新版本](https://github.com/syuan-research/alt-review/releases)** |
| macOS Apple Silicon | **[下载最新版本](https://github.com/syuan-research/alt-review/releases)** |
| Linux、Intel Mac 与其他架构 | 当前暂不支持 |

本版本的更新说明见 [CHANGELOG.zh-Hans.md](CHANGELOG.zh-Hans.md)。

### Windows x64

1. 从 [GitHub 发布页](https://github.com/syuan-research/alt-review/releases) 下载 `AltReview-0.4.0-win.zip`。
2. 完整解压出 `AltReview` 文件夹。这是解压后可直接运行的文件夹，不是安装程序；若解压失败，请解压到路径更短的文件夹，例如 `D:\Apps\AltReview`（Windows 有最大路径长度上限）。
3. 运行 `Alt Review.exe`。

当前版本尚未进行代码签名。若 Windows SmartScreen 弹出未知应用警告，请确认文件来自本仓库发布页（SHA-256 记录在 `BUILD-INFO-win.txt`），再选择「更多信息 → 仍要运行」。终端与 Agent 可直接使用 `Alt Review.exe` 旁边的 `alt-review.cmd`；应用左下角 `•••` 菜单可以安装 Agent Skill。

### macOS（Apple Silicon）

1. 从 [GitHub 发布页](https://github.com/syuan-research/alt-review/releases) 下载 `AltReview-0.4.0-mac.zip`。
2. 在「下载」中完整解压 `AltReview` 文件夹；里面包含 `Alt Review.app` 与 `Fix-Open.command`。
3. 右键点击 `Fix-Open.command`，选择「打开」，再确认一次「打开」。
4. 打开 `Alt Review.app`。若 macOS 仍然拦截，请前往「系统设置 → 隐私与安全性 → 仍要打开」，完成验证后确认「打开」。需要时可移至「应用程序」。

也可以在终端运行 `xattr -dr com.apple.quarantine "$HOME/Downloads/AltReview/Alt Review.app"`（路径不同时请替换）。以上方法仅适用于从本仓库发布页下载的 ZIP。仅支持 Apple Silicon。ZIP 的 SHA-256 记录在 `BUILD-INFO-mac.txt`。

后续升级时，先关闭 Alt Review，把新版本解压到新文件夹再启动即可。项目与设置保存在应用文件夹之外，升级不会覆盖原有数据。

## 路线图

以下方向仅作规划参考，不代表发布时间或交付承诺：

- 多模态音视频时间轴，用于 Think-Aloud、眼动及其他过程记录的审阅，并结合视觉语言模型（VLM）辅助分析。
- 在 Alt Theory 与 Alt Review 之间直接传送收藏（书签）与批注。
- 支持导入 REFI-QDA `.qdpx` 项目包与 HTML 文件，并支持批量导出摘录。
- 进一步打磨桌面端界面，并支持将左侧双栏停靠合并为一个面板。

## 本地数据与隐私

项目默认保存在 `~/.alt-review/data`。也可以通过 `--data-dir`、环境变量 `ALT_REVIEW_DATA_DIR` 或 `alt-review config set data-dir <path>` 指定其他数据目录。项目内的编码、引文、编码记录、Memo、快照、阅读轮次与设置都以可读的 YAML、JSON、JSONL 与 Markdown 文件保存。搜索索引是保存在本机的 SQLite 缓存，可以重建。原始文档在导入时不会被改写，批注保存在独立文件中。阅读、批注与导出均可离线使用。通过侧栏与 Alt Theory 或 Codex 对话时，对话与模型访问由对应 Agent 按其设置和权限处理。

## 从源代码构建

面向希望检查代码或自行打包桌面应用的开发者（需要 Node.js 22.15 或更高版本与 pnpm）：

```bash
git clone https://github.com/syuan-research/alt-review.git
cd alt-review
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm desktop
```

也可以直接运行 CLI：`node packages/cli/dist/main.js --help`；启动本地 Web 服务：`node packages/cli/dist/main.js serve`。Windows 上可用 `pnpm build:desktop:win` 生成 Windows 压缩包，macOS 上可用 `pnpm build:desktop:mac` 生成 macOS 压缩包；两者都会在 `dist/` 下写出压缩包和 `BUILD-INFO-*.txt`。已实现架构、命令参考与本地 API 见 [development/architecture/README.md](development/architecture/README.md) 与 [packages/cli/README.md](packages/cli/README.md)。

## 仓库结构

- `packages/core/`：项目文件、编码本、引文、Memo、快照、REFI-QDA 与导出逻辑。
- `packages/adapters/`：文档以及本机 Alt Theory、Codex、Antigravity、ZCode 对话的导入。
- `packages/cli/`：命令行界面、本地 HTTP 服务与本机 Agent 桥接。
- `packages/web/`：中英文界面的 React 工作台。
- `packages/desktop/`：Electron 外壳、CLI 包装器与 Agent Skill 安装。
- `skills/alt-review/`：供本机 Coding Agent 使用的 Agent Skill。
- `scripts/release/`：随发布压缩包分发的安装指南与 `Fix-Open.command`。
- `development/architecture/`：已实现架构与行为约定。

## 许可协议

Alt Review 采用 Apache License 2.0 发布。详见 [LICENSE](LICENSE)。
