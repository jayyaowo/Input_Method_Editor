import type { BopomofoSyllable, ToneNumber } from './types';

export type BopomofoKeyCategory = 'initial' | 'medial' | 'final' | 'tone';

export interface DaChenKeyMapping {
  key: string;
  category: BopomofoKeyCategory;
  symbol: string;
  tone?: ToneNumber;
}

/** 21 initials (聲母) on standard Taiwan DaChen (大千) keyboard */
export const INITIAL_KEYS: Readonly<Record<string, string>> = {
  '1': 'ㄅ',
  q: 'ㄆ',
  a: 'ㄇ',
  z: 'ㄈ',
  '2': 'ㄉ',
  w: 'ㄊ',
  s: 'ㄋ',
  x: 'ㄌ',
  e: 'ㄍ',
  d: 'ㄎ',
  c: 'ㄏ',
  r: 'ㄐ',
  f: 'ㄑ',
  v: 'ㄒ',
  '5': 'ㄓ',
  t: 'ㄔ',
  g: 'ㄕ',
  b: 'ㄖ',
  y: 'ㄗ',
  h: 'ㄘ',
  n: 'ㄙ',
};

/** 3 medials (介音) on standard Taiwan DaChen keyboard */
export const MEDIAL_KEYS: Readonly<Record<string, string>> = {
  u: 'ㄧ',
  j: 'ㄨ',
  m: 'ㄩ',
};

/** 13 finals (韻母) on standard Taiwan DaChen keyboard */
export const FINAL_KEYS: Readonly<Record<string, string>> = {
  '8': 'ㄚ',
  i: 'ㄛ',
  k: 'ㄜ',
  ',': 'ㄝ',
  '9': 'ㄞ',
  o: 'ㄟ',
  l: 'ㄠ',
  '.': 'ㄡ',
  '0': 'ㄢ',
  p: 'ㄣ',
  ';': 'ㄤ',
  '/': 'ㄥ',
  '-': 'ㄦ',
};

/** 5 tone keys (聲調) on standard Taiwan DaChen keyboard */
export const TONE_KEYS: Readonly<Record<string, { tone: ToneNumber; mark: string }>> = {
  ' ': { tone: '1', mark: 'ˉ' },
  '6': { tone: '2', mark: 'ˊ' },
  '3': { tone: '3', mark: 'ˇ' },
  '4': { tone: '4', mark: 'ˋ' },
  '7': { tone: '5', mark: '˙' },
};

export const TONE_MARKS: Readonly<Record<ToneNumber, string>> = {
  '1': 'ˉ',
  '2': 'ˊ',
  '3': 'ˇ',
  '4': 'ˋ',
  '5': '˙',
};

const KEY_LOOKUP = new Map<string, DaChenKeyMapping>();

for (const [key, symbol] of Object.entries(INITIAL_KEYS)) {
  KEY_LOOKUP.set(key, { key, category: 'initial', symbol });
}
for (const [key, symbol] of Object.entries(MEDIAL_KEYS)) {
  KEY_LOOKUP.set(key, { key, category: 'medial', symbol });
}
for (const [key, symbol] of Object.entries(FINAL_KEYS)) {
  KEY_LOOKUP.set(key, { key, category: 'final', symbol });
}
for (const [key, info] of Object.entries(TONE_KEYS)) {
  KEY_LOOKUP.set(key, { key, category: 'tone', symbol: info.mark, tone: info.tone });
}

export function lookupDaChenKey(key: string): DaChenKeyMapping | undefined {
  return KEY_LOOKUP.get(key);
}

export function formatSyllableBase(syllable: Pick<BopomofoSyllable, 'initial' | 'medial' | 'final'>): string {
  return `${syllable.initial ?? ''}${syllable.medial ?? ''}${syllable.final ?? ''}`;
}

export function formatSyllableWithTone(syllable: BopomofoSyllable): string {
  const base = formatSyllableBase(syllable);
  if (!syllable.tone) {
    return base;
  }
  return `${base}${TONE_MARKS[syllable.tone]}`;
}
