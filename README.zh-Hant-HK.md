# Alt Review

[![Release](https://img.shields.io/github/v/release/syuan-research/alt-review?include_prereleases&label=Release)](https://github.com/syuan-research/alt-review/releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-59636e)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-59636e?logo=windows11&logoColor=white)](https://github.com/syuan-research/alt-review/releases)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-59636e?logo=apple&logoColor=white)](https://github.com/syuan-research/alt-review/releases)

[English](README.md) · [简体中文](README.zh-Hans.md) · **繁體中文（香港）**

**Alt Review 是一款免費開源（Apache-2.0）的本地細粒度審閱與質性數據分析（QDA）工作台，專為研究人員與教育工作者而設。**

你可以對着論文草稿、文獻、一組材料，或本機 Coding Agent（能讀寫本地檔案並執行指令的 AI 助手，如 Alt Theory 或 Codex）的對話軌跡，在段落、圖面或單則訊息上標記值得留意的地方。每處標記會成為一條保留原文位置的引文，可以歸入編碼、標為代表案例（Key Cases，某個編碼的典型或邊界例子），並配上指回原文位置的分析備忘錄（Memo）。需要協助解讀或起草時，可連接本機 Coding Agent：它能讀取你已記錄的編碼、引文與 Memo，提出的建議能沿着你的判斷方向展開，並指回具體證據。

Alt Review 將項目儲存為普通的本機檔案：YAML、JSON、JSONL 與 Markdown。批註與原始檔案分開存放。編碼本與項目亦可透過質性分析軟件通用的 REFI-QDA 標準（`.qdc` 編碼本與 `.qdpx` 項目包）與其他工具互通，並可把項目或編碼篩選結果匯出為單個離線 HTML 檔案。

![Alt Review PDF 閱讀與編碼工作台](docs/assets/readme/workbench-pdf-review.png)

## 為何使用 Alt Review

Alt Review 圍繞細粒度審閱與質性分析中反覆出現的幾處瓶頸而設計：

- **審閱筆記被困在單一檔案裡。** Word 批註、PDF 標示與閱讀筆記各自留在單個檔案內。Alt Review 讓你把多份檔案的批註彙集到同一套編碼本，並排對照，並讓每條解讀都能點回對應的引文。
- **大型質性分析軟件不適合高頻日常審閱。** 修改一篇學位論文、批改一批學生作業或過一輪文獻篩選，往往不值得開啟帶封閉項目資料庫的龐大 QDA 程式。Alt Review 是輕量桌面應用程式，項目檔案開放可讀，同時涵蓋編碼、Memo、快照與 REFI-QDA 互通。
- **原始檔案修訂或 PDF 重新擷取文字時容易丟失批註。** 原始檔案更新，或舊版 PDF 按正確順序重新擷取文字（例如修正雙欄頁面的閱讀順序）時，可把批註遷移到新版本，舊版本保持完整。遷移或恢復前會先儲存安全快照，操作失誤時可以回滾。
- **一般聊天容易脫離具體材料。** 把整份檔案貼進聊天框，建議很容易失去具體段落與審閱者自己的分類標準。Alt Review 把帶原文錨點的引文，以及你已寫下的編碼與 Memo 提供給本機 Agent；它的建議會先進入待審清單（Staging），等你批准、改派到其他編碼或忽略後才生效。

## 核心能力

### 閱讀與批註

- **PDF 原頁檢視與重排檢視。** PDF 在離線原頁檢視中開啟，附章節大綱，並可切換到重排檢視：正文隨視窗寬度自動換行，去掉重複的頁首與頁尾。兩種檢視中劃選文字都記在同一份來源上，點擊 Memo 或引文會跳回閱讀器中的對應位置。
- **圖面、表格與掃描頁。** 按住 `Alt`（macOS 上為 `Option`）拖放或使用框選工具，可以在 PDF 頁面上框出矩形區域。區域可複製為圖片、連同出處一起複製、另存為 PNG；頁面有文字層時還可複製區域內文字。沒有文字層的掃描頁同樣支援區域批註。
- **檔案與本機對話。** 可匯入 PDF、DOCX、Markdown、TXT（UTF-8 或帶 BOM 標記的 UTF-16）與 JSONL 檔案，亦可匯入 Alt Theory、Codex、Antigravity、ZCode 的本機對話。支援跨來源搜尋、檢查原始檔案或對話是否已更新，並可選擇保留一份去重的原始副本，與擷取後的內容一併存放。
- **批註與修訂。** 同一段文字（引文）可以掛上多條獨立批註，引文亦可拆分並保留既有編碼記錄。來源發生變化時，可以建立新版本並遷移已有批註；舊版 PDF 可以按正確順序重新擷取文字（例如修正雙欄頁面的閱讀順序），擷取前自動儲存回滾快照。移除的來源會進入回收站，可隨時恢復；若仍有 Memo 指向它，會給出提示。

### 編碼、案例與 Memo

- **階層式編碼本。** 編碼按層級組織，可設顏色，並有附在編碼上的簡短 Code Memo（工作筆記）。拖放即可把編碼嵌套到另一個編碼下，或替換現有標示上的編碼；合併編碼前可即時預覽，合併之後仍可復原。編碼整理台額外提供自由畫布與多選對照版面，用於歸組和合併編碼。
- **代表案例與分析總表。** 每個編碼可以儲存典型、非典型與容易誤判的邊界例子，作為代表案例（Key Cases）。分析總表把跨來源的已標註片段集中到片段表、按來源檢視與單一編碼聚焦檢視，篩選與批量修改可以整批復原。
- **分析 Memo。** 可以為單條引文、編碼或獨立 Memo 寫筆記。Memo 是 Markdown 檔案，可連結回所討論的引文；來源進入回收站或被移除後，連結狀態仍會顯示；Memo 工作區同時支援所見即所得編輯與 Markdown 原始碼編輯。
- **閱讀輪次與快照。** 你可以為每輪閱讀命名，記錄哪些材料已看、暫緩或跳過，不影響編碼狀態。快照儲存批註、Memo 與代表案例，可對比不同版本、恢復舊狀態，或把其中部分條目複製到另一個項目；恢復和匯入前都會自動備份。

![編碼整理台畫布](docs/assets/readme/code-tree-and-sheet.png)

### 本機 Agent 與指令列

- **Agent 側欄。** 桌面端可在側欄連接本機 Alt Theory 與 Codex 對話，把選中的來源、單則訊息或引文作為證據附在訊息裡。對話歷史與模型存取仍由對應 Agent 按其設定和審批機制處理；Agent 可以呼叫 Alt Review 指令列讀取材料並提出修改。
- **Staging 待審。** 編碼建議與其他 Agent 提案會先進入 Staging 待審清單，不會直接改動記錄。你可以批准、改派到其他編碼、忽略，或撤回一次決定；未經確認，既有的人工編碼保持不變。
- **CLI 與 Agent Skill。** 打包後的桌面應用程式內置終端可用的 `alt-review` 指令，以及一份 Agent Skill：它是一份隨應用程式打包的說明檔案，教 Coding Agent（能讀寫本地檔案並執行指令的 AI 助手，如 Codex 或 Claude Code）在項目裡使用這條指令列。左下角 `•••` 選單中的「本機 CLI 與 Agent Skill」可查看安裝狀態，並安裝或更新這兩項。指令包裝器安裝在 `~/.local/bin`（Windows 為 `%USERPROFILE%\.local\bin`）；Skill 安裝在 `~/.agents/skills/alt-review` 以及本機已經存在的 Claude Code、Codex、Gemini CLI 技能資料夾。如果某個技能資料夾本身是指向其他位置的連結，它會保持原樣，不會被覆蓋；移動應用程式資料夾後，下次啟動會自動更新記錄的 CLI 路徑。
- **可透過程式操作的介面。** 同一份項目數據可透過輸出 JSON 的 CLI 指令存取，涵蓋匯入、閱讀、批註、批量批註、Staging、快照、搜尋、更新檢查與匯出；亦可透過本地 HTTP API 存取，供工作台與 Agent 橋接使用。指令與路由見 [packages/cli/README.md](packages/cli/README.md)。

### 互通與匯出

- **REFI-QDA 互通。** 編碼本可按 REFI-QDA `.qdc` 格式匯入與匯出，匯入前可先做試運行預覽，並根據識別碼去重。項目可匯出為 REFI-QDA `.qdpx` 項目包，其中包括框選的 PDF 區域。
- **離線 HTML 匯出。** 可把整個項目或某個編碼篩選結果匯出為單個自包含 HTML 檔案，帶編碼與來源篩選、引文與 Memo 互相跳轉，以及可摺疊的 Agent 思考與工具呼叫區塊。該檔案直接在瀏覽器開啟，不需要伺服器或聯網。

![跨來源分析總表](docs/assets/readme/organize-and-memo.png)

## 適用範圍與邊界

Alt Review 圍繞作者與合作者能夠直接驗證的工作而構建：社會科學中的質性研究與數據分析、精讀與文獻回顧、論文與草稿評閱、教學與作業回饋，以及回顧本機 AI 助手對話以整理失敗模式或評測材料。在具體材料上做標記，再沉澱出一套穩定的診斷編碼，這種模式在其他需要細緻覆核的領域同樣存在，底層方法亦可能適用。Alt Review 不宣稱對尚未驗證的領域或工作流程提供開箱即用的支援。圖面審閱適用於 PDF 材料，框選的區域可另存為 PNG 圖片；暫不支援直接匯入 PNG 圖片、原生 CAD 檔案或三維模型。

## 與 Alt Theory 的關係

Alt Review 與 [Alt Theory](https://github.com/syuan-research/alt-theory) 相輔相成。Alt Theory 是面向研究探索、討論與執行的桌面 AI 工作台；Alt Review 更貼近具體材料：標出精確的段落、區域或訊息，把觀察歸入編碼與案例，並讓解讀始終連着背後的證據。本機的 Alt Theory 對話可以直接匯入 Alt Review，桌面側欄亦可邊做項目邊連接 Alt Theory（以及 Codex）。

## 下載與啟動

Alt Review 是面向 Windows x64 與 macOS Apple Silicon 的免費桌面軟件，使用打包應用程式毋須安裝 Node.js 或 npm。

| 平台 | 狀態 |
|---|---|
| Windows x64 | **[下載最新版本](https://github.com/syuan-research/alt-review/releases)** |
| macOS Apple Silicon | **[下載最新版本](https://github.com/syuan-research/alt-review/releases)** |
| Linux、Intel Mac 與其他架構 | 目前暫不支援 |

本版本的更新說明見 [CHANGELOG.zh-Hant-HK.md](CHANGELOG.zh-Hant-HK.md)。

### Windows x64

1. 從 [GitHub 發佈頁](https://github.com/syuan-research/alt-review/releases) 下載 `AltReview-0.4.0-win.zip`。
2. 完整解壓縮 `AltReview` 資料夾。這是解壓後可直接運行的資料夾，並非安裝程式；若解壓失敗，請解壓至路徑較短的資料夾，例如 `D:\Apps\AltReview`（Windows 有最大路徑長度上限）。
3. 運行 `Alt Review.exe`。

本應用程式尚未進行程式碼簽署。若 Windows SmartScreen 彈出不明應用程式警告，請確認檔案來自本倉庫發佈頁（SHA-256 記錄在 `BUILD-INFO-win.txt`），再選擇 **更多資訊 → 仍要執行（More info → Run anyway）**。終端機與 Agent 可直接使用 `Alt Review.exe` 旁的 `alt-review.cmd`；亦可在應用程式左下角 `•••` 選單中安裝 Agent Skill。

### macOS（Apple Silicon）

1. 從 [GitHub 發佈頁](https://github.com/syuan-research/alt-review/releases) 下載 `AltReview-0.4.0-mac.zip`。
2. 在「下載」中完整解壓縮 `AltReview` 資料夾；裡面有 `Alt Review.app` 和 `Fix-Open.command`。
3. 右鍵點擊 `Fix-Open.command`，選擇「開啟（Open）」，再確認一次。
4. 開啟 `Alt Review.app`。若 macOS 仍然攔截，請前往「系統設定 → 私隱與保安 → 仍要開啟（Open Anyway）」，驗證身份後確認開啟。需要時再移到「應用程式」。

亦可在終端機運行 `xattr -dr com.apple.quarantine "$HOME/Downloads/AltReview/Alt Review.app"`（路徑不同時請替換）。只對本倉庫發佈頁下載的 ZIP 使用這些方法。只支援 Apple Silicon。SHA-256 見 `BUILD-INFO-mac.txt`。

日後升級時，先關閉 Alt Review，把新版本解壓到新資料夾再啟動即可。項目與設定儲存在應用程式資料夾之外，升級不會覆蓋原有數據。

## 路線圖

以下方向只作規劃參考，不代表發佈時間或交付承諾：

- 多模態音訊與視訊時間軸，用於 Think-Aloud、眼動及其他過程記錄的審閱，並結合視覺語言模型（VLM）輔助分析。
- 在 Alt Theory 與 Alt Review 之間直接傳送收藏（書籤）與批註。
- 支援匯入 REFI-QDA `.qdpx` 項目包與 HTML 檔案，並支援批量匯出摘錄。
- 進一步打磨桌面端介面，並支援將左側雙欄停靠合併為一個面板。

## 本地數據與私隱

項目預設儲存在 `~/.alt-review/data`。亦可透過 `--data-dir`、環境變數 `ALT_REVIEW_DATA_DIR` 或 `alt-review config set data-dir <path>` 指定其他數據目錄。項目內的編碼、引文、編碼記錄、Memo、快照、閱讀輪次與設定都以可讀的 YAML、JSON、JSONL 與 Markdown 檔案儲存。搜尋索引是儲存在本機的 SQLite 快取，可以重建。原始檔案在匯入時不會被改寫，批註儲存在獨立檔案中。閱讀、批註與匯出均可離線使用。透過側欄與 Alt Theory 或 Codex 對話時，對話與模型存取由對應 Agent 按其設定和權限處理。

## 從源代碼建置

面向希望檢查代碼或自行打包桌面應用程式的開發者（需要 Node.js 22.15 或以上版本與 pnpm）：

```bash
git clone https://github.com/syuan-research/alt-review.git
cd alt-review
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm desktop
```

亦可直接運行 CLI：`node packages/cli/dist/main.js --help`；啟動本地 Web 服務：`node packages/cli/dist/main.js serve`。Windows 上可用 `pnpm build:desktop:win` 建立 Windows 壓縮包，macOS 上可用 `pnpm build:desktop:mac` 建立 macOS 壓縮包；兩者都會在 `dist/` 下寫出壓縮包和 `BUILD-INFO-*.txt`。已實作架構、指令參考與本地 API 見 [development/architecture/README.md](development/architecture/README.md) 與 [packages/cli/README.md](packages/cli/README.md)。

## 倉庫結構

- `packages/core/`：項目檔案、編碼本、引文、Memo、快照、REFI-QDA 與匯出邏輯。
- `packages/adapters/`：檔案以及本機 Alt Theory、Codex、Antigravity、ZCode 對話的匯入。
- `packages/cli/`：指令列介面、本地 HTTP 服務與本機 Agent 橋接。
- `packages/web/`：中英文介面的 React 工作台。
- `packages/desktop/`：Electron 外殼、CLI 包裝器與 Agent Skill 安裝。
- `skills/alt-review/`：供本機 Coding Agent 使用的 Agent Skill。
- `scripts/release/`：隨發佈壓縮包分發的安裝指南與 `Fix-Open.command`。
- `development/architecture/`：已實作架構與行為約定。

## 授權條款

Alt Review 採用 Apache License 2.0 發佈。詳見 [LICENSE](LICENSE)。
