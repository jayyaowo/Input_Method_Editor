import zhDictionaryData from '../../data/zh-dictionary.json';
import enDictionaryData from '../../data/en-dictionary.json';
import { formatSyllableBase, formatSyllableWithTone } from './keymap';
import type { BopomofoSyllable, CandidateItem, ZhDictionaryEntry } from './types';

export interface DictionaryOptions {
  zhDict?: Record<string, ZhDictionaryEntry[]>;
  enDict?: Record<string, number>;
}

const MAX_FREQ = 10000;
const MAX_PHRASE_LEN = 4;
const DEFAULT_CANDIDATE_LIMIT = 36;

const PHRASE_LEN_BONUS: Readonly<Record<number, number>> = {
  1: 0,
  2: 0.45,
  3: 0.85,
  4: 1.25,
};

export class LocalDictionary {
  private readonly zhMap: Map<string, ZhDictionaryEntry[]>;
  private readonly zhByBase: Map<string, { bopomofo: string; entry: ZhDictionaryEntry }[]>;
  private readonly enMap: Map<string, number>;
  private readonly enPrefixMaxFreq: Map<string, number>;

  constructor(options?: DictionaryOptions) {
    const rawZh = options?.zhDict ?? (zhDictionaryData as Record<string, ZhDictionaryEntry[]>);
    const rawEn = options?.enDict ?? (enDictionaryData as Record<string, number>);

    this.zhMap = new Map();
    this.zhByBase = new Map();

    for (const [bopomofoKey, entries] of Object.entries(rawZh)) {
      const sorted = [...entries].sort((a, b) => b.freq - a.freq);
      this.zhMap.set(bopomofoKey, sorted);

      // Index single-syllable entries by tone-stripped base for prefix preview
      if (!bopomofoKey.includes(' ')) {
        const base = bopomofoKey.replace(/[ˉˊˇˋ˙]$/, '');
        const list = this.zhByBase.get(base) ?? [];
        for (const entry of sorted) {
          list.push({ bopomofo: bopomofoKey, entry });
        }
        this.zhByBase.set(base, list);
      }
    }

    for (const list of this.zhByBase.values()) {
      list.sort((a, b) => b.entry.freq - a.entry.freq);
    }

    this.enMap = new Map();
    this.enPrefixMaxFreq = new Map();
    for (const [word, freq] of Object.entries(rawEn)) {
      const lower = word.toLowerCase();
      this.enMap.set(lower, freq);
      for (let i = 1; i <= lower.length; i++) {
        const prefix = lower.slice(0, i);
        const prev = this.enPrefixMaxFreq.get(prefix) ?? 0;
        if (freq > prev) {
          this.enPrefixMaxFreq.set(prefix, freq);
        }
      }
    }
  }

  public lookupZhByBopomofo(bopomofoKey: string): ZhDictionaryEntry[] {
    return this.zhMap.get(bopomofoKey) ?? [];
  }

  /**
   * Dynamic Programming (Viterbi maximum log-frequency path) phrase segmentation for a
   * sequence of complete Bopomofo syllables, optionally respecting user-pinned overrides
   * (e.g., when user moves Left/Right inside preedit to pick a specific character/word at index i).
   */
  public segmentBestZh(
    syllables: BopomofoSyllable[],
    pinnedOverrides?: ReadonlyMap<number, { text: string; spanLength: number }>
  ): { text: string; avgFreq: number; charBySyllable: string[] } {
    const n = syllables.length;
    if (n === 0) {
      return { text: '', avgFreq: 0, charBySyllable: [] };
    }

    // If user pinned specific syllable spans, split around pinned spans and DP-segment free ranges
    if (pinnedOverrides && pinnedOverrides.size > 0) {
      const parts: string[] = [];
      const charBySyllable: string[] = [];
      let freqSum = 0;
      let freqCount = 0;
      let idx = 0;

      while (idx < n) {
        const pin = pinnedOverrides.get(idx);
        if (pin && pin.spanLength >= 1 && idx + pin.spanLength <= n) {
          parts.push(pin.text);
          const chars = Array.from(pin.text);
          for (let k = 0; k < pin.spanLength; k++) {
            charBySyllable.push(chars[k] ?? pin.text);
          }
          freqSum += 9000 * pin.spanLength;
          freqCount += pin.spanLength;
          idx += pin.spanLength;
          continue;
        }

        // Collect contiguous unpinned completed syllables
        let nextPin = idx;
        while (nextPin < n && !pinnedOverrides.has(nextPin) && syllables[nextPin].tone) {
          nextPin++;
        }

        if (nextPin > idx) {
          const sub = this.segmentBestZh(syllables.slice(idx, nextPin));
          parts.push(sub.text);
          charBySyllable.push(...sub.charBySyllable);
          freqSum += sub.avgFreq * (nextPin - idx);
          freqCount += nextPin - idx;
          idx = nextPin;
        } else {
          // Incomplete trailing syllable without tone
          const rawSym = formatSyllableWithTone(syllables[idx]);
          parts.push(rawSym);
          charBySyllable.push(rawSym);
          idx++;
        }
      }

      return {
        text: parts.join(''),
        avgFreq: freqCount > 0 ? Math.round(freqSum / freqCount) : 0,
        charBySyllable,
      };
    }

    const keys = syllables.map(formatSyllableWithTone);
    const dpScore = new Array<number>(n + 1).fill(-Infinity);
    const dpPrev = new Array<number>(n + 1).fill(0);
    const dpText = new Array<string>(n + 1).fill('');
    const dpFreq = new Array<number>(n + 1).fill(0);

    dpScore[0] = 0;

    for (let end = 1; end <= n; end++) {
      const maxLen = Math.min(MAX_PHRASE_LEN, end);
      for (let len = 1; len <= maxLen; len++) {
        const start = end - len;
        if (dpScore[start] === -Infinity) {
          continue;
        }

        const subKey = keys.slice(start, end).join(' ');
        const entries = this.zhMap.get(subKey);

        if (entries && entries.length > 0) {
          const top = entries[0];
          const normProb = Math.max(1e-4, top.freq / MAX_FREQ);
          const stepScore = len * Math.log(normProb) + (PHRASE_LEN_BONUS[len] ?? 0);
          const candidateScore = dpScore[start] + stepScore;

          if (candidateScore > dpScore[end]) {
            dpScore[end] = candidateScore;
            dpPrev[end] = start;
            dpText[end] = top.text;
            dpFreq[end] = top.freq;
          }
        } else if (len === 1) {
          const fallbackScore = dpScore[start] + Math.log(1e-4);
          if (fallbackScore > dpScore[end]) {
            dpScore[end] = fallbackScore;
            dpPrev[end] = start;
            dpText[end] = keys[start];
            dpFreq[end] = 0;
          }
        }
      }
    }

    const segments: { text: string; len: number }[] = [];
    let weightedFreqSum = 0;
    let totalSyllablesMatched = 0;
    let cur = n;

    while (cur > 0) {
      const prev = dpPrev[cur];
      const len = cur - prev;
      segments.push({ text: dpText[cur], len });
      if (dpFreq[cur] > 0) {
        weightedFreqSum += dpFreq[cur] * len;
        totalSyllablesMatched += len;
      }
      cur = prev;
    }

    segments.reverse();

    const charBySyllable: string[] = [];
    for (const seg of segments) {
      if (seg.len === 1) {
        charBySyllable.push(seg.text);
      } else {
        const chars = Array.from(seg.text);
        for (let k = 0; k < seg.len; k++) {
          charBySyllable.push(chars[k] ?? seg.text);
        }
      }
    }

    return {
      text: segments.map((s) => s.text).join(''),
      avgFreq:
        totalSyllablesMatched > 0
          ? Math.round(weightedFreqSum / totalSyllablesMatched)
          : 0,
      charBySyllable,
    };
  }

  /**
   * Looks up multi-character phrase & single-character homophone candidates starting at
   * `targetIndex` within `syllables` (for Left/Right per-character editing inside preedit).
   */
  public lookupZhAtSyllableIndex(
    syllables: BopomofoSyllable[],
    targetIndex: number,
    limit = DEFAULT_CANDIDATE_LIMIT
  ): CandidateItem[] {
    if (targetIndex < 0 || targetIndex >= syllables.length) {
      return [];
    }

    const target = syllables[targetIndex];
    const results: CandidateItem[] = [];
    const seen = new Set<string>();

    if (!target.tone) {
      const base = formatSyllableBase(target);
      const baseMatches = this.zhByBase.get(base) ?? [];
      for (const item of baseMatches) {
        if (!seen.has(item.entry.text)) {
          seen.add(item.entry.text);
          results.push({
            text: item.entry.text,
            memoryText: item.entry.text,
            bopomofo: item.bopomofo,
            spanLength: 1,
            language: 'zh',
            score: Math.min(1, item.entry.freq / MAX_FREQ),
          });
          if (results.length >= limit) {
            break;
          }
        }
      }
      return results;
    }

    // 1. Multi-syllable phrases starting at targetIndex (longest first: 4 -> 2)
    let maxCompletedLen = 0;
    while (
      targetIndex + maxCompletedLen < syllables.length &&
      maxCompletedLen < MAX_PHRASE_LEN &&
      Boolean(syllables[targetIndex + maxCompletedLen].tone)
    ) {
      maxCompletedLen++;
    }

    for (let len = maxCompletedLen; len >= 2; len--) {
      const subKey = syllables
        .slice(targetIndex, targetIndex + len)
        .map(formatSyllableWithTone)
        .join(' ');
      const entries = this.zhMap.get(subKey) ?? [];
      for (const entry of entries) {
        if (!seen.has(entry.text)) {
          seen.add(entry.text);
          results.push({
            text: entry.text,
            memoryText: entry.text,
            bopomofo: subKey,
            spanLength: len,
            language: 'zh',
            score: Math.min(1, entry.freq / MAX_FREQ),
          });
        }
      }
    }

    // 2. Single-character homophones at targetIndex
    const singleKey = formatSyllableWithTone(target);
    const singleEntries = this.zhMap.get(singleKey) ?? [];
    for (const entry of singleEntries) {
      if (!seen.has(entry.text)) {
        seen.add(entry.text);
        results.push({
          text: entry.text,
          memoryText: entry.text,
          bopomofo: singleKey,
          spanLength: 1,
          language: 'zh',
          score: Math.min(1, (entry.freq * 0.92) / MAX_FREQ),
        });
        if (results.length >= limit) {
          break;
        }
      }
    }

    return results.slice(0, limit);
  }

  public lookupZhBySyllables(
    syllables: BopomofoSyllable[],
    limit = DEFAULT_CANDIDATE_LIMIT,
    pinnedOverrides?: ReadonlyMap<number, { text: string; spanLength: number }>
  ): CandidateItem[] {
    if (syllables.length === 0) {
      return [];
    }

    const last = syllables[syllables.length - 1];
    const isComplete = Boolean(last.tone);

    // 1. Complete syllables (1 or more)
    if (isComplete) {
      const fullKey = syllables.map(formatSyllableWithTone).join(' ');
      const results: CandidateItem[] = [];
      const seen = new Set<string>();

      // If user has pinned overrides on some syllables, place the pinned DP segmentation first
      if (pinnedOverrides && pinnedOverrides.size > 0) {
        const pinnedSeg = this.segmentBestZh(syllables, pinnedOverrides);
        if (pinnedSeg.text) {
          seen.add(pinnedSeg.text);
          results.push({
            text: pinnedSeg.text,
            memoryText: pinnedSeg.text,
            bopomofo: fullKey,
            language: 'zh',
            score: 1,
          });
        }
      }

      const exactEntries = this.zhMap.get(fullKey);
      if (exactEntries) {
        for (const e of exactEntries) {
          if (!seen.has(e.text)) {
            seen.add(e.text);
            results.push({
              text: e.text,
              memoryText: e.text,
              bopomofo: fullKey,
              language: 'zh',
              score: Math.min(1, e.freq / MAX_FREQ),
            });
          }
        }
      }

      // 2. Multi-syllable DP segmentation + homophone expansion for the trailing syllable
      if (syllables.length > 1) {
        const segmented = this.segmentBestZh(syllables, pinnedOverrides);
        if (segmented.text && !seen.has(segmented.text)) {
          seen.add(segmented.text);
          results.push({
            text: segmented.text,
            memoryText: segmented.text,
            bopomofo: fullKey,
            language: 'zh',
            score: Math.min(1, (segmented.avgFreq * 0.95) / MAX_FREQ),
          });
        }

        // Expand homophone options for the last syllable (unless last syllable itself is pinned)
        if (!pinnedOverrides?.has(syllables.length - 1)) {
          const prefixSyllables = syllables.slice(0, -1);
          const prefixText = this.segmentBestZh(prefixSyllables, pinnedOverrides).text;
          const lastKey = formatSyllableWithTone(last);
          const lastEntries = this.zhMap.get(lastKey) ?? [];

          for (const entry of lastEntries) {
            if (results.length >= limit) {
              break;
            }
            const combined = `${prefixText}${entry.text}`;
            if (!seen.has(combined)) {
              seen.add(combined);
              results.push({
                text: combined,
                memoryText: entry.text, // <-- Exact single char for Layer 1.5 homophone memory!
                bopomofo: lastKey,
                language: 'zh',
                score: Math.min(1, (entry.freq * 0.85) / MAX_FREQ),
              });
            }
          }
        }
      }

      return results.slice(0, limit);
    }

    // 3. Incomplete trailing syllable (prefix preview across all tones)
    const completedPrefix =
      syllables.length > 1
        ? this.segmentBestZh(syllables.slice(0, -1), pinnedOverrides).text
        : '';
    const base = formatSyllableBase(last);
    const baseMatches = this.zhByBase.get(base) ?? [];
    const results: CandidateItem[] = [];
    const seen = new Set<string>();

    for (const item of baseMatches) {
      const text = `${completedPrefix}${item.entry.text}`;
      if (!seen.has(text)) {
        seen.add(text);
        results.push({
          text,
          memoryText: item.entry.text,
          bopomofo: item.bopomofo,
          language: 'zh',
          score: Math.min(1, item.entry.freq / MAX_FREQ),
        });
        if (results.length >= limit) {
          break;
        }
      }
    }

    return results;
  }

  public getZhTopFrequency(syllables: BopomofoSyllable[]): number {
    const candidates = this.lookupZhBySyllables(syllables, 1);
    if (candidates.length === 0) {
      return 0;
    }
    return Math.round(candidates[0].score * MAX_FREQ);
  }

  public hasEnWord(word: string): boolean {
    return this.enMap.has(word.trim().toLowerCase());
  }

  public getEnFrequency(rawKeys: string): number {
    const hasTrailingSpace = rawKeys.endsWith(' ');
    const trimmed = rawKeys.trimEnd().toLowerCase();
    if (trimmed.length === 0) {
      return 0;
    }

    const exact = this.enMap.get(trimmed);
    if (exact !== undefined) {
      return exact;
    }

    if (!hasTrailingSpace) {
      const prefixFreq = this.enPrefixMaxFreq.get(trimmed);
      if (prefixFreq !== undefined) {
        return Math.round(prefixFreq * 0.55);
      }
    }

    return 0;
  }
}

export const defaultDictionary = new LocalDictionary();
