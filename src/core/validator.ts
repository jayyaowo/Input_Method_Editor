import validSyllablesData from '../../data/valid-bopomofo-syllables.json';
import enDictionaryData from '../../data/en-dictionary.json';
import { formatSyllableBase, lookupDaChenKey } from './keymap';
import type { BopomofoSyllable, StructureCheckResult } from './types';

export interface ValidatorOptions {
  validBaseSyllables?: Iterable<string>;
  englishWords?: Iterable<string>;
}

const DEFAULT_BASE_SYLLABLES: ReadonlySet<string> = new Set(validSyllablesData.baseSyllables);
const DEFAULT_PREFIX_SET: ReadonlySet<string> = buildPrefixSet(DEFAULT_BASE_SYLLABLES);

const DEFAULT_EN_WORDS: ReadonlySet<string> = new Set(
  Object.keys(enDictionaryData).map((w) => w.toLowerCase())
);
const DEFAULT_EN_PREFIXES: ReadonlySet<string> = buildPrefixSet(DEFAULT_EN_WORDS);

function buildPrefixSet(words: Iterable<string>): Set<string> {
  const prefixes = new Set<string>();
  for (const word of words) {
    for (let i = 1; i <= word.length; i++) {
      prefixes.add(word.slice(0, i));
    }
  }
  return prefixes;
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class BopomofoValidator {
  private readonly baseSyllables: ReadonlySet<string>;
  private readonly basePrefixes: ReadonlySet<string>;
  private readonly enWords: ReadonlySet<string>;
  private readonly enPrefixes: ReadonlySet<string>;

  constructor(options?: ValidatorOptions) {
    if (options?.validBaseSyllables) {
      this.baseSyllables = new Set(options.validBaseSyllables);
      this.basePrefixes = buildPrefixSet(this.baseSyllables);
    } else {
      this.baseSyllables = DEFAULT_BASE_SYLLABLES;
      this.basePrefixes = DEFAULT_PREFIX_SET;
    }

    if (options?.englishWords) {
      this.enWords = new Set(Array.from(options.englishWords, (w) => w.toLowerCase()));
      this.enPrefixes = buildPrefixSet(this.enWords);
    } else {
      this.enWords = DEFAULT_EN_WORDS;
      this.enPrefixes = DEFAULT_EN_PREFIXES;
    }
  }

  /**
   * Layer 1 deterministic Bopomofo structure check.
   * Enforces: [initial(0..1)] -> [medial(0..1)] -> [final(0..1)] -> [tone(space/3/4/6/7)]
   * and validates against the standard Mandarin valid syllable table.
   */
  public validate(rawBuffer: string): StructureCheckResult {
    const start = nowMs();

    if (rawBuffer.length === 0) {
      return {
        status: 'VALID_PREFIX',
        syllables: [],
        isAmbiguousWithEnglish: false,
        latencyMs: nowMs() - start,
      };
    }

    const syllables: BopomofoSyllable[] = [];
    let current: BopomofoSyllable | null = null;
    // Stage within current syllable: 0=empty, 1=initial, 2=medial, 3=final
    let stage = 0;

    for (let i = 0; i < rawBuffer.length; i++) {
      const ch = rawBuffer[i];

      // Uppercase letters or non-DaChen characters immediately invalidate Bopomofo
      if (ch >= 'A' && ch <= 'Z') {
        return this.invalidResult(start);
      }

      const mapping = lookupDaChenKey(ch);
      if (!mapping) {
        return this.invalidResult(start);
      }

      if (mapping.category === 'tone') {
        if (!current) {
          // Cannot start a syllable with a tone key
          return this.invalidResult(start);
        }
        const base = formatSyllableBase(current);
        if (!this.baseSyllables.has(base)) {
          return this.invalidResult(start);
        }
        current.tone = mapping.tone;
        current.rawKeys += ch;
        syllables.push(current);
        current = null;
        stage = 0;
        continue;
      }

      const nextStage =
        mapping.category === 'initial' ? 1 : mapping.category === 'medial' ? 2 : 3;

      if (!current) {
        current = { rawKeys: '' };
        stage = 0;
      }

      // Strictly increasing order within a syllable (no duplicate category, no backwards transition)
      if (nextStage <= stage) {
        return this.invalidResult(start);
      }

      if (mapping.category === 'initial') {
        current.initial = mapping.symbol;
      } else if (mapping.category === 'medial') {
        current.medial = mapping.symbol;
      } else {
        current.final = mapping.symbol;
      }
      current.rawKeys += ch;
      stage = nextStage;

      // Early pruning: check if current partial syllable can still form any valid Mandarin syllable
      const base = formatSyllableBase(current);
      if (!this.basePrefixes.has(base)) {
        return this.invalidResult(start);
      }
    }

    if (current) {
      syllables.push(current);
      return {
        status: 'VALID_PREFIX',
        syllables,
        isAmbiguousWithEnglish: this.checkEnglishAmbiguity(rawBuffer, false),
        latencyMs: nowMs() - start,
      };
    }

    return {
      status: 'VALID_COMPLETE',
      syllables,
      isAmbiguousWithEnglish: this.checkEnglishAmbiguity(rawBuffer, true),
      latencyMs: nowMs() - start,
    };
  }

  private invalidResult(start: number): StructureCheckResult {
    return {
      status: 'INVALID_BOPOMOFO',
      syllables: [],
      isAmbiguousWithEnglish: false,
      latencyMs: nowMs() - start,
    };
  }

  private checkEnglishAmbiguity(rawBuffer: string, isComplete: boolean): boolean {
    const lower = rawBuffer.toLowerCase();
    const hasTrailingSpace = lower.endsWith(' ');
    const trimmed = lower.trimEnd();

    if (trimmed.length === 0) {
      return false;
    }

    // Only ASCII letters/digits/spaces can be English words/identifiers
    if (!/^[a-z0-9 ]+$/.test(trimmed)) {
      return false;
    }

    const parts = trimmed.split(/\s+/);
    for (let i = 0; i < parts.length; i++) {
      const token = parts[i];
      const isLast = i === parts.length - 1;

      if (!isLast || hasTrailingSpace || isComplete) {
        if (!this.enWords.has(token)) {
          return false;
        }
      } else {
        if (!this.enWords.has(token) && !this.enPrefixes.has(token)) {
          return false;
        }
      }
    }

    return true;
  }
}

export const defaultValidator = new BopomofoValidator();
