import { describe, expect, it } from 'vitest';
import { formatSyllableWithTone } from '../src/core/keymap';
import { BopomofoValidator } from '../src/core/validator';

describe('Layer 1: BopomofoValidator', () => {
  const validator = new BopomofoValidator();

  describe('valid complete Bopomofo syllables', () => {
    it('parses single complete syllables with tones', () => {
      const ni = validator.validate('su3');
      expect(ni.status).toBe('VALID_COMPLETE');
      expect(ni.syllables).toHaveLength(1);
      expect(formatSyllableWithTone(ni.syllables[0])).toBe('ㄋㄧˇ');
      expect(ni.isAmbiguousWithEnglish).toBe(false);

      const wo = validator.validate('ji3');
      expect(wo.status).toBe('VALID_COMPLETE');
      expect(wo.syllables).toHaveLength(1);
      expect(formatSyllableWithTone(wo.syllables[0])).toBe('ㄨㄛˇ');
      expect(wo.isAmbiguousWithEnglish).toBe(false);

      const zhong = validator.validate('5j/ ');
      expect(zhong.status).toBe('VALID_COMPLETE');
      expect(zhong.syllables).toHaveLength(1);
      expect(formatSyllableWithTone(zhong.syllables[0])).toBe('ㄓㄨㄥˉ');
      expect(zhong.isAmbiguousWithEnglish).toBe(false);
    });

    it('parses multi-syllable Bopomofo sequences', () => {
      const nihao = validator.validate('su3cl3');
      expect(nihao.status).toBe('VALID_COMPLETE');
      expect(nihao.syllables.map(formatSyllableWithTone)).toEqual(['ㄋㄧˇ', 'ㄏㄠˇ']);
      expect(nihao.isAmbiguousWithEnglish).toBe(false);

      const bangwo = validator.validate('1; ji3');
      expect(bangwo.status).toBe('VALID_COMPLETE');
      expect(bangwo.syllables.map(formatSyllableWithTone)).toEqual(['ㄅㄤˉ', 'ㄨㄛˇ']);
    });
  });

  describe('valid Bopomofo prefixes', () => {
    it('recognizes incomplete prefixes that can still form valid syllables', () => {
      const zhongPrefix = validator.validate('5j/');
      expect(zhongPrefix.status).toBe('VALID_PREFIX');
      expect(zhongPrefix.syllables).toHaveLength(1);
      expect(formatSyllableWithTone(zhongPrefix.syllables[0])).toBe('ㄓㄨㄥ');
      expect(zhongPrefix.isAmbiguousWithEnglish).toBe(false);

      const jPrefix = validator.validate('r');
      expect(jPrefix.status).toBe('VALID_PREFIX');
      expect(formatSyllableWithTone(jPrefix.syllables[0])).toBe('ㄐ');

      const coPrefix = validator.validate('co');
      expect(coPrefix.status).toBe('VALID_PREFIX');
      expect(formatSyllableWithTone(coPrefix.syllables[0])).toBe('ㄏㄟ');
      expect(coPrefix.isAmbiguousWithEnglish).toBe(true);
    });
  });

  describe('invalid Bopomofo structures (deterministic English)', () => {
    it.each([
      ['code', 'initial after final without tone'],
      ['cod', 'initial after final without tone'],
      ['fix', 'invalid combination ㄑㄛ'],
      ['fi', 'early pruning of invalid ㄑㄛ'],
      ['ju', 'duplicate medial ㄨ+ㄧ'],
      ['qq', 'duplicate initial ㄆ+ㄆ'],
      ['us', 'backwards medial -> initial'],
      ['r3', 'ㄐ alone is not a valid base syllable'],
      ['3', 'leading tone key'],
      [' ', 'leading space tone key'],
      ['Su3', 'uppercase letter'],
      ['su@', 'non-DaChen symbol'],
      ['bug', 'invalid combination ㄖㄧㄕ'],
      ['git', 'invalid combination ㄕㄛㄔ'],
    ])('marks %s as INVALID_BOPOMOFO (%s)', (raw) => {
      const result = validator.validate(raw);
      expect(result.status).toBe('INVALID_BOPOMOFO');
      expect(result.syllables).toEqual([]);
      expect(result.isAmbiguousWithEnglish).toBe(false);
    });
  });

  describe('English-Bopomofo collision detection', () => {
    it.each([
      ['i ', 'ㄛˉ'],
      ['ai ', 'ㄇㄛˉ'],
      ['ru ', 'ㄐㄧˉ'],
      ['wu ', 'ㄊㄧˉ'],
      ['u3', 'ㄧˇ'],
      ['j3', 'ㄨˇ'],
      ['m3', 'ㄩˇ'],
    ])('flags %s (%s) as VALID_COMPLETE and ambiguous with English', (raw, expectedSyllable) => {
      const result = validator.validate(raw);
      expect(result.status).toBe('VALID_COMPLETE');
      expect(formatSyllableWithTone(result.syllables[0])).toBe(expectedSyllable);
      expect(result.isAmbiguousWithEnglish).toBe(true);
    });
  });

  describe('performance budget', () => {
    it('executes single validation in well under 1ms', () => {
      const samples = ['su3', '5j/', 'ji3', 'code', 'fix', 'ju', 'qq', 'i ', 'ai ', 'ru ', 'wu ', 'u3'];
      // Warm up
      for (const s of samples) {
        validator.validate(s);
      }

      const iterations = 1000;
      const start = performance.now();
      for (let i = 0; i < iterations; i++) {
        validator.validate(samples[i % samples.length]);
      }
      const avgMs = (performance.now() - start) / iterations;

      expect(avgMs).toBeLessThan(1);
    });
  });
});
