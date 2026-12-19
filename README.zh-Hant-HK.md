# Alt Review

[![Release](https://img.shields.io/github/v/release/syuan-research/alt-review?include_prereleases&label=Release)](https://github.com/syuan-research/alt-review/releases)
[![License](https://img.shields.io/badge/License-Apache--2.0-59636e)](LICENSE)
[![Windows x64](https://img.shields.io/badge/Windows-x64-59636e?logo=windows11&logoColor=white)](https://github.com/syuan-research/alt-review/releases)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-59636e?logo=apple&logoColor=white)](https://github.com/syuan-research/alt-review/releases)

[English](README.md) · [简体中文](README.zh-Hans.md) · **繁體中文（香港）**

**Alt Review 是一款免費開源（Apache-2.0）的本地桌面工作台，用來把日常閱讀中的批註、評論和個人筆記，沉澱成帶原文錨點的結構化分析與質性編碼（QDA）。**

在研究和教學裡，我們每天都在具體材料上留下大量想法，例如讀文獻時標重點、給同事和學生的稿件寫意見、整理自己的個人筆記，或者回顧本機 AI 助手的對話記錄。這些零散評論背後往往藏着反覆出現的模式，也會反覆用到後續工作裡，但普通筆記工具只停留在單篇檔案，傳統質性分析軟件又過於笨重。Alt Review 支援直接開啟 PDF（含圖表區域）、Word、Markdown、純文字以及本地 AI 助手對話，讓你用輕巧直觀的方式把跨檔案的標記、編碼、代表案例和分析備忘錄（Memo）理成清晰框架，並始終與原文位置相連。

需要進一步梳理或應用這些積累時，可以配合你自己的本地 AI 助手（如 Alt Theory、Codex、Claude Code 等）。它能直接讀取帶原文定位的片段、編碼和筆記，既能幫你從一堆零散批註裡歸納線索，也能沿着你自己建立的框架和尺度繼續評閱新材料，不再給出泛泛的套話。

![Alt Review PDF 閱讀與編碼工作台](docs/assets/readme/workbench-pdf-review.png)

## 適合用在哪些地方

Alt Review 目前圍繞作者和合作者在研究與教學中的真實高頻場景設計：

- **質性研究與數據分析（QDA）**：對訪談稿、田野筆記、文獻和圖文資料做編碼、寫分析 Memo、歸組調整編碼樹，並與現有 QDA 工具互通。
- **文獻精讀與綜述整理**：跨多篇 PDF 標記論點、方法細節與圖表區域，按主題匯集後再寫綜述或理論討論。
- **論文改稿、同行評閱與教學批改**：給同事稿件或學生作業寫具體修改意見，把多份稿件裡反覆出現的共性問題整理成回饋框架。
- **個人筆記梳理**：像整理一手資料一樣，對長期積累的 Markdown 個人筆記做二次編碼和歸類，找出自己思考裡的主線。
- **回顧本機 AI 助手對話**：匯入 Alt Theory、Codex、Antigravity、ZCode 的歷史對話，標記典型失誤或好案例，沉澱成自己的評測維度或寫作規範。

## 為什麼使用 Alt Review

- **日常批註與個人筆記散在各處，很難長成結構化思考。** Word 批註、PDF 螢光標記和個人筆記預設只停留在單個檔案裡，單篇看只是一個個孤立的點。Alt Review 把來自多份文件和筆記的標記匯入同一套框架，讓你把反覆出現的現象並列檢視，看出背後的共同模式，而且每條歸納都能直接點回原始出處。
- **傳統質性分析軟件面向重型研究，日常用起來太複雜。** 許多經典 QDA 軟件追求功能包羅萬有，介面複雜、操作反直覺，不太顧及日常閱讀與寫作的手感。Alt Review 把編碼、代表案例、分析 Memo、快照和自由畫布整理放進輕巧的桌面應用程式裡，兼顧正式質性分析與日常閱讀整理。
- **項目以開放格式本地儲存，不改原件，也能與主流工具互通。** 你的批註和編碼以普通可讀的本地純文字檔案儲存，與原始文件完全分離，不會改寫原檔案。編碼本支援按質性分析通用的 REFI-QDA 標準（`.qdc`）雙向匯入匯出，完整項目可匯出為 `.qdpx`（含 PDF 圖表框選）繼續在 MAXQDA、NVivo、ATLAS.ti、QualCoder 中使用，亦可直接匯出為單個離線 HTML 發給合作者查閱。
- **原檔案改稿或 PDF 重新提取文字後，已有批註不易報廢。** 原始文件有改動，或者舊版 PDF 需要重新按正確順序提取文字（例如修正雙欄文字讀序錯亂）時，Alt Review 可以建立新版本並把原有批註遷移過去，同時保留舊版，並在遷移或恢復前自動建立安全快照。
- **累積了一批零散批註和筆記，AI 可以先幫你理解、歸納並發展框架。** 在分析前期，你往往已經在多份材料裡標了大量片段、記了不少零碎想法。因為每條片段都帶着原文位置，本地 AI 助手可以直接通讀這些已收集的素材，幫你發現共性、對照分歧、總結階段性觀察或提煉候選編碼，省去純靠手工逐條翻找整理的負擔。
- **有了自己的框架和錨點後，AI 的協助才能貼近你的判斷尺度。** 直接把整份文件交給通用 AI 對話，哪怕順帶寫上幾條原則，它也很容易滑向泛泛的刻板評論，判斷尺度與你脫節。在 Alt Review 裡，你先透過編碼、代表案例和 Memo 把自己的判斷標準落在具體原文上，再讓本地 AI 助手基於這套參考協助評閱新材料或起草建議，減少脫離語境的通用套話。

## 核心能力

### 閱讀、框選與材料匯入

- **PDF 原頁與重排檢視**：離線開啟 PDF 並在「原頁」檢視附帶章節大綱，亦可隨時切換到按視窗寬度自動換行的「重排」檢視（自動去掉重複頁眉頁腳）。兩種檢視裡選取文字都記在同一份材料上，點擊任意 Memo 或引文都能跳回對應位置。
- **圖表、表格與掃描頁框選**：按住 `Alt`（macOS 為 `Option`）拖曳或啟用「框選」工具，可在 PDF 頁面上框選任意矩形區域，支援複製為圖片、連同出處一起複製、另存為 PNG，頁面帶文字層時亦可提取框內文字。無文字層的掃描頁同樣支援區域標註。
- **多類型文件與 AI 對話匯入**：支援匯入 PDF、DOCX、Markdown、純文字（UTF-8 / UTF-16）與 JSONL，亦可直接掃描匯入本機 AI 助手（Alt Theory、Codex、Antigravity、ZCode）的歷史對話。支援跨來源全文檢索、檢測原檔案或對話是否更新，並在需要時自動去重儲存原始副本。
- **多條獨立批註與修訂遷移**：同一段文字可以掛多條獨立批註，引文亦可拆分並保留編碼歷史。原檔案更新或 PDF 按正確閱讀順序重提文字時，支援無損遷移批註並自動保留復原快照。

### 編碼、整理與分析

- **階層式編碼本與 Code Memo**：編碼支援多層結構、配色和簡短工作筆記（Code Memo）。拖曳即可調整層級或替換已有標記上的編碼，合併編碼前提供即時預覽，合併後可復原。
- **編碼整理台（自由畫布與並排對照）**：在「編碼整理台」中提供類似 MAXQDA Creative Coding 的自由畫布與多選並排對照版面，適合在編碼變多變亂之後集中歸組、比較和合併編碼。
- **代表案例（Key Cases）與分析總表**：每個編碼都可以收錄典型、非典型和容易誤判的邊界例子作為判斷參照。「分析總表」把跨檔案的已標片段匯集到片段表、按來源檢視與單一編碼聚焦檢視，支援篩選和整批復原的批量修改。
- **分析 Memo、閱讀輪次與版本快照**：支援為單條引文、編碼或整個主題撰寫 Markdown 分析 Memo，正文可直接連結回對應引文，同時提供「所見即所得」和「Markdown 原始碼」編輯模式。你可以為每輪閱讀命名以追蹤進度（不影響既有編碼狀態），並隨時儲存輕量版本快照，用來對比不同階段的編碼變化、恢復舊狀態或挑選條目合入另一個項目。

![編碼整理台畫布](docs/assets/readme/code-tree-and-sheet.png)

### 與本地 AI 助手協作

- **桌面側欄帶着證據對話**：在工作台右側直接連接本機 Alt Theory 或 Codex 對話，可把當前材料、單則訊息或指定引文作為錨定證據附給助手。對話記錄、模型選擇和權限審批仍完全歸你自己的 Agent 管理。
- **協作待審清單（Staging）**：AI 助手提出的編碼建議或代表案例提案會集中顯示在「AI 待審建議」中，你可以逐條或批量採納、改派到其他編碼、忽略或撤回決定，原有人工記錄始終清晰可辨。
- **一鍵設定常用的本機 Agent**：打包桌面版內置配套的 Agent Skill 和本地介面，毋須額外安裝 Node.js。在應用左下角 `•••` 選單開啟「本機 CLI 與 Agent Skill」，即可一鍵把使用說明安裝或更新到 `~/.agents/skills/alt-review` 以及本機已有的 Claude Code、Codex、Gemini CLI 技能資料夾（若目標資料夾是指向別處的符號連結，會原樣跳過不覆蓋；移動應用程式資料夾後下次啟動會自動更新路徑）。

### 開放格式與離線分享

- **REFI-QDA 標準互通**：支援匯入與匯出 `.qdc` 編碼本（匯入前可先預覽變更並按識別碼去重），支援將整個項目匯出為 `.qdpx` 項目包（含 PDF 框選區域）。
- **單檔離線 HTML 匯出**：把整個項目或按編碼篩選後的子集匯出為可離線開啟的單一 HTML 檔案，內置編碼與來源篩選、引文與 Memo 互相跳轉以及可摺疊的 AI 思考與工具區塊，發給合作者離線雙擊就能在瀏覽器裡看。

![跨來源分析總表](docs/assets/readme/organize-and-memo.png)

## 與 Alt Theory 的關係

Alt Review 是 [Alt Theory](https://github.com/syuan-research/alt-theory) 的配套工具。Alt Theory 側重於與 AI 一起探索問題、多方向討論和推進研究執行；Alt Review 側重於貼着具體材料做細粒度標記、把零散評論整理成自己的編碼和案例，並讓解讀始終連着原始證據。本機 Alt Theory 對話可以直接匯入 Alt Review，在 Alt Review 裡也能直接透過側欄呼出 Alt Theory（或 Codex）協作。

## 下載與啟動

Alt Review 免費開源，提供 Windows x64 與 macOS Apple Silicon 桌面版，使用打包版本毋須安裝 Node.js 或 npm。

| 平台 | 狀態 |
|---|---|
| Windows x64 | **[下載最新版本](https://github.com/syuan-research/alt-review/releases)** |
| macOS Apple Silicon | **[下載最新版本](https://github.com/syuan-research/alt-review/releases)** |
| Linux、Intel Mac 與其他架構 | 目前暫不支援 |

當前版本變更記錄見 [CHANGELOG.zh-Hant-HK.md](CHANGELOG.zh-Hant-HK.md)。

### Windows x64

1. 從 [GitHub 發布頁](https://github.com/syuan-research/alt-review/releases) 下載 `AltReview-0.4.0-win.zip`。
2. 完整解壓縮 `AltReview` 資料夾（解壓即用，並非安裝程式；若遇 Windows 路徑過長導致解壓失敗，請解壓至較短路徑，例如 `D:\Apps\AltReview`）。
3. 執行 `Alt Review.exe`。

目前 Beta 尚未進行程式碼簽署。若 Windows SmartScreen 彈出不明應用程式提示，請確認檔案來自本倉庫發布頁（SHA-256 見 `BUILD-INFO-win.txt`），再選擇「更多資訊 → 仍要執行」。終端與 Agent 可直接使用 `Alt Review.exe` 旁的 `alt-review.cmd`，亦可在應用左下角 `•••` 選單安裝 Agent Skill。

### macOS（Apple Silicon）

1. 從 [GitHub 發布頁](https://github.com/syuan-research/alt-review/releases) 下載 `AltReview-0.4.0-mac.zip`。
2. 在「下載」中完整解壓縮 `AltReview` 資料夾，裡面包含 `Alt Review.app` 與 `Fix-Open.command`。
3. 右鍵點擊 `Fix-Open.command`，選擇「開啟」，再確認一次「開啟」。
4. 開啟 `Alt Review.app`。若 macOS 仍然攔截，請前往「系統設定 → 私隱與保安 → 仍要開啟」，驗證後確認「開啟」。需要時可移至「應用程式」。

亦可在終端執行 `xattr -dr com.apple.quarantine "$HOME/Downloads/AltReview/Alt Review.app"`（按實際路徑替換）。以上操作僅用於本倉庫發布頁下載的 ZIP，僅支援 Apple Silicon，SHA-256 見 `BUILD-INFO-mac.txt`。

後續升級時，關閉應用後把新版本解壓到新資料夾啟動即可。項目數據儲存在應用程式資料夾之外，升級不會遺失原有記錄。

## 路線圖

以下僅為方向性規劃，不代表具體排期或交付承諾：

- **多模態過程記錄分析**：支援影音時間軸，用於 Think-Aloud、眼動記錄及其他過程材料的標註與回顧，並結合視覺語言模型（VLM）輔助分析。
- **更多傳統質性分析（QDA）核心能力**：擴展跨編碼共現與交叉矩陣分析、多人協作與編碼者間一致性校驗（Inter-coder Agreement）等進階研究工具。
- **更廣的本地 AI 助手整合與複用**：將內置側欄與低摩擦讀取擴展到更多本地 Agent（如 Claude Code、Gemini CLI 等），串連與 Alt Theory 收藏和批註的雙向協作，並支援把沉澱下來的編碼本與代表案例更順暢地轉化為可複用的評審 Skill 或評測標準。
- **更完整的格式互通與匯出**：支援匯入 REFI-QDA `.qdpx` 項目包與 HTML 檔案，以及按編碼或來源批量匯出摘錄。

## 本地數據與私隱

項目數據預設儲存在 `~/.alt-review/data`（可透過 `--data-dir`、環境變數 `ALT_REVIEW_DATA_DIR` 或 `alt-review config set data-dir <path>` 修改）。編碼、引文、批註、Memo、快照和設定都以普通可讀的本地檔案（YAML、JSON、JSONL、Markdown）存放，搜尋索引是可隨時重建的本地 SQLite 快取。閱讀、標註與匯出完全離線運行；僅當你主動透過側欄連接 Alt Theory 或 Codex 時，對話與模型呼叫由對應 Agent 按其自身設定與權限處理。

## 從原始碼構建與腳本介面

面向開發者、自動化腳本或希望自行打包的使用者（需要 Node.js 22.15+ 與 pnpm）：

```bash
git clone https://github.com/syuan-research/alt-review.git
cd alt-review
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm desktop
```

項目同時提供輸出 JSON 的指令列工具（`alt-review`）與本地 HTTP API，可用於批量匯入、讀取引文、批註、待審提案、快照與匯出，詳見 [packages/cli/README.md](packages/cli/README.md) 與 [development/architecture/README.md](development/architecture/README.md)。本地打包桌面壓縮包可在 Windows 執行 `pnpm build:desktop:win`，或在 macOS 執行 `pnpm build:desktop:mac`。

## 倉庫結構

- `packages/core/`：項目儲存、編碼本、引文、Memo、快照、REFI-QDA 與匯出邏輯。
- `packages/adapters/`：文件及本機 Alt Theory、Codex、Antigravity、ZCode 對話的匯入適配。
- `packages/cli/`：指令列工具、本地 HTTP 服務與本機 Agent 橋接。
- `packages/web/`：中英文 React 工作台介面。
- `packages/desktop/`：Electron 桌面外殼、本地 CLI 包裝器與 Agent Skill 安裝。
- `skills/alt-review/`：供本機 AI 助手使用的配套 Skill。
- `scripts/release/`：隨發布包分發的安裝指南與 `Fix-Open.command`。
- `development/architecture/`：已實現架構與行為約定。

## 許可協議

Alt Review 採用 Apache License 2.0 發布。詳見 [LICENSE](LICENSE)。
