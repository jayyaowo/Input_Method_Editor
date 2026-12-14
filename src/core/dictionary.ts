import zhDictionaryData from '../../data/zh-dictionary.json';
import enDictionaryData from '../../data/en-dictionary.json';
import { formatSyllableBase, formatSyllableWithTone } from './keymap';
import type { BopomofoSyllable, CandidateItem, ZhDictionaryEntry } from './types';

export interface DictionaryOptions {
  zhDict?: Record<string, ZhDictionaryEntry[]>;
  enDict?: Record<string, number>;
}

const MAX_FREQ = 10000;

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

  public lookupZhBySyllables(syllables: BopomofoSyllable[], limit = 9): CandidateItem[] {
    if (syllables.length === 0) {
      return [];
    }

    const last = syllables[syllables.length - 1];
    const isComplete = Boolean(last.tone);

    // 1. Exact full sequence match (handles single syllable and multi-syllable phrases)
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

      // 2. Fallback composition for multi-syllable input not stored as a phrase
      if (syllables.length > 1) {
        const composedChars: string[] = [];
        let minFreq = MAX_FREQ;
        let allMatched = true;

        for (const syl of syllables) {
          const singleEntries = this.zhMap.get(formatSyllableWithTone(syl));
          if (!singleEntries || singleEntries.length === 0) {
            allMatched = false;
            break;
          }
          composedChars.push(singleEntries[0].text);
          minFreq = Math.min(minFreq, singleEntries[0].freq);
        }

        if (allMatched) {
          const composedText = composedChars.join('');
          if (!seen.has(composedText)) {
            seen.add(composedText);
            results.push({
              text: composedText,
              bopomofo: fullKey,
              language: 'zh',
              score: Math.min(1, (minFreq * 0.9) / MAX_FREQ),
            });
          }
        }
      }

      return results.slice(0, limit);
    }

    // 3. Incomplete single-syllable prefix preview (matches across all tones)
    if (syllables.length === 1) {
      const base = formatSyllableBase(last);
      const baseMatches = this.zhByBase.get(base) ?? [];
      const results: CandidateItem[] = [];
      const seen = new Set<string>();

      for (const item of baseMatches) {
        if (!seen.has(item.entry.text)) {
          seen.add(item.entry.text);
          results.push({
            text: item.entry.text,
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

    return [];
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
