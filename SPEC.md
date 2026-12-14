# Input Method Editor — Vibe Coding Specification (V1)

### 1. Product Scope & User Flow

#### User Persona
台灣中英混打重度使用者（工程師、產品經理、研究者），習慣使用標準大千注音鍵盤，日常頻繁在同一句內混合輸入中文與英文術語（例如：`幫我 fix 這個 bug`、`去 git pull 一下`），痛點在於頻繁手動切換輸入法導致打字節奏中斷與誤打亂碼。

#### Happy Path（V1 核心流程）
1. **盲打輸入**：使用者於 Web 互動試打沙盒直接輸入按鍵，無需切換中英文模式。
2. **Layer 1 即時結構過濾（本機，< 1ms）**：每筆按鍵先經大千注音結構規則（聲母＋介音＋韻母＋聲調）與合法音節表判定。若序列明確無法構成合法注音（如 `fix`、`code`），立即鎖定為英文預覽。
3. **Layer 1.5 個人記憶快取（本機，< 0.1ms）**：檢查使用者是否曾對相同 `rawKeys` 按 `Tab` 修正過語系偏好（如曾將 `ai ` 修正為英文）。若命中高信心個人偏好，直接優先套用並略過不必要的雲端呼叫。
4. **Layer 2 混合權重辨識（本機詞頻＋雲端 LLM）**：當按鍵序列同時為合法注音與合法英文單字/前綴（發生碰撞，如 `i `、`ai `、`ru `、`wu `）且未由個人快取直接決定時，先以本機詞頻即時顯示預設結果，並非同步呼叫雲端 LLM 結合前文上下文計算中/英文權重分更新排序。
5. **組字與選字送出**：中文模式顯示即時注音組字與候選字詞列（數字鍵選字、方向鍵移動），按 `Space`（一聲或確認）或 `Enter` 送出至編輯區；英文模式按 `Space` 或 `Enter` 直接送出並保留空白。
6. **一鍵反悔修正與自動學習**：若系統誤判中/英文，使用者按下 `Tab`（反悔鍵）即可立即將「當前組字區」或「剛送出的最後一個詞」在中文與英文間無損切換，同時自動寫入 Layer 1.5 個人記憶快取。

#### Out-of-Scope（V1 明確不做，列入 V2 演進路線）
- 作業系統原生輸入法外殼（Windows TSF / macOS InputMethodKit / Linux Fcitx5 / IBus）。
- **V2 Ghost Text 灰字下詞預測**：非同步語意補全與 `Tab` 接受補全（V1 僅在資料結構預留 `ghostText` 欄位）。
- **V2 雙軌同步解碼（Dual-Path Lattice / N-gram）**：整句不選字連續盲打時，同時展開中文組句路徑與英文斷詞路徑並比較整句機率（V1 先專注單詞級即時中英辨識）。
- 非大千鍵盤排列（倚天、許氏、拼音）與多端帳號/個人詞庫雲端同步。
- 本機地端 LLM 推論引擎（V1 語意層統一透過雲端 LLM API）。

---

### 2. Architecture & Data Contracts

#### 專案目錄樹（Directory Tree）
```text
Input_Method_Editor/
├── SPEC.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── .env.example                       # LLM_API_KEY, LLM_BASE_URL, LLM_MODEL
├── data/
│   ├── valid-bopomofo-syllables.json  # 合法含調/不含調注音音節表
│   ├── zh-dictionary.json             # 基礎注音→中文詞庫與詞頻
│   └── en-dictionary.json             # 基礎常用英文詞頻表
├── src/
│   ├── core/                          # 純 TypeScript 核心引擎（零 DOM 依賴，未來可直接移植 OS 外殼）
│   │   ├── types.ts                   # 核心型別與 Data Contracts
│   │   ├── keymap.ts                  # 大千鍵盤按鍵對照與聲/介/韻/調分類
│   │   ├── validator.ts               # Layer 1：注音結構狀態機與合法音節切分
│   │   ├── user-cache.ts              # Layer 1.5：個人 Tab 修正記憶快取（可注入 StorageAdapter）
│   │   ├── dictionary.ts              # 本機中/英詞典查詢與基礎詞頻計算
│   │   ├── scorer.ts                  # Layer 2：本機權重＋雲端 LLM 語意打分介面
│   │   └── engine.ts                  # IMEStateMachine：按鍵處理、組字緩衝、反悔切換
│   ├── server/                        # 輕量 API Proxy（保護雲端 LLM 金鑰與逾時控制）
│   │   └── llm-proxy.ts               # POST /api/disambiguate
│   └── web/                           # 互動式試打沙盒前端（React + Vite）
│       ├── App.tsx
│       ├── components/
│       │   ├── EditorCanvas.tsx       # 編輯區＋即時組字預覽（Preedit）
│       │   ├── CandidateBar.tsx       # 候選字詞列＋目前判定語系標籤
│       │   └── DebugInspector.tsx     # 即時顯示 Layer 1 / 1.5 / 2 判定過程、分數與延遲
│       └── services/
│           ├── llmClient.ts           # 呼叫 /api/disambiguate 並處理 Abort/Timeout
│           └── localStorageAdapter.ts # 瀏覽器 localStorage 實作 StorageAdapter
└── tests/
    ├── validator.test.ts              # 注音結構規則與非法序列單元測試
    ├── user-cache.test.ts             # Layer 1.5 記憶寫入、權重累加與清空測試
    ├── engine.test.ts                 # 混打流程、Backspace、Tab 反悔切換測試
    └── collisions.test.ts             # 高頻中英碰撞案例集驗證
```

#### 核心元件拆分
- **`DaChenKeyMap` (`keymap.ts`)**：維護實體鍵位至注音符號（21 聲母、3 介音、13 韻母、5 聲調）的靜態對照。
- **`BopomofoValidator` (`validator.ts`)**：Layer 1 決定性過濾器，判定任意按鍵流屬於 `VALID_COMPLETE`、`VALID_PREFIX` 或 `INVALID_BOPOMOFO`（不做「見 `3/4/6/7` 硬判中文」捷徑，保留含數字英文代號的辨識空間）。
- **`UserAdaptiveCache` (`user-cache.ts`)**：Layer 1.5 個人記憶層，透過可注入的 `StorageAdapter` 持久化記錄使用者按 `Tab` 修正的語系偏好，提供 0ms 個人化加權並減少雲端 API 呼叫。
- **`LocalDictionary` (`dictionary.ts`)**：本機注音→中文候選字詞典與英文常見詞頻表查詢（< 0.05ms），負責即時候選字、過濾假碰撞與斷網保底。
- **`HybridScorer` (`scorer.ts`)**：Layer 2 評分器，綜合本機詞頻、個人快取加權與雲端 LLM 語意分數計算 `zhScore` 與 `enScore`，內建嚴格逾時降級機制。
- **`IMEStateMachine` (`engine.ts`)**：封裝完整輸入法生命週期，對外僅暴露 `processKey(input)` 與 `applyAsyncScore(result)`，完全與 UI 解耦。
- **`LLMProxy` (`llm-proxy.ts`)**：Node/Vite Middleware 端點，負責轉發雲端 LLM API 請求（支援 OpenAI-compatible 介面）、快取與 300ms 逾時保護。

#### 核心資料結構（Data Contracts）
```ts
export type InputLanguage = 'zh' | 'en';

export type StructureStatus =
  | 'INVALID_BOPOMOFO' // 明確違反注音結構，必為英文
  | 'VALID_PREFIX'     // 尚未結尾，但可繼續組成合法注音
  | 'VALID_COMPLETE';  // 已構成合法完整注音音節（含聲調）

export interface BopomofoSyllable {
  initial?: string;    // 聲母 (ㄅ~ㄙ)
  medial?: string;     // 介音 (ㄧ, ㄨ, ㄩ)
  final?: string;      // 韻母 (ㄚ~ㄦ)
  tone?: '1' | '2' | '3' | '4' | '5'; // 空白/6/3/4/7
  rawKeys: string;
}

export interface StructureCheckResult {
  status: StructureStatus;
  syllables: BopomofoSyllable[];
  isAmbiguousWithEnglish: boolean; // 同時命中英文詞典或合法英文前綴
  latencyMs: number;
}

export interface UserCacheEntry {
  rawKeys: string;
  preferred: InputLanguage;
  zhCount: number;     // 使用者修正為中文的累積次數
  enCount: number;     // 使用者修正為英文的累積次數
  updatedAt: number;
}

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LanguageScore {
  zhScore: number;     // 0.0 ~ 1.0
  enScore: number;     // 0.0 ~ 1.0
  recommended: InputLanguage;
  source:
    | 'rule_only'
    | 'user_cache'
    | 'local_heuristic'
    | 'cloud_llm'
    | 'fallback_timeout';
  latencyMs: number;
}

export interface CandidateItem {
  text: string;
  bopomofo?: string;
  language: InputLanguage;
  score: number;
}

export interface CommittedToken {
  rawKeys: string;
  outputText: string;
  language: InputLanguage;
  startIndex: number;
  endIndex: number;
}

export interface IMEState {
  committedText: string;           // 已送出至編輯區的完整文字
  lastCommittedToken?: CommittedToken; // 供送出後立即按 Tab 反悔切換
  rawBuffer: string;               // 當前未送出的原始按鍵緩衝
  activeLanguage: InputLanguage;   // 當前判定語系
  isLanguageLockedByUser: boolean; // 使用者手動按 Tab 反悔後鎖定，直到送出
  structureCheck: StructureCheckResult | null;
  languageScore: LanguageScore | null;
  preeditText: string;             // 游標處顯示的即時組字文字
  candidates: CandidateItem[];
  selectedCandidateIndex: number;
  ghostText?: string;              // V2 預留欄位（V1 固定為 undefined）
}

export interface DisambiguationRequest {
  contextBefore: string;           // 游標前最多 50 字上下文
  rawKeys: string;                 // 當前碰撞按鍵緩衝
  zhCandidates: string[];          // Top-3 中文候選詞
  enCandidate: string;             // 對應英文候選字串
}

export interface DisambiguationResponse {
  recommended: InputLanguage;
  zhScore: number;
  enScore: number;
  reason?: string;
}
```

---

### 3. Feature Specifications & Edge Cases

#### 3.1 Layer 1：大千注音結構驗證器（`validator.ts`）
- **輸入**：`rawBuffer: string`（ASCII 按鍵序列）。
- **驗證規則**：
  1. 出現大寫字母（`A-Z`）或非大千注音鍵位字元（如 `@`, `_`, `+`）→ 立即回傳 `INVALID_BOPOMOFO`。
  2. 單一音節內部嚴格遵守順序：`[聲母(0..1)] -> [介音(0..1)] -> [韻母(0..1)] -> [聲調(空白/3/4/6/7)]`。
  3. 聲母不可連續出現兩次；同類符號不可重複；`聲母＋介音＋韻母` 組合必須存在於 `valid-bopomofo-syllables.json`（約 400+ 無調合法音節與 1,300+ 含調合法音節）。
  4. 支援多音節切分：遇到聲調鍵（`Space`/`3`/`4`/`6`/`7`）結束當前音節並開啟下一音節。
  5. **不採用聲調鍵強制鎖定中文**：即使出現 `3/4/6/7`，若同時命中常見含數字英文代號（如 `u3`、`j3`、`m3`），仍標記 `isAmbiguousWithEnglish = true` 交由後續層判斷。
- **Edge Cases**：
  - `ju`（`ㄨ`+`ㄧ` 雙介音）→ 非法，立即判為英文。
  - `code`（`ㄏㄌㄎㄍ` 非法組合）→ 打到 `co`（`ㄏㄟ` 合法前綴）時仍為 `VALID_PREFIX`，打到 `d`（`ㄎ` 聲母接在韻母後且前音節無聲調）即判 `INVALID_BOPOMOFO`，畫面即時切換顯示 `cod`。

#### 3.2 Layer 1.5：個人記憶快取（`user-cache.ts`）
- **寫入時機**：當使用者按下 `Tab` 將 `rawKeys` 從系統預設語系切換至目標語系（無論是組字中或送出後反悔），呼叫 `recordCorrection(rawKeys, targetLang)` 更新 `zhCount` 或 `enCount` 並持久化至 `StorageAdapter`。
- **命中與加權邏輯**：
  - 若 `|zhCount - enCount| >= 2`（使用者明確偏好某一語系），直接回傳 `source: 'user_cache'` 並略過雲端 LLM 呼叫（0ms 命中）。
  - 若 `|zhCount - enCount| === 1`，對 Layer 2 本機分數提供 `+0.15` 偏好加權，仍允許上下文強語意覆蓋。
- **管理能力**：DebugInspector 提供檢視與一鍵清除個人記憶快取功能，避免測試期間殘留資料干擾。

#### 3.3 Layer 2：混合權重判斷與雲端 LLM（`scorer.ts` & `llm-proxy.ts`）
- **觸發條件**：僅當 `structureCheck.status !== 'INVALID_BOPOMOFO'`、未由 Layer 1.5 直接命中，**且** `isAmbiguousWithEnglish === true`（例如 `i `、`u `、`ai `、`ru `、`wu `、`ji `、`su `）時觸發。
- **即時與非同步策略**：
  1. **同步階段（< 5ms）**：立即以本機詞典詞頻（中文候選詞頻 vs 英文詞頻）＋個人快取微幅加權＋前一 Token 語系慣性回傳 `local_heuristic` 結果，確保打字零卡頓。
  2. **非同步階段（雲端 LLM）**：對同一 `rawBuffer` 進行 120ms debounce 後發送 `DisambiguationRequest`；若使用者已輸入新鍵、按 `Tab` 鎖定或已送出，透過 `AbortController` 取消過期請求。
- **異常處理與 Fallback**：
  - 雲端 API 逾時（> 300ms）、HTTP 錯誤或未設定 `.env` API Key 時，靜默保留 `local_heuristic` 結果並標記 `source: 'fallback_timeout'`，**絕不阻斷打字或彈出錯誤視窗**。

#### 3.4 一鍵反悔切換（`Tab` Toggle）
- **情境 A（組字中 `rawBuffer.length > 0`）**：
  - 按下 `Tab` 立即反轉 `activeLanguage`（`zh` ↔ `en`），設定 `isLanguageLockedByUser = true`（阻止後續非同步 LLM 回應覆蓋使用者手動選擇），即時重算 `preeditText` 與 `candidates`，並記錄至 Layer 1.5。
- **情境 B（剛送出後 `rawBuffer === ''` 且 `lastCommittedToken` 存在）**：
  - 按下 `Tab` 取出 `lastCommittedToken.rawKeys`，將 `committedText` 中 `[startIndex, endIndex]` 區段無損替換為另一語系的最佳結果（例如誤把 `i ` 送出成 `喔`，按 `Tab` 立刻變成 `i `；或誤把 `su3` 送出成 `su3`，按 `Tab` 立刻變成 `你`），並記錄至 Layer 1.5。
- **重置條件**：一旦使用者移動游標或輸入非 `Tab` 的新按鍵並送出，`lastCommittedToken` 更新為新 Token。

#### 3.5 特殊鍵與邊界案例
- **`Backspace` 狀態回溯**：刪除 `rawBuffer` 最後一碼後重新執行 Layer 1 驗證；若原本因打字錯誤轉為英文（例如想打 `ru` 不小心多打 `n` 變 `run`），按一次 `Backspace` 刪回 `ru` 時須重新恢復注音判別（除非 `isLanguageLockedByUser` 為 true）。
- **數字鍵衝突（`3/4/6/7`）**：
  - 當 `activeLanguage === 'zh'` 且當前音節尚未帶聲調時，`3/4/6/7` 視為聲調鍵；當候選列已展開且處於選字狀態（如按 `↓` 進入選字模式）時，`1-9` 視為選字鍵。
  - 當 `activeLanguage === 'en'` 時，`0-9` 直接作為數字字元附加於 `rawBuffer`。
- **`Esc`**：清空 `rawBuffer`、`candidates` 與鎖定狀態，不影響已送出的 `committedText`。

---

### 4. Implementation Tasks for AI Agent

- [x] **Task 1: 專案初始化與基礎資料檔建立**
  - 初始化 Vite + React + TypeScript + Vitest 專案結構，建立 `.env.example`。
  - 建立 `data/valid-bopomofo-syllables.json`、`data/zh-dictionary.json`（涵蓋常用高頻字詞與碰撞測試詞）與 `data/en-dictionary.json`（涵蓋常見高頻英文單字、縮寫與程式術語）。
  - **Verification Criteria**：`npm run build` 與 `npm test` 皆可成功執行，三個 JSON 資料檔皆可正確載入且格式無誤。

- [x] **Task 2: 實作大千鍵盤對照與 Layer 1 注音結構驗證器**
  - 實作 `src/core/types.ts`、`src/core/keymap.ts` 與 `src/core/validator.ts`。
  - 完整驗證「聲母 → 介音 → 韻母 → 聲調」結構與合法音節表查詢，並標記 `isAmbiguousWithEnglish`。
  - **Verification Criteria**：通過 `tests/validator.test.ts`，包含合法注音（如 `su3`、`5j/`、`ji3`）、非法結構（如 `code`、`fix`、`ju`、`qq`）與碰撞案例（`i `、`ai `、`ru `、`wu `、`u3`），單次驗證耗時 < 1ms。

- [x] **Task 3: 實作 Layer 1.5 個人記憶快取、本機詞典查詢與 Layer 2 混合評分器**
  - 實作 `src/core/user-cache.ts`、`src/core/dictionary.ts` 與 `src/core/scorer.ts`（含個人快取命中／加權、本機詞頻＋上下文語系慣性打分，以及可注入的非同步雲端打分介面）。
  - **Verification Criteria**：通過 `tests/user-cache.test.ts` 與 scorer 單元測試，驗證連續兩次 `Tab` 修正後直接命中 `user_cache`（略過雲端呼叫）、無雲端連線時本機打分正常運作、模擬逾時（> 300ms）時自動降級回 `fallback_timeout`。

- [x] **Task 4: 實作核心輸入法狀態機（`IMEStateMachine`）與反悔切換**
  - 實作 `src/core/engine.ts`，支援完整按鍵處理、中英文即時預覽、候選字切換、`Backspace` 狀態回溯、`Esc` 清除，以及組字中與送出後的 `Tab` 一鍵反悔切換（並自動寫入 Layer 1.5）。
  - **Verification Criteria**：通過 `tests/engine.test.ts` 與 `tests/collisions.test.ts`，涵蓋中英混打句子（如 `幫我 fix 這個 bug`）、`Backspace` 回溯恢復注音、組字中按 `Tab` 鎖定語系、送出後按 `Tab` 無損替換上一個詞，以及第二次輸入同碰撞詞時套用個人快取。

- [x] **Task 5: 實作雲端 LLM 語意權重 Proxy 端點**
  - 實作 `src/server/llm-proxy.ts`（整合至 Vite dev server middleware），提供 `POST /api/disambiguate`，讀取 `.env` 設定呼叫 OpenAI-compatible Chat Completions API，回傳嚴格 JSON 格式的 `DisambiguationResponse`。
  - **Verification Criteria**：設定有效 API Key 時回傳合法 JSON 分數；未設定 API Key 或上游逾時時回傳結構化降級回應且不拋出未處理例外。

- [x] **Task 6: 建置 Web 互動式試打沙盒與即時除錯面板**
  - 實作 `src/web/App.tsx`、`EditorCanvas.tsx`、`CandidateBar.tsx`、`DebugInspector.tsx`、`llmClient.ts` 與 `localStorageAdapter.ts`。
  - 編輯區即時顯示 `committedText` 與帶底線的 `preeditText`；候選列顯示語系徽章（中/EN）與 `Tab 反悔` 提示；側邊除錯面板即時呈現 `rawBuffer`、Layer 1 音節拆解、Layer 1.5 個人記憶清單（含一鍵清除按鈕）、Layer 2 中英分數來源與耗時（ms）。
  - **Verification Criteria**：啟動 dev server 後於瀏覽器實測盲打中英混打句子，能即時自動辨識、選字送出、按 `Tab` 一鍵切換並記錄個人偏好，且無 console 錯誤。
