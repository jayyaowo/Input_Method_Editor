export type InputLanguage = 'zh' | 'en';

export type StructureStatus =
  | 'INVALID_BOPOMOFO' // 明確違反注音結構，必為英文
  | 'VALID_PREFIX'     // 尚未結尾，但可繼續組成合法注音
  | 'VALID_COMPLETE';  // 已構成合法完整注音音節（含聲調）

export type ToneNumber = '1' | '2' | '3' | '4' | '5';

export interface BopomofoSyllable {
  initial?: string;    // 聲母 (ㄅ~ㄙ)
  medial?: string;     // 介音 (ㄧ, ㄨ, ㄩ)
  final?: string;      // 韻母 (ㄚ~ㄦ)
  tone?: ToneNumber;   // 空白/6/3/4/7 -> 1/2/3/4/5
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
  /** Exact single/phrase text associated with `bopomofo` for Layer 1.5 homophone memory lookup */
  memoryText?: string;
  /** Number of syllables starting at `editingSyllableIndex` that this candidate replaces */
  spanLength?: number;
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
  committedText: string;               // 已送出至編輯區的完整文字
  /** Cursor insertion offset in committedText (UTF-16 code units, 0..committedText.length) */
  cursorIndex: number;
  /** Selection anchor offset in committedText (equals cursorIndex when no selection) */
  selectionStart: number;
  /** Selection end offset in committedText (equals cursorIndex when no selection) */
  selectionEnd: number;
  lastCommittedToken?: CommittedToken; // 供送出後立即按 Tab 反悔切換
  rawBuffer: string;                   // 當前未送出的原始按鍵緩衝
  activeLanguage: InputLanguage;       // 當前判定語系
  isLanguageLockedByUser: boolean;     // 使用者手動按 Tab 反悔後鎖定，直到送出
  structureCheck: StructureCheckResult | null;
  languageScore: LanguageScore | null;
  preeditText: string;                 // 游標處顯示的即時組字文字
  /** Null when editing the whole phrase normally; 0..N-1 when user presses Left/Right inside Chinese preedit */
  editingSyllableIndex: number | null;
  candidates: CandidateItem[];
  selectedCandidateIndex: number;
  candidatePage: number;
  candidatePageSize: number;
  isSelectingCandidate: boolean;       // 是否處於候選字選字模式（按方向鍵展開）
  ghostText?: string;                  // V2 預留欄位（V1 固定為 undefined）
}

export interface DisambiguationRequest {
  contextBefore: string;               // 游標前最多 50 字上下文
  rawKeys: string;                     // 當前碰撞按鍵緩衝
  zhCandidates: string[];              // Top-3 中文候選詞
  enCandidate: string;                 // 對應英文候選字串
}

export interface DisambiguationResponse {
  recommended: InputLanguage;
  zhScore: number;
  enScore: number;
  reason?: string;
}

export interface ZhDictionaryEntry {
  text: string;
  freq: number;
}
