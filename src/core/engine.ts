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
}

export class IMEStateMachine {
  private readonly validator: BopomofoValidator;
  private readonly dictionary: LocalDictionary;
  private readonly userCache: UserAdaptiveCache;
  private readonly scorer: HybridScorer;
  private state: IMEState;

  constructor(options?: IMEEngineOptions) {
    this.validator = options?.validator ?? defaultValidator;
    this.dictionary = options?.dictionary ?? defaultDictionary;
    this.userCache = options?.userCache ?? new UserAdaptiveCache(options?.storage);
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

  public resetCommittedText(text = ''): IMEState {
    this.state = {
      ...this.createInitialState(),
      committedText: text,
    };
    return this.getState();
  }

  public processKey(input: KeyEventInput): ProcessKeyResult {
    // Do not intercept OS/browser shortcuts
    if (input.ctrlKey || input.metaKey || input.altKey) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }

    const { key } = input;

    if (key === 'Escape') {
      return this.handleEscape();
    }

    if (key === 'Backspace') {
      return this.handleBackspace();
    }

    if (key === 'Tab') {
      return this.handleTabToggle();
    }

    if (key === 'Enter') {
      return this.handleEnter();
    }

    if (key === 'ArrowDown' || key === 'ArrowRight') {
      return this.handleCandidateMove(1);
    }

    if (key === 'ArrowUp' || key === 'ArrowLeft') {
      return this.handleCandidateMove(-1);
    }

    if (key === ' ') {
      return this.handleSpace();
    }

    // Number keys 1-9 select candidate only when actively in candidate selection mode
    if (
      this.state.isSelectingCandidate &&
      this.state.rawBuffer.length > 0 &&
      key >= '1' &&
      key <= '9'
    ) {
      const idx = Number(key) - 1;
      if (idx < this.state.candidates.length) {
        return this.commitCurrentBuffer({ candidateIndex: idx, recordZhSelection: true });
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
   * Selects a candidate directly by index (e.g., mouse click in CandidateBar).
   */
  public selectCandidate(index: number): ProcessKeyResult {
    if (
      this.state.rawBuffer.length === 0 ||
      index < 0 ||
      index >= this.state.candidates.length
    ) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }
    return this.commitCurrentBuffer({ candidateIndex: index, recordZhSelection: true });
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

    const score = await this.scorer.scoreAsync(
      {
        rawKeys: snapshotBuffer,
        structureCheck,
        previousLanguage: this.state.lastCommittedToken?.language,
        contextBefore: this.state.committedText,
      },
      signal
    );

    return this.applyAsyncScore(snapshotBuffer, score);
  }

  private createInitialState(): IMEState {
    return {
      committedText: '',
      lastCommittedToken: undefined,
      rawBuffer: '',
      activeLanguage: 'zh',
      isLanguageLockedByUser: false,
      structureCheck: null,
      languageScore: null,
      preeditText: '',
      candidates: [],
      selectedCandidateIndex: 0,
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
    this.state.candidates = [];
    this.state.selectedCandidateIndex = 0;
    this.state.isSelectingCandidate = false;
  }

  private handleEscape(): ProcessKeyResult {
    if (this.state.rawBuffer.length === 0) {
      return { state: this.getState(), consumed: false, shouldQueryCloud: false };
    }
    this.clearComposition();
    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleBackspace(): ProcessKeyResult {
    if (this.state.rawBuffer.length > 0) {
      this.state.rawBuffer = this.state.rawBuffer.slice(0, -1);
      this.state.isSelectingCandidate = false;

      if (this.state.rawBuffer.length === 0) {
        this.clearComposition();
        return { state: this.getState(), consumed: true, shouldQueryCloud: false };
      }

      const shouldQueryCloud = this.reevaluateBuffer();
      return { state: this.getState(), consumed: true, shouldQueryCloud };
    }

    if (this.state.committedText.length > 0) {
      this.state.committedText = this.state.committedText.slice(0, -1);
      this.state.lastCommittedToken = undefined;
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    return { state: this.getState(), consumed: false, shouldQueryCloud: false };
  }

  private handleTabToggle(): ProcessKeyResult {
    // Case A: Toggle language during active composition
    if (this.state.rawBuffer.length > 0) {
      const nextLang: InputLanguage = this.state.activeLanguage === 'zh' ? 'en' : 'zh';
      this.state.activeLanguage = nextLang;
      this.state.isLanguageLockedByUser = true;
      this.state.isSelectingCandidate = false;

      this.userCache.recordCorrection(this.state.rawBuffer, nextLang);
      this.refreshCandidatesAndPreedit();

      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // Case B: Undo/toggle the most recently committed token
    const last = this.state.lastCommittedToken;
    if (last) {
      const targetLang: InputLanguage = last.language === 'zh' ? 'en' : 'zh';
      this.userCache.recordCorrection(last.rawKeys, targetLang);

      const replacement = this.resolveOutputForLanguage(last.rawKeys, targetLang);
      const before = this.state.committedText.slice(0, last.startIndex);
      const after = this.state.committedText.slice(last.endIndex);
      this.state.committedText = `${before}${replacement}${after}`;

      this.state.lastCommittedToken = {
        rawKeys: last.rawKeys,
        outputText: replacement,
        language: targetLang,
        startIndex: last.startIndex,
        endIndex: last.startIndex + replacement.length,
      };
      this.state.activeLanguage = targetLang;

      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    return { state: this.getState(), consumed: false, shouldQueryCloud: false };
  }

  private handleEnter(): ProcessKeyResult {
    if (this.state.rawBuffer.length > 0) {
      return this.commitCurrentBuffer({
        candidateIndex: this.state.selectedCandidateIndex,
        recordZhSelection:
          this.state.isSelectingCandidate || this.state.selectedCandidateIndex > 0,
      });
    }

    this.state.committedText += '\n';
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
    this.updatePreeditFromSelectedCandidate();

    return { state: this.getState(), consumed: true, shouldQueryCloud: false };
  }

  private handleSpace(): ProcessKeyResult {
    if (this.state.rawBuffer.length === 0) {
      this.state.committedText += ' ';
      this.state.lastCommittedToken = undefined;
      return { state: this.getState(), consumed: true, shouldQueryCloud: false };
    }

    // If user is explicitly selecting a candidate, Space commits it
    if (this.state.isSelectingCandidate) {
      return this.commitCurrentBuffer({
        candidateIndex: this.state.selectedCandidateIndex,
        recordZhSelection: true,
      });
    }

    // If user locked English, or Layer 1 already determined invalid Bopomofo, Space commits English + trailing space
    if (
      (this.state.isLanguageLockedByUser && this.state.activeLanguage === 'en') ||
      this.state.structureCheck?.status === 'INVALID_BOPOMOFO'
    ) {
      return this.commitCurrentBuffer({ appendSpaceForEn: true });
    }

    // If current buffer is already a complete Bopomofo sequence (already has tone), Space commits Chinese
    if (this.state.structureCheck?.status === 'VALID_COMPLETE') {
      if (this.state.activeLanguage === 'en') {
        return this.commitCurrentBuffer({ appendSpaceForEn: true });
      }
      return this.commitCurrentBuffer({
        candidateIndex: this.state.selectedCandidateIndex,
        recordZhSelection: false,
      });
    }

    // Otherwise, buffer is a VALID_PREFIX -> Space can act as Tone 1 (一聲) or English word boundary
    const candidateBuffer = `${this.state.rawBuffer} `;
    const nextCheck = this.validator.validate(candidateBuffer);

    if (nextCheck.status === 'INVALID_BOPOMOFO') {
      // Check if there is an already-completed Chinese prefix before the incomplete trailing syllable
      const split = this.findCompletedChinesePrefix(this.state.rawBuffer);
      if (split) {
        this.commitChinesePrefix(split.completedPrefix);
        this.state.rawBuffer = split.remainder;
        this.state.activeLanguage = 'en';
        return this.commitCurrentBuffer({ appendSpaceForEn: true });
      }

      // Cannot form a valid Tone 1 syllable -> commit as English with trailing space
      this.state.activeLanguage = 'en';
      return this.commitCurrentBuffer({ appendSpaceForEn: true });
    }

    // Valid Tone 1 Bopomofo (possibly colliding with English like "ai ", "i ", "ru ")
    this.state.rawBuffer = candidateBuffer;
    const shouldQueryCloud = this.reevaluateBuffer();

    // If scorer recommends English (e.g. "ai " or "i ") and user hasn't locked Chinese,
    // commit immediately as English word with space so bilingual typing flows naturally.
    // User can press Tab immediately to flip it to Chinese (Case B undo).
    if (this.state.activeLanguage === 'en' && !this.state.isLanguageLockedByUser) {
      return this.commitCurrentBuffer({ appendSpaceForEn: false });
    }

    return { state: this.getState(), consumed: true, shouldQueryCloud };
  }

  private handleCharacter(char: string): ProcessKeyResult {
    this.state.isSelectingCandidate = false;
    const nextBuffer = `${this.state.rawBuffer}${char}`;

    // Auto-segmentation for seamless mixed Chinese -> English typing:
    // If appending `char` breaks Bopomofo validity, check whether the existing buffer
    // starts with completed Chinese syllables. If so, auto-commit the completed Chinese
    // prefix and start a fresh buffer with the remaining English tail + `char`.
    if (this.state.rawBuffer.length > 0 && !this.state.isLanguageLockedByUser) {
      const nextCheck = this.validator.validate(nextBuffer);
      if (nextCheck.status === 'INVALID_BOPOMOFO') {
        const split = this.findCompletedChinesePrefix(this.state.rawBuffer);
        if (split) {
          const committedPrefix = this.commitChinesePrefix(split.completedPrefix);
          const newBuffer = `${split.remainder}${char}`;

          // If `char` is standalone non-word punctuation (e.g. '?', '!', ':') with no remainder,
          // append it directly after committing Chinese.
          if (split.remainder.length === 0 && !/[a-zA-Z0-9]/.test(char)) {
            this.state.committedText += char;
            this.state.lastCommittedToken = committedPrefix;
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
      }
    }

    this.state.rawBuffer = nextBuffer;
    const shouldQueryCloud = this.reevaluateBuffer();
    return { state: this.getState(), consumed: true, shouldQueryCloud };
  }

  /**
   * Finds the longest completed Bopomofo prefix within `buffer` when `buffer` currently
   * represents Chinese syllables (optionally followed by an incomplete syllable that is
   * turning into an English word, e.g. "1; ji3f" + "i" -> completed "1; ji3", remainder "f").
   */
  private findCompletedChinesePrefix(
    buffer: string
  ): { completedPrefix: string; remainder: string } | null {
    const currentCheck = this.validator.validate(buffer);
    if (currentCheck.status === 'INVALID_BOPOMOFO' || currentCheck.syllables.length === 0) {
      return null;
    }

    // Collect all leading syllables that already have a tone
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

    // Ensure the completed prefix itself is actually intended as Chinese
    const prefixCheck = this.validator.validate(completedPrefix);
    const { score } = this.scorer.scoreSync({
      rawKeys: completedPrefix,
      structureCheck: prefixCheck,
      previousLanguage: this.state.lastCommittedToken?.language,
      contextBefore: this.state.committedText,
    });

    if (score.recommended !== 'zh') {
      return null;
    }

    return { completedPrefix, remainder };
  }

  private commitChinesePrefix(completedPrefix: string): CommittedToken {
    const check = this.validator.validate(completedPrefix);
    const candidates = this.userCache.rankZhCandidates(
      this.dictionary.lookupZhBySyllables(check.syllables)
    );
    const outputText =
      candidates.length > 0
        ? candidates[0].text
        : check.syllables.map(formatSyllableWithTone).join('');

    const startIndex = this.state.committedText.length;
    this.state.committedText += outputText;
    const endIndex = this.state.committedText.length;

    const token: CommittedToken = {
      rawKeys: completedPrefix,
      outputText,
      language: 'zh',
      startIndex,
      endIndex,
    };

    this.state.lastCommittedToken = token;
    this.clearComposition();
    return token;
  }

  private reevaluateBuffer(): boolean {
    const check = this.validator.validate(this.state.rawBuffer);
    this.state.structureCheck = check;

    const { score, shouldQueryCloud } = this.scorer.scoreSync({
      rawKeys: this.state.rawBuffer,
      structureCheck: check,
      previousLanguage: this.state.lastCommittedToken?.language,
      contextBefore: this.state.committedText,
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
      this.state.preeditText = raw;
      return;
    }

    const syllables = this.state.structureCheck?.syllables ?? [];
    const zhCandidates = this.userCache.rankZhCandidates(
      this.dictionary.lookupZhBySyllables(syllables)
    );

    if (zhCandidates.length > 0) {
      this.state.candidates = zhCandidates;
      this.state.selectedCandidateIndex = 0;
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
      this.state.preeditText = bopomofoText;
    }
  }

  private updatePreeditFromSelectedCandidate(): void {
    const selected = this.state.candidates[this.state.selectedCandidateIndex];
    if (!selected) {
      this.state.preeditText = this.state.rawBuffer;
      return;
    }

    // For incomplete Bopomofo prefixes, show converted Chinese for already-completed
    // leading syllables + Bopomofo symbols for the trailing incomplete syllable,
    // unless the user is explicitly navigating candidates.
    if (
      this.state.activeLanguage === 'zh' &&
      this.state.structureCheck?.status === 'VALID_PREFIX' &&
      !this.state.isSelectingCandidate
    ) {
      const syllables = this.state.structureCheck.syllables;
      if (syllables.length > 1) {
        const completedText = this.dictionary.segmentBestZh(syllables.slice(0, -1)).text;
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
        // Record homophone selection for the chosen word or trailing syllable character
        const targetText =
          chosen.bopomofo.includes(' ') ? chosen.text : chosen.text.slice(-1);
        this.userCache.recordZhSelection(chosen.bopomofo, targetText);
      }
    }

    const startIndex = this.state.committedText.length;
    this.state.committedText += outputText;
    const endIndex = this.state.committedText.length;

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
