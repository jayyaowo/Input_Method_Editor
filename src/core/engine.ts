import { defaultDictionary, type LocalDictionary } from './dictionary';
import { formatSyllableWithTone } from './keymap';
import { HybridScorer, type CloudDisambiguator } from './scorer';
import type {
  CandidateItem,
  CommittedToken,
  IMEState,
  InputLanguage,
  LanguageScore,
  StorageAdapter,
} from './types';
import { UserAdaptiveCache } from './user-cache';
import { BopomofoValidator, defaultValidator } from './validator';

export interface KeyEventInput {
  key: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export interface ProcessKeyResult {
  state: IMEState;
  consumed: boolean;
  shouldQueryCloud: boolean;
  committedNow?: CommittedToken;
}

export interface IMEEngineOptions {
  validator?: BopomofoValidator;
  dictionary?: LocalDictionary;
  userCache?: UserAdaptiveCache;
  storage?: StorageAdapter;
  cloudDisambiguator?: CloudDisambiguator;
  cloudTimeoutMs?: number;
  candidatePageSize?: number;
}

const DEFAULT_PAGE_SIZE = 9;

/** Backtick (`) prefix punctuation map (standard Taiwan Bopomofo convention) */
export const BACKTICK_PUNCTUATION_MAP: Readonly<Record<string, string>> = {
  ',': '，',
  '.': '。',
  '?': '？',
  '/': '／',
  '!': '！',
  ';': '；',
  ':': '：',
  "'": '、',
  '[': '「',
  ']': '」',
  '{': '『',
  '}': '』',
  '(': '（',
  ')': '）',
  '-': '—',
  '~': '～',
  '`': '`',
};

/** Direct Shift / Ctrl punctuation shortcuts when composing or typing in Chinese context */
export const DIRECT_FULLWIDTH_PUNCTUATION: Readonly<Record<string, string>> = {
  '<': '，',
  '>': '。',
  '?': '？',
  '!': '！',
  ':': '：',
};

export const CTRL_FULLWIDTH_PUNCTUATION: Readonly<Record<string, string>> = {
  ',': '，',
  '.': '。',
  ';': '；',
  '/': '？',
  "'": '、',
  '[': '「',
  ']': '」',
};

export class IMEStateMachine {
  private readonly validator: BopomofoValidator;
  private readonly dictionary: LocalDictionary;
  private readonly userCache: UserAdaptiveCache;
  private readonly scorer: HybridScorer;
  private readonly pageSize: number;
  private state: IMEState;
  private autoCommitStack: CommittedToken[] = [];
  private awaitingBacktickPunctuation = false;
  private pinnedSyllables = new Map<number, { text: string; spanLength: number }>();

  constructor(options?: IMEEngineOptions) {
    this.validator = options?.validator ?? defaultValidator;
    this.dictionary = options?.dictionary ?? defaultDictionary;
    this.userCache = options?.userCache ?? new UserAdaptiveCache(options?.storage);
    this.pageSize = options?.candidatePageSize ?? DEFAULT_PAGE_SIZE;
    this.scorer = new HybridScorer({
      dictionary: this.dictionary,
      userCache: this.userCache,
      cloudDisambiguator: options?.cloudDisambiguator,
      cloudTimeoutMs: options?.cloudTimeoutMs,
    });

    this.state = this.createInitialState();
  }

  public getState(): IMEState {
    return {
      ...this.state,
      candidates: [...this.state.candidates],
    };
  }

  public getUserCache(): UserAdaptiveCache {
    return this.userCache;
  }

  public getScorer(): HybridScorer {
    return this.scorer;
  }

  public resetCommittedText(text = '', cursorIndex?: number): IMEState {
    this.autoCommitStack = [];
    this.awaitingBacktickPunctuation = false;
    this.pinnedSyllables.clear();
    const pos = Math.max(0, Math.min(text.length, cursorIndex ?? text.length));
    this.state = {
      ...this.createInitialState(),
      committedText: text,
      cursorIndex: pos,
      selectionStart: pos,
      selectionEnd: pos,
    };
    return this.getState();
  }

  /**
   * Updates cursor/selection range within `committedText` (used by EditorCanvas for mouse click,
   * drag selection, Ctrl+A, etc.). Commits or clears nothing unless composition is active.
   */
  public setSelection(selectionStart: number, selectionEnd = selectionStart): IMEState {
    const len = this.state.committedText.length;
    const start = Math.max(0, Math.min(len, Math.min(selectionStart, selectionEnd)));
    const end = Math.max(0, Math.min(len, Math.max(selectionStart, selectionEnd)));
    this.state.selectionStart = start;
    this.state.selectionEnd = end;
    this.state.cursorIndex = end;
    // Moving cursor invalidates post-commit Tab undo & auto-commit rollback
    if (this.state.rawBuffer.length === 0) {
      this.state.lastCommittedToken = undefined;
      this.autoCommitStack = [];
    }
    return this.getState();
  }

  /**
   * Inserts pasted/external text directly at the current cursor / selection range.
   * If a composition buffer is active, commits it first before inserting.
   */
  public insertText(text: string): IMEState {
    if (!text) {
      return this.getState();
    }
    if (this.state.rawBuffer.length > 0) {
      this.commitCurrentBuffer({ candidateIndex: this.state.selectedCandidateIndex });
    }
    this.insertAtCursor(text);
    this.state.lastCommittedToken = undefined;
    this.autoCommitStack = [];
    return this.getState();
  }

  /**
   * Navigates candidate pages (+1 next page, -1 previous page).
   */
  public changeCandidatePage(pageDelta: number): ProcessKeyResult {
    const total = this.state.candidates.length;
    if (this.state.rawBuffer.length === 0 || total <= this.pageSize) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    const totalPages = Math.ceil(total / this.pageSize);
    const nextPage = (this.state.candidatePage + pageDelta + totalPages) % totalPages;
    this.state.isSelectingCandidate = true;
    this.state.candidatePage = nextPage;
    this.state.selectedCandidateIndex = nextPage * this.pageSize;
    this.updatePreeditFromSelectedCandidate();

    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  public processKey(input: KeyEventInput): ProcessKeyResult {
    const { key } = input;

    // Standard Taiwan Bopomofo Ctrl + punctuation shortcuts (e.g. Ctrl+, -> ， / Ctrl+. -> 。)
    if (input.ctrlKey && !input.metaKey && !input.altKey && key in CTRL_FULLWIDTH_PUNCTUATION) {
      return this.commitAndAppendPunctuation(CTRL_FULLWIDTH_PUNCTUATION[key]);
    }

    // Support Ctrl/Cmd + A (Select All) when not composing
    if ((input.ctrlKey || input.metaKey) && !input.altKey && key.toLowerCase() === 'a') {
      if (this.state.rawBuffer.length === 0) {
        this.state.selectionStart = 0;
        this.state.selectionEnd = this.state.committedText.length;
        this.state.cursorIndex = this.state.committedText.length;
        return { state: this.getState(), consumed: true, shouldQueryCloud: false };
      }
    }

    // Do not intercept other OS/browser shortcuts (Ctrl+C, Ctrl+V, Cmd+R, etc.)
    if (input.ctrlKey || input.metaKey || input.altKey) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    if (key === 'Escape') {
      return this.handleEscape();
    }

    if (key === 'Backspace') {
      return this.handleBackspace();
    }

    if (key === 'Delete') {
      return this.handleDelete();
    }

    if (key === 'Tab') {
      return this.handleTabToggle();
    }

    if (key === 'Enter') {
      return this.handleEnter();
    }

    if (key === 'PageDown') {
      return this.changeCandidatePage(1);
    }

    if (key === 'PageUp') {
      return this.changeCandidatePage(-1);
    }

    if (key === 'ArrowDown') {
      return this.handleCandidateMove(1);
    }

    if (key === 'ArrowUp') {
      return this.handleCandidateMove(-1);
    }

    if (key === 'ArrowLeft') {
      return this.handleHorizontalArrow(-1, Boolean(input.shiftKey));
    }

    if (key === 'ArrowRight') {
      return this.handleHorizontalArrow(1, Boolean(input.shiftKey));
    }

    if (key === 'Home') {
      return this.handleHomeEnd('home', Boolean(input.shiftKey));
    }

    if (key === 'End') {
      return this.handleHomeEnd('end', Boolean(input.shiftKey));
    }

    if (key === ' ') {
      return this.handleSpace();
    }

    // Backtick (`) fullwidth punctuation prefix mode
    if (this.awaitingBacktickPunctuation && key.length === 1) {
      this.awaitingBacktickPunctuation = false;
      const mapped = BACKTICK_PUNCTUATION_MAP[key];
      if (mapped) {
        this.clearComposition();
        this.insertAtCursor(mapped);
        this.state.lastCommittedToken = undefined;
        return { state: this.getState(), consumed: true, shouldQueryCloud: false };
      }
      this.state.rawBuffer = `\`${key}`;
      const shouldQueryCloud = this.reevaluateBuffer();
      return { state: this.getState(), consumed: true, shouldQueryCloud };
    }

    // Number keys 1-9 select candidate on the current page when actively in candidate selection mode
    if (
      this.state.isSelectingCandidate &&
      this.state.rawBuffer.length > 0 &&
      key >= '1' &&
      key <= '9'
    ) {
      const idx = this.state.candidatePage * this.pageSize + (Number(key) - 1);
      if (idx < this.state.candidates.length) {
        return this.applyCandidateChoice(idx);
      }
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // Printable single character
    if (key.length === 1) {
      return this.handleCharacter(key);
    }

    return { state: this.getState(), consumed: false, shouldQueryCloud: false };
  }

  /**
   * Selects a candidate directly by absolute index in `state.candidates` (e.g., mouse click in CandidateBar).
   */
  public selectCandidate(index: number): ProcessKeyResult {
    if (
      this.state.rawBuffer.length === 0 ||
      index < 0 ||
      index >= this.state.candidates.length
    ) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    if (this.awaitingBacktickPunctuation) {
      const chosen = this.state.candidates[index];
      this.awaitingBacktickPunctuation = false;
      this.clearComposition();
      if (chosen?.bopomofo) {
        this.insertAtCursor(chosen.bopomofo);
        this.state.lastCommittedToken = undefined;
      }
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    this.autoCommitStack = [];
    return this.applyCandidateChoice(index);
  }

  /**
   * Applies an asynchronous Layer 2 cloud LLM score if the buffer has not changed
   * and the user has not manually locked the language via Tab.
   */
  public applyAsyncScore(rawBufferAtRequest: string, score: LanguageScore): IMEState {
    if (
      this.state.rawBuffer.length === 0 ||
      this.state.rawBuffer !== rawBufferAtRequest ||
      this.state.isLanguageLockedByUser
    ) {
      return this.getState();
    }

    this.state.languageScore = score;
    this.state.activeLanguage = score.recommended;
    this.refreshCandidatesAndPreedit();
    return this.getState();
  }

  /**
   * Helper for callers to run async cloud scoring against the current state.
   */
  public async evaluateCloudScore(signal?: AbortSignal): Promise<IMEState> {
    const snapshotBuffer = this.state.rawBuffer;
    const structureCheck = this.state.structureCheck;
    if (!snapshotBuffer || !structureCheck || this.state.isLanguageLockedByUser) {
      return this.getState();
    }

    const contextBefore = this.state.committedText.slice(0, this.state.selectionStart);
    const score = await this.scorer.scoreAsync(
      {
        rawKeys: snapshotBuffer,
        structureCheck,
        previousLanguage: this.state.lastCommittedToken?.language,
        contextBefore,
      },
      signal
    );

    return this.applyAsyncScore(snapshotBuffer, score);
  }

  private createInitialState(): IMEState {
    return {
      committedText: '',
      cursorIndex: 0,
      selectionStart: 0,
      selectionEnd: 0,
      lastCommittedToken: undefined,
      rawBuffer: '',
      activeLanguage: 'zh',
      isLanguageLockedByUser: false,
      structureCheck: null,
      languageScore: null,
      preeditText: '',
      editingSyllableIndex: null,
      candidates: [],
      selectedCandidateIndex: 0,
      candidatePage: 0,
      candidatePageSize: this.pageSize,
      isSelectingCandidate: false,
      ghostText: undefined,
    };
  }

  private clearComposition(): void {
    this.state.rawBuffer = '';
    this.state.isLanguageLockedByUser = false;
    this.state.structureCheck = null;
    this.state.languageScore = null;
    this.state.preeditText = '';
    this.state.editingSyllableIndex = null;
    this.state.candidates = [];
    this.state.selectedCandidateIndex = 0;
    this.state.candidatePage = 0;
    this.state.isSelectingCandidate = false;
    this.pinnedSyllables.clear();
  }

  private insertAtCursor(text: string): { startIndex: number; endIndex: number } {
    const start = this.state.selectionStart;
    const end = this.state.selectionEnd;
    const before = this.state.committedText.slice(0, start);
    const after = this.state.committedText.slice(end);
    this.state.committedText = `${before}${text}${after}`;
    const newCursor = start + text.length;
    this.state.cursorIndex = newCursor;
    this.state.selectionStart = newCursor;
    this.state.selectionEnd = newCursor;
    return { startIndex: start, endIndex: newCursor };
  }

  private applyCandidateChoice(index: number): ProcessKeyResult {
    const chosen = this.state.candidates[index];
    if (!chosen) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    // If user is in per-syllable editing mode (editingSyllableIndex !== null), pin the chosen
    // character/word at `editingSyllableIndex` instead of prematurely committing the whole phrase,
    // and advance `editingSyllableIndex` to the next syllable (or return to whole-phrase view if at end)!
    if (
      this.state.activeLanguage === 'zh' &&
      this.state.editingSyllableIndex !== null &&
      this.state.structureCheck &&
      this.state.structureCheck.syllables.length > 1
    ) {
      const editIdx = this.state.editingSyllableIndex;
      const span = chosen.spanLength ?? 1;

      // Clear any overlapping pins inside [editIdx, editIdx + span)
      for (let k = editIdx; k < editIdx + span; k++) {
        this.pinnedSyllables.delete(k);
      }
      this.pinnedSyllables.set(editIdx, { text: chosen.text, spanLength: span });

      if (chosen.bopomofo) {
        this.userCache.recordZhSelection(chosen.bopomofo, chosen.memoryText ?? chosen.text);
      }

      const nextIdx = editIdx + span;
      if (nextIdx < this.state.structureCheck.syllables.length) {
        this.state.editingSyllableIndex = nextIdx;
        this.state.isSelectingCandidate = true;
      } else {
        // Reached the end of the phrase -> return to full phrase preview ready to press Enter/Space
        this.state.editingSyllableIndex = null;
        this.state.isSelectingCandidate = false;
      }

      this.refreshCandidatesAndPreedit();
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    this.autoCommitStack = [];
    return this.commitCurrentBuffer({ candidateIndex: index, recordZhSelection: true });
  }

  private handleHorizontalArrow(delta: -1 | 1, shiftKey: boolean): ProcessKeyResult {
    // 1. Inside active composition
    if (this.state.rawBuffer.length > 0) {
      const syllables = this.state.structureCheck?.syllables ?? [];

      // Per-syllable cursor movement inside multi-syllable Chinese composition!
      if (
        this.state.activeLanguage === 'zh' &&
        syllables.length > 1 &&
        !this.awaitingBacktickPunctuation
      ) {
        if (this.state.editingSyllableIndex === null) {
          // Left starts from second-to-last (or last if selecting), Right wraps to first syllable
          this.state.editingSyllableIndex =
            delta < 0 ? syllables.length - 1 : 0;
        } else {
          const len = syllables.length;
          this.state.editingSyllableIndex =
            (this.state.editingSyllableIndex + delta + len) % len;
        }
        this.state.isSelectingCandidate = true;
        this.refreshCandidatesAndPreedit();
        return { state: this.getState(), consumed: true, shouldQueryCloud: false };
      }

      // Single-syllable composition: Left/Right navigates candidates
      return this.handleCandidateMove(delta);
    }

    // 2. Empty composition buffer -> move real editor cursor / extend selection!
    const textLen = this.state.committedText.length;
    if (textLen === 0) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    const hasSelection = this.state.selectionStart !== this.state.selectionEnd;
    if (!shiftKey && hasSelection) {
      const collapseTo = delta < 0 ? this.state.selectionStart : this.state.selectionEnd;
      this.setSelection(collapseTo, collapseTo);
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // Step by full Unicode code point (handles surrogate pairs cleanly)
    let nextPos = this.state.cursorIndex;
    if (delta < 0 && nextPos > 0) {
      const prevCode = this.state.committedText.charCodeAt(nextPos - 1);
      nextPos -= prevCode >= 0xdc00 && prevCode <= 0xdfff && nextPos >= 2 ? 2 : 1;
    } else if (delta > 0 && nextPos < textLen) {
      const curCode = this.state.committedText.charCodeAt(nextPos);
      nextPos += curCode >= 0xd800 && curCode <= 0xdbff && nextPos + 1 < textLen ? 2 : 1;
    }

    if (shiftKey) {
      const anchor =
        this.state.cursorIndex === this.state.selectionEnd
          ? this.state.selectionStart
          : this.state.selectionEnd;
      this.state.selectionStart = Math.min(anchor, nextPos);
      this.state.selectionEnd = Math.max(anchor, nextPos);
      this.state.cursorIndex = nextPos;
    } else {
      this.setSelection(nextPos, nextPos);
    }

    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleHomeEnd(which: 'home' | 'end', shiftKey: boolean): ProcessKeyResult {
    if (this.state.rawBuffer.length > 0) {
      const syllables = this.state.structureCheck?.syllables ?? [];
      if (this.state.activeLanguage === 'zh' && syllables.length > 1) {
        this.state.editingSyllableIndex = which === 'home' ? 0 : syllables.length - 1;
        this.state.isSelectingCandidate = true;
        this.refreshCandidatesAndPreedit();
        return { state: this.getState(), consumed: true, shouldQueryCloud: false };
      }
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    const text = this.state.committedText;
    const pos = this.state.cursorIndex;
    let target: number;
    if (which === 'home') {
      const lastNewline = text.lastIndexOf('\n', Math.max(0, pos - 1));
      target = pos === 0 ? 0 : lastNewline === -1 ? 0 : lastNewline + 1;
    } else {
      const nextNewline = text.indexOf('\n', pos);
      target = nextNewline === -1 ? text.length : nextNewline;
    }

    if (shiftKey) {
      const anchor =
        this.state.cursorIndex === this.state.selectionEnd
          ? this.state.selectionStart
          : this.state.selectionEnd;
      this.state.selectionStart = Math.min(anchor, target);
      this.state.selectionEnd = Math.max(anchor, target);
      this.state.cursorIndex = target;
    } else {
      this.setSelection(target, target);
    }
    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleEscape(): ProcessKeyResult {
    this.awaitingBacktickPunctuation = false;
    this.autoCommitStack = [];
    if (this.state.rawBuffer.length === 0) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }
    // If inside per-syllable selection mode, first Escape exits syllable selection back to phrase view
    if (this.state.editingSyllableIndex !== null) {
      this.state.editingSyllableIndex = null;
      this.state.isSelectingCandidate = false;
      this.refreshCandidatesAndPreedit();
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }
    this.clearComposition();
    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleBackspace(): ProcessKeyResult {
    if (this.awaitingBacktickPunctuation) {
      this.awaitingBacktickPunctuation = false;
      this.clearComposition();
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    if (this.state.rawBuffer.length > 0) {
      this.state.rawBuffer = this.state.rawBuffer.slice(0, -1);
      this.state.isSelectingCandidate = false;
      this.state.editingSyllableIndex = null;

      if (this.state.rawBuffer.length === 0) {
        const restored = this.popAutoCommittedToken();
        if (restored) {
          this.state.rawBuffer = restored.rawKeys;
          const shouldQueryCloud = this.reevaluateBuffer();
          return { state: this.getState(), consumed: true, shouldQueryCloud };
        }

        this.clearComposition();
        return { state: this.getState(), consumed: true, shouldQueryCloud: false };
      }

      // Drop any pinned overrides that exceed remaining syllable count
      const tempCheck = this.validator.validate(this.state.rawBuffer);
      for (const [pinIdx, pin] of this.pinnedSyllables.entries()) {
        if (pinIdx + pin.spanLength > tempCheck.syllables.length || !tempCheck.syllables[pinIdx]?.tone) {
          this.pinnedSyllables.delete(pinIdx);
        }
      }

      const shouldQueryCloud = this.reevaluateBuffer();
      return { state: this.getState(), consumed: true, shouldQueryCloud };
    }

    // Delete active selection range if any
    if (this.state.selectionStart !== this.state.selectionEnd) {
      this.insertAtCursor('');
      this.state.lastCommittedToken = undefined;
      this.autoCommitStack = [];
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // Delete character before cursorIndex
    if (this.state.cursorIndex > 0) {
      const pos = this.state.cursorIndex;
      const prevCode = this.state.committedText.charCodeAt(pos - 1);
      const step = prevCode >= 0xdc00 && prevCode <= 0xdfff && pos >= 2 ? 2 : 1;
      this.state.selectionStart = pos - step;
      this.state.selectionEnd = pos;
      this.insertAtCursor('');
      this.state.lastCommittedToken = undefined;
      this.autoCommitStack = [];
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    return { state: this.getState(), consumed: false, shouldQueryCloud: false };
  }

  private handleDelete(): ProcessKeyResult {
    if (this.state.rawBuffer.length > 0) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    if (this.state.selectionStart !== this.state.selectionEnd) {
      this.insertAtCursor('');
      this.state.lastCommittedToken = undefined;
      this.autoCommitStack = [];
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    const len = this.state.committedText.length;
    if (this.state.cursorIndex < len) {
      const pos = this.state.cursorIndex;
      const curCode = this.state.committedText.charCodeAt(pos);
      const step = curCode >= 0xd800 && curCode <= 0xdbff && pos + 1 < len ? 2 : 1;
      this.state.selectionStart = pos;
      this.state.selectionEnd = pos + step;
      this.insertAtCursor('');
      this.state.lastCommittedToken = undefined;
      this.autoCommitStack = [];
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    return { state: this.getState(), consumed: false, shouldQueryCloud: false };
  }

  private popAutoCommittedToken(): CommittedToken | undefined {
    const lastAuto = this.autoCommitStack.pop();
    if (!lastAuto) {
      return undefined;
    }

    if (
      lastAuto.endIndex === this.state.cursorIndex &&
      this.state.committedText.slice(lastAuto.startIndex, lastAuto.endIndex) ===
        lastAuto.outputText
    ) {
      this.state.selectionStart = lastAuto.startIndex;
      this.state.selectionEnd = lastAuto.endIndex;
      this.insertAtCursor('');
      this.state.lastCommittedToken =
        this.autoCommitStack.length > 0
          ? this.autoCommitStack[this.autoCommitStack.length - 1]
          : undefined;
      return lastAuto;
    }

    this.autoCommitStack = [];
    return undefined;
  }

  private handleTabToggle(): ProcessKeyResult {
    this.awaitingBacktickPunctuation = false;

    // Case A: Toggle language during active composition
    if (this.state.rawBuffer.length > 0) {
      const nextLang: InputLanguage = this.state.activeLanguage === 'zh' ? 'en' : 'zh';
      this.state.activeLanguage = nextLang;
      this.state.isLanguageLockedByUser = true;
      this.state.isSelectingCandidate = false;
      this.state.editingSyllableIndex = null;

      this.userCache.recordCorrection(this.state.rawBuffer, nextLang);
      this.refreshCandidatesAndPreedit();

      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // Case B: Undo/toggle the most recently committed token
    const last = this.state.lastCommittedToken;
    if (
      last &&
      this.state.committedText.slice(last.startIndex, last.endIndex) === last.outputText
    ) {
      const targetLang: InputLanguage = last.language === 'zh' ? 'en' : 'zh';
      this.userCache.recordCorrection(last.rawKeys, targetLang);

      const replacement = this.resolveOutputForLanguage(last.rawKeys, targetLang);
      const before = this.state.committedText.slice(0, last.startIndex);
      const after = this.state.committedText.slice(last.endIndex);
      this.state.committedText = `${before}${replacement}${after}`;

      const newEnd = last.startIndex + replacement.length;
      this.state.cursorIndex = newEnd;
      this.state.selectionStart = newEnd;
      this.state.selectionEnd = newEnd;

      this.state.lastCommittedToken = {
        rawKeys: last.rawKeys,
        outputText: replacement,
        language: targetLang,
        startIndex: last.startIndex,
        endIndex: newEnd,
      };
      this.state.activeLanguage = targetLang;

      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    return { state: this.getState(), consumed: false, shouldQueryCloud: false };
  }

  private handleEnter(): ProcessKeyResult {
    if (this.awaitingBacktickPunctuation) {
      this.awaitingBacktickPunctuation = false;
      this.clearComposition();
      this.insertAtCursor('`');
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    if (this.state.rawBuffer.length > 0) {
      // If user is picking a character for a specific syllable via Left/Right, Enter confirms
      // that syllable choice first; pressing Enter again commits the whole phrase!
      if (this.state.editingSyllableIndex !== null && this.state.isSelectingCandidate) {
        return this.applyCandidateChoice(this.state.selectedCandidateIndex);
      }

      this.autoCommitStack = [];
      return this.commitCurrentBuffer({
        candidateIndex: this.state.selectedCandidateIndex,
        recordZhSelection:
          this.state.isSelectingCandidate || this.state.selectedCandidateIndex > 0,
      });
    }

    this.insertAtCursor('\n');
    this.state.lastCommittedToken = undefined;
    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleCandidateMove(delta: number): ProcessKeyResult {
    if (this.state.rawBuffer.length === 0 || this.state.candidates.length === 0) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    const wasSelecting = this.state.isSelectingCandidate;
    this.state.isSelectingCandidate = true;
    const len = this.state.candidates.length;
    if (!wasSelecting && delta > 0 && len > 1) {
      this.state.selectedCandidateIndex = 1;
    } else {
      this.state.selectedCandidateIndex = (this.state.selectedCandidateIndex + delta + len) % len;
    }
    this.state.candidatePage = Math.floor(this.state.selectedCandidateIndex / this.pageSize);
    this.updatePreeditFromSelectedCandidate();

    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleSpace(): ProcessKeyResult {
    if (this.awaitingBacktickPunctuation) {
      this.awaitingBacktickPunctuation = false;
      this.clearComposition();
      this.insertAtCursor('` ');
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    if (this.state.rawBuffer.length === 0) {
      this.autoCommitStack = [];
      this.insertAtCursor(' ');
      this.state.lastCommittedToken = undefined;
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // In candidate selection mode: Space turns to next page if multiple pages exist
    // (standard Taiwan Bopomofo PageDown shortcut), or applies choice if single page!
    if (this.state.isSelectingCandidate) {
      if (this.state.candidates.length > this.pageSize) {
        return this.changeCandidatePage(1);
      }
      return this.applyCandidateChoice(this.state.selectedCandidateIndex);
    }

    // Check English -> Chinese auto-segmentation on Tone-1 Space
    if (
      !this.state.isLanguageLockedByUser &&
      this.state.structureCheck?.status === 'INVALID_BOPOMOFO'
    ) {
      const enZhSplit = this.findEnglishToChineseSplit(`${this.state.rawBuffer} `);
      if (enZhSplit) {
        this.commitEnglishPrefix(enZhSplit.enPrefix, true);
        this.state.rawBuffer = enZhSplit.zhSuffix;
        const shouldQueryCloud = this.reevaluateBuffer();
        return { state: this.getState(), consumed: true, shouldQueryCloud };
      }
    }

    if (
      (this.state.isLanguageLockedByUser && this.state.activeLanguage === 'en') ||
      this.state.structureCheck?.status === 'INVALID_BOPOMOFO'
    ) {
      this.autoCommitStack = [];
      return this.commitCurrentBuffer({ appendSpaceForEn: true });
    }

    if (this.state.structureCheck?.status === 'VALID_COMPLETE') {
      this.autoCommitStack = [];
      if (this.state.activeLanguage === 'en') {
        return this.commitCurrentBuffer({ appendSpaceForEn: true });
      }
      return this.commitCurrentBuffer({
        candidateIndex: this.state.selectedCandidateIndex,
        recordZhSelection: false,
      });
    }

    // Buffer is a VALID_PREFIX -> Space can act as Tone 1 (一聲) or English word boundary
    const candidateBuffer = `${this.state.rawBuffer} `;
    const nextCheck = this.validator.validate(candidateBuffer);

    if (nextCheck.status === 'INVALID_BOPOMOFO') {
      const split = this.findCompletedChinesePrefix(this.state.rawBuffer);
      if (split) {
        this.commitChinesePrefix(split.completedPrefix, true);
        this.state.rawBuffer = split.remainder;
        this.state.activeLanguage = 'en';
        this.autoCommitStack = [];
        return this.commitCurrentBuffer({ appendSpaceForEn: true });
      }

      this.autoCommitStack = [];
      this.state.activeLanguage = 'en';
      return this.commitCurrentBuffer({ appendSpaceForEn: true });
    }

    // Multi-syllable Chinese prefix followed by an English Tone-1 collision word (e.g. "幫我" + "ai ")
    if (!this.state.isLanguageLockedByUser && nextCheck.syllables.length > 1) {
      const lastSyl = nextCheck.syllables[nextCheck.syllables.length - 1];
      const prefixRaw = nextCheck.syllables
        .slice(0, -1)
        .map((s) => s.rawKeys)
        .join('');
      const lastRaw = lastSyl.rawKeys;

      const lastCheck = this.validator.validate(lastRaw);
      if (lastCheck.isAmbiguousWithEnglish) {
        const contextBefore = this.state.committedText.slice(0, this.state.selectionStart);
        const { score: lastScore } = this.scorer.scoreSync({
          rawKeys: lastRaw,
          structureCheck: lastCheck,
          previousLanguage: undefined,
          contextBefore,
        });
        const fullPhraseKey = nextCheck.syllables.map(formatSyllableWithTone).join(' ');
        const hasExactZhPhrase =
          this.dictionary.lookupZhByBopomofo(fullPhraseKey).length > 0;

        if (!hasExactZhPhrase && lastScore.recommended === 'en' && lastScore.enScore >= 0.6) {
          this.commitChinesePrefix(prefixRaw, true);
          this.state.rawBuffer = lastRaw;
          this.state.activeLanguage = 'en';
          this.autoCommitStack = [];
          return this.commitCurrentBuffer({ appendSpaceForEn: false });
        }
      }
    }

    this.state.rawBuffer = candidateBuffer;
    const shouldQueryCloud = this.reevaluateBuffer();

    if (this.state.activeLanguage === 'en' && !this.state.isLanguageLockedByUser) {
      this.autoCommitStack = [];
      return this.commitCurrentBuffer({ appendSpaceForEn: false });
    }

    return { state: this.getState(), consumed: true, shouldQueryCloud };
  }

  private commitAndAppendPunctuation(punct: string): ProcessKeyResult {
    this.awaitingBacktickPunctuation = false;
    this.autoCommitStack = [];
    let committedPrefix: CommittedToken | undefined;

    if (this.state.rawBuffer.length > 0) {
      if (
        this.state.activeLanguage === 'zh' &&
        this.state.structureCheck?.status !== 'INVALID_BOPOMOFO'
      ) {
        const split = this.findCompletedChinesePrefix(this.state.rawBuffer);
        if (split && split.remainder.length === 0) {
          committedPrefix = this.commitChinesePrefix(split.completedPrefix, false);
        } else {
          const res = this.commitCurrentBuffer({
            candidateIndex: this.state.selectedCandidateIndex,
          });
          committedPrefix = res.committedNow;
        }
      } else {
        const res = this.commitCurrentBuffer({ appendSpaceForEn: false });
        committedPrefix = res.committedNow;
      }
    }

    this.insertAtCursor(punct);
    return {
      state: this.getState(),
      consumed: true,
      shouldQueryCloud: false,
      committedNow: committedPrefix,
    };
  }

  private handleCharacter(char: string): ProcessKeyResult {
    this.state.isSelectingCandidate = false;
    this.state.editingSyllableIndex = null;

    // 1. Backtick (`) enters fullwidth Chinese punctuation prefix mode when empty or composing Chinese
    if (
      char === '`' &&
      (this.state.rawBuffer.length === 0 || this.state.activeLanguage === 'zh')
    ) {
      if (this.state.rawBuffer.length > 0) {
        this.commitCurrentBuffer({ candidateIndex: this.state.selectedCandidateIndex });
      }
      this.autoCommitStack = [];
      this.awaitingBacktickPunctuation = true;
      this.state.rawBuffer = '`';
      this.state.activeLanguage = 'zh';
      this.state.preeditText = '〔標點〕';
      this.state.candidates = Object.entries(BACKTICK_PUNCTUATION_MAP).map(([k, v]) => ({
        text: `${v} (${k})`,
        bopomofo: v,
        language: 'zh' as const,
        score: 1,
      }));
      this.state.selectedCandidateIndex = 0;
      this.state.candidatePage = 0;
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // 2. Direct fullwidth punctuation on Shift+<, Shift+>, ?, !, : when in Chinese context
    const textBeforeCursor = this.state.committedText.slice(0, this.state.selectionStart);
    const isChineseContext =
      (this.state.rawBuffer.length > 0 && this.state.activeLanguage === 'zh') ||
      (this.state.rawBuffer.length === 0 &&
        (this.state.lastCommittedToken?.language === 'zh' ||
          /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]$/.test(textBeforeCursor)));

    if (isChineseContext && char in DIRECT_FULLWIDTH_PUNCTUATION) {
      if (this.state.rawBuffer.length === 0) {
        return this.commitAndAppendPunctuation(DIRECT_FULLWIDTH_PUNCTUATION[char]);
      }
      const split = this.findCompletedChinesePrefix(this.state.rawBuffer);
      if (split && split.remainder.length === 0) {
        return this.commitAndAppendPunctuation(DIRECT_FULLWIDTH_PUNCTUATION[char]);
      }
    }

    const nextBuffer = `${this.state.rawBuffer}${char}`;

    // 3. Auto-segmentation (Chinese -> English) & (English -> Chinese)
    if (this.state.rawBuffer.length > 0 && !this.state.isLanguageLockedByUser) {
      const nextCheck = this.validator.validate(nextBuffer);
      if (nextCheck.status === 'INVALID_BOPOMOFO') {
        const split = this.findCompletedChinesePrefix(this.state.rawBuffer);
        if (split) {
          const committedPrefix = this.commitChinesePrefix(split.completedPrefix, true);
          const newBuffer = `${split.remainder}${char}`;

          if (split.remainder.length === 0 && !/[a-zA-Z0-9]/.test(char)) {
            const punct =
              char in DIRECT_FULLWIDTH_PUNCTUATION ? DIRECT_FULLWIDTH_PUNCTUATION[char] : char;
            this.insertAtCursor(punct);
            this.state.lastCommittedToken = committedPrefix;
            this.autoCommitStack = [];
            return {
              state: this.getState(),
              consumed: true,
              shouldQueryCloud: false,
              committedNow: committedPrefix,
            };
          }

          this.state.rawBuffer = newBuffer;
          const shouldQueryCloud = this.reevaluateBuffer();
          return {
            state: this.getState(),
            consumed: true,
            shouldQueryCloud,
            committedNow: committedPrefix,
          };
        }

        const enZhSplit = this.findEnglishToChineseSplit(nextBuffer);
        if (enZhSplit) {
          const committedEn = this.commitEnglishPrefix(enZhSplit.enPrefix, true);
          this.state.rawBuffer = enZhSplit.zhSuffix;
          const shouldQueryCloud = this.reevaluateBuffer();
          return {
            state: this.getState(),
            consumed: true,
            shouldQueryCloud,
            committedNow: committedEn,
          };
        }
      }
    }

    this.state.rawBuffer = nextBuffer;
    const shouldQueryCloud = this.reevaluateBuffer();
    return { state: this.getState(), consumed: true, shouldQueryCloud };
  }

  private findEnglishToChineseSplit(
    buffer: string
  ): { enPrefix: string; zhSuffix: string } | null {
    const trimmedLower = buffer.trimEnd().toLowerCase();
    if (this.dictionary.hasEnWord(trimmedLower)) {
      return null;
    }

    const contextBefore = this.state.committedText.slice(0, this.state.selectionStart);

    for (let i = 1; i < buffer.length; i++) {
      const enPrefix = buffer.slice(0, i);
      const zhSuffix = buffer.slice(i);

      if (!/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(enPrefix)) {
        continue;
      }

      const enPrefixValidBopomofo =
        this.validator.validate(enPrefix).status !== 'INVALID_BOPOMOFO';
      if (enPrefixValidBopomofo && !this.dictionary.hasEnWord(enPrefix)) {
        continue;
      }

      const suffixCheck = this.validator.validate(zhSuffix);
      if (suffixCheck.status !== 'VALID_COMPLETE' || suffixCheck.syllables.length === 0) {
        continue;
      }

      if (/^[0-9 ]+$/.test(zhSuffix)) {
        continue;
      }

      const { score } = this.scorer.scoreSync({
        rawKeys: zhSuffix,
        structureCheck: suffixCheck,
        previousLanguage: 'zh',
        contextBefore,
      });

      const zhFreq = this.dictionary.getZhTopFrequency(suffixCheck.syllables);
      if (score.recommended === 'zh' && zhFreq > 0) {
        return { enPrefix, zhSuffix };
      }
    }

    return null;
  }

  private commitEnglishPrefix(enPrefix: string, isAutoCommit: boolean): CommittedToken {
    const { startIndex, endIndex } = this.insertAtCursor(enPrefix);

    const token: CommittedToken = {
      rawKeys: enPrefix,
      outputText: enPrefix,
      language: 'en',
      startIndex,
      endIndex,
    };

    this.state.lastCommittedToken = token;
    if (isAutoCommit) {
      this.autoCommitStack.push(token);
    } else {
      this.autoCommitStack = [];
    }
    this.clearComposition();
    return token;
  }

  private findCompletedChinesePrefix(
    buffer: string
  ): { completedPrefix: string; remainder: string } | null {
    const currentCheck = this.validator.validate(buffer);
    if (currentCheck.status === 'INVALID_BOPOMOFO' || currentCheck.syllables.length === 0) {
      return null;
    }

    const completedSyllables = [];
    for (const syl of currentCheck.syllables) {
      if (syl.tone) {
        completedSyllables.push(syl);
      } else {
        break;
      }
    }

    if (completedSyllables.length === 0) {
      return null;
    }

    const completedPrefix = completedSyllables.map((s) => s.rawKeys).join('');
    const remainder = buffer.slice(completedPrefix.length);

    const prefixCheck = this.validator.validate(completedPrefix);
    const contextBefore = this.state.committedText.slice(0, this.state.selectionStart);
    const { score } = this.scorer.scoreSync({
      rawKeys: completedPrefix,
      structureCheck: prefixCheck,
      previousLanguage: this.state.lastCommittedToken?.language,
      contextBefore,
    });

    if (score.recommended !== 'zh') {
      return null;
    }

    return { completedPrefix, remainder };
  }

  private commitChinesePrefix(completedPrefix: string, isAutoCommit: boolean): CommittedToken {
    const check = this.validator.validate(completedPrefix);
    const candidates = this.userCache.rankZhCandidates(
      this.dictionary.lookupZhBySyllables(check.syllables, 36, this.pinnedSyllables)
    );
    const outputText =
      candidates.length > 0
        ? candidates[0].text
        : check.syllables.map(formatSyllableWithTone).join('');

    const { startIndex, endIndex } = this.insertAtCursor(outputText);

    const token: CommittedToken = {
      rawKeys: completedPrefix,
      outputText,
      language: 'zh',
      startIndex,
      endIndex,
    };

    this.state.lastCommittedToken = token;
    if (isAutoCommit) {
      this.autoCommitStack.push(token);
    } else {
      this.autoCommitStack = [];
    }
    this.clearComposition();
    return token;
  }

  private reevaluateBuffer(): boolean {
    const check = this.validator.validate(this.state.rawBuffer);
    this.state.structureCheck = check;

    const contextBefore = this.state.committedText.slice(0, this.state.selectionStart);
    const { score, shouldQueryCloud } = this.scorer.scoreSync({
      rawKeys: this.state.rawBuffer,
      structureCheck: check,
      previousLanguage: this.state.lastCommittedToken?.language,
      contextBefore,
    });
    this.state.languageScore = score;

    if (!this.state.isLanguageLockedByUser) {
      this.state.activeLanguage = score.recommended;
    }

    this.refreshCandidatesAndPreedit();
    return !this.state.isLanguageLockedByUser && shouldQueryCloud;
  }

  private refreshCandidatesAndPreedit(): void {
    const raw = this.state.rawBuffer;
    if (raw.length === 0) {
      this.state.candidates = [];
      this.state.preeditText = '';
      this.state.selectedCandidateIndex = 0;
      this.state.candidatePage = 0;
      return;
    }

    if (this.state.activeLanguage === 'en') {
      const enCandidate: CandidateItem = {
        text: raw,
        language: 'en',
        score: this.state.languageScore?.enScore ?? 1,
      };
      this.state.candidates = [enCandidate];
      this.state.selectedCandidateIndex = 0;
      this.state.candidatePage = 0;
      this.state.preeditText = raw;
      return;
    }

    const syllables = this.state.structureCheck?.syllables ?? [];

    // Per-syllable candidate list when user navigated via Left/Right inside multi-syllable preedit
    if (
      this.state.editingSyllableIndex !== null &&
      this.state.editingSyllableIndex < syllables.length
    ) {
      const perSylCandidates = this.userCache.rankZhCandidates(
        this.dictionary.lookupZhAtSyllableIndex(syllables, this.state.editingSyllableIndex)
      );
      this.state.candidates = perSylCandidates;
      this.state.selectedCandidateIndex = 0;
      this.state.candidatePage = 0;
      this.updatePreeditFromSelectedCandidate();
      return;
    }

    const zhCandidates = this.userCache.rankZhCandidates(
      this.dictionary.lookupZhBySyllables(syllables, 36, this.pinnedSyllables)
    );

    if (zhCandidates.length > 0) {
      this.state.candidates = zhCandidates;
      this.state.selectedCandidateIndex = 0;
      this.state.candidatePage = 0;
      this.updatePreeditFromSelectedCandidate();
    } else {
      const bopomofoText =
        syllables.length > 0 ? syllables.map(formatSyllableWithTone).join('') : raw;
      this.state.candidates = [
        {
          text: bopomofoText,
          bopomofo: bopomofoText,
          language: 'zh',
          score: 0.1,
        },
      ];
      this.state.selectedCandidateIndex = 0;
      this.state.candidatePage = 0;
      this.state.preeditText = bopomofoText;
    }
  }

  private updatePreeditFromSelectedCandidate(): void {
    const syllables = this.state.structureCheck?.syllables ?? [];

    // If user is highlighting a candidate for a specific syllable (editingSyllableIndex !== null),
    // preview that choice inline inside the full multi-syllable preedit!
    if (
      this.state.activeLanguage === 'zh' &&
      this.state.editingSyllableIndex !== null &&
      syllables.length > 0
    ) {
      const previewPins = new Map(this.pinnedSyllables);
      const selected = this.state.candidates[this.state.selectedCandidateIndex];
      if (selected) {
        const editIdx = this.state.editingSyllableIndex;
        const span = selected.spanLength ?? 1;
        for (let k = editIdx; k < editIdx + span; k++) {
          previewPins.delete(k);
        }
        previewPins.set(editIdx, { text: selected.text, spanLength: span });
      }
      this.state.preeditText = this.dictionary.segmentBestZh(syllables, previewPins).text;
      return;
    }

    const selected = this.state.candidates[this.state.selectedCandidateIndex];
    if (!selected) {
      this.state.preeditText = this.state.rawBuffer;
      return;
    }

    if (
      this.state.activeLanguage === 'zh' &&
      this.state.structureCheck?.status === 'VALID_PREFIX' &&
      !this.state.isSelectingCandidate
    ) {
      if (syllables.length > 1) {
        const completedText = this.dictionary.segmentBestZh(
          syllables.slice(0, -1),
          this.pinnedSyllables
        ).text;
        const trailingBopomofo = formatSyllableWithTone(syllables[syllables.length - 1]);
        this.state.preeditText = `${completedText}${trailingBopomofo}`;
      } else {
        this.state.preeditText = syllables.map(formatSyllableWithTone).join('');
      }
      return;
    }

    this.state.preeditText = selected.text;
  }

  private commitCurrentBuffer(options?: {
    candidateIndex?: number;
    appendSpaceForEn?: boolean;
    recordZhSelection?: boolean;
  }): ProcessKeyResult {
    const lang = this.state.activeLanguage;
    const rawKeys =
      lang === 'en' && options?.appendSpaceForEn && !this.state.rawBuffer.endsWith(' ')
        ? `${this.state.rawBuffer} `
        : this.state.rawBuffer;

    let outputText: string;
    if (lang === 'en') {
      outputText = rawKeys;
    } else {
      const idx = options?.candidateIndex ?? this.state.selectedCandidateIndex;
      const chosen = this.state.candidates[idx] ?? this.state.candidates[0];
      outputText = chosen ? chosen.text : this.state.preeditText;

      if (options?.recordZhSelection && chosen?.bopomofo) {
        const targetText = chosen.memoryText ?? chosen.text;
        this.userCache.recordZhSelection(chosen.bopomofo, targetText);
      }
    }

    const { startIndex, endIndex } = this.insertAtCursor(outputText);

    const token: CommittedToken = {
      rawKeys,
      outputText,
      language: lang,
      startIndex,
      endIndex,
    };

    this.state.lastCommittedToken = token;
    this.clearComposition();

    return {
      state: this.getState(),
      consumed: true,
      shouldQueryCloud: false,
      committedNow: token,
    };
  }

  private resolveOutputForLanguage(rawKeys: string, targetLang: InputLanguage): string {
    if (targetLang === 'en') {
      return rawKeys;
    }

    const check = this.validator.validate(rawKeys);
    if (check.syllables.length > 0) {
      const candidates = this.userCache.rankZhCandidates(
        this.dictionary.lookupZhBySyllables(check.syllables)
      );
      if (candidates.length > 0) {
        return candidates[0].text;
      }
      return check.syllables.map(formatSyllableWithTone).join('');
    }
    return rawKeys;
  }
}
