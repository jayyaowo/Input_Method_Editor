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
   * Greedy longest-match phrase segmentation for a sequence of complete Bopomofo syllables.
   * E.g. [ㄐㄧㄣˉ, ㄊㄧㄢˉ, ㄊㄧㄢˉ, ㄑㄧˋ] -> "今天天氣".
   */
  public segmentBestZh(syllables: BopomofoSyllable[]): { text: string; avgFreq: number } {
    if (syllables.length === 0) {
      return { text: '', avgFreq: 0 };
    }

    const keys = syllables.map(formatSyllableWithTone);
    const parts: string[] = [];
    let freqSum = 0;
    let count = 0;
    let i = 0;

    while (i < keys.length) {
      let matched = false;
      const maxLen = Math.min(MAX_PHRASE_LEN, keys.length - i);

      for (let len = maxLen; len >= 1; len--) {
        const subKey = keys.slice(i, i + len).join(' ');
        const entries = this.zhMap.get(subKey);
        if (entries && entries.length > 0) {
          parts.push(entries[0].text);
          freqSum += entries[0].freq;
          count++;
          i += len;
          matched = true;
          break;
        }
      }

      if (!matched) {
        parts.push(keys[i]);
        i++;
      }
    }

    return {
      text: parts.join(''),
      avgFreq: count > 0 ? Math.round(freqSum / count) : 0,
    };
  }

  public lookupZhBySyllables(syllables: BopomofoSyllable[], limit = 9): CandidateItem[] {
    if (syllables.length === 0) {
      return [];
    }

    const last = syllables[syllables.length - 1];
    const isComplete = Boolean(last.tone);

    // 1. Complete syllables (1 or more)
    if (isComplete) {
      const fullKey = syllables.map(formatSyllableWithTone).join(' ');
      const exactEntries = this.zhMap.get(fullKey);
      const results: CandidateItem[] = [];
      const seen = new Set<string>();

      if (exactEntries) {
        for (const e of exactEntries) {
          if (!seen.has(e.text)) {
            seen.add(e.text);
            results.push({
              text: e.text,
              bopomofo: fullKey,
              language: 'zh',
              score: Math.min(1, e.freq / MAX_FREQ),
            });
          }
        }
      }

      // 2. Multi-syllable segmentation + homophone expansion for the trailing syllable
      if (syllables.length > 1) {
        const segmented = this.segmentBestZh(syllables);
        if (segmented.text && !seen.has(segmented.text)) {
          seen.add(segmented.text);
          results.push({
            text: segmented.text,
            bopomofo: fullKey,
            language: 'zh',
            score: Math.min(1, (segmented.avgFreq * 0.95) / MAX_FREQ),
          });
        }

        // Expand homophone options for the last syllable so users can pick homophones in multi-syllable input
        const prefixSyllables = syllables.slice(0, -1);
        const prefixText = this.segmentBestZh(prefixSyllables).text;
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
              bopomofo: lastKey,
              language: 'zh',
              score: Math.min(1, (entry.freq * 0.85) / MAX_FREQ),
            });
          }
        }
      }

      return results.slice(0, limit);
    }

    // 3. Incomplete trailing syllable (prefix preview across all tones)
    const completedPrefix = syllables.length > 1 ? this.segmentBestZh(syllables.slice(0, -1)).text : '';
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
