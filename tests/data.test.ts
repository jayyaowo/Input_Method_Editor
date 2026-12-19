import { describe, expect, it } from 'vitest';
import validSyllables from '../data/valid-bopomofo-syllables.json';
import zhDict from '../data/zh-dictionary.json';
import enDict from '../data/en-dictionary.json';

describe('Base IME data files', () => {
  it('loads valid-bopomofo-syllables.json with standard Mandarin syllables', () => {
    expect(Array.isArray(validSyllables.baseSyllables)).toBe(true);
    expect(validSyllables.baseSyllables.length).toBeGreaterThanOrEqual(400);

    const syllableSet = new Set(validSyllables.baseSyllables);
    expect(syllableSet.size).toBe(validSyllables.baseSyllables.length);
    expect(syllableSet.has('ㄋㄧ')).toBe(true);
    expect(syllableSet.has('ㄨㄛ')).toBe(true);
    expect(syllableSet.has('ㄓㄨㄥ')).toBe(true);
    expect(syllableSet.has('ㄇㄛ')).toBe(true);
    expect(syllableSet.has('ㄐㄧ')).toBe(true);
    expect(validSyllables.toneMarks).toEqual({
      '1': 'ˉ',
      '2': 'ˊ',
      '3': 'ˇ',
      '4': 'ˋ',
      '5': '˙',
    });
  });

  it('loads zh-dictionary.json with valid entries and collision syllables', () => {
    const entries = Object.entries(zhDict);
    expect(entries.length).toBeGreaterThan(80);

    for (const [key, list] of entries) {
      expect(key.length).toBeGreaterThan(0);
      expect(Array.isArray(list)).toBe(true);
      expect(list.length).toBeGreaterThan(0);
      for (const item of list) {
        expect(typeof item.text).toBe('string');
        expect(item.text.length).toBeGreaterThan(0);
        expect(typeof item.freq).toBe('number');
        expect(item.freq).toBeGreaterThan(0);
      }
    }

    expect(zhDict['ㄋㄧˇ'][0].text).toBe('你');
    expect(zhDict['ㄨㄛˇ'][0].text).toBe('我');
    expect(zhDict['ㄛˉ'][0].text).toBe('喔');
    expect(zhDict['ㄇㄛˉ'][0].text).toBe('摸');
    expect(zhDict['ㄐㄧˉ'][0].text).toBe('機');
  });

  it('loads en-dictionary.json with 5,000+ English words, dev terms, and collision words', () => {
    const entries = Object.entries(enDict);
    expect(entries.length).toBeGreaterThanOrEqual(5000);

    for (const [word, freq] of entries) {
      expect(word).toBe(word.toLowerCase());
      expect(typeof freq).toBe('number');
      expect(freq).toBeGreaterThan(0);
    }

    expect(enDict.i).toBeGreaterThan(0);
    expect(enDict.ai).toBeGreaterThan(0);
    expect(enDict.fix).toBeGreaterThan(0);
    expect(enDict.bug).toBeGreaterThan(0);
    expect(enDict.u3).toBeGreaterThan(0);
    expect(enDict.typescript).toBeGreaterThan(0);
    expect(enDict.refactor).toBeGreaterThan(0);
    expect(enDict.co).toBeGreaterThan(0);
    expect(enDict.up).toBeGreaterThan(0);
  });
});
