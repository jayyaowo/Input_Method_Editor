import { describe, expect, it } from 'vitest';
import { IMEStateMachine } from '../src/core/engine';
import { MemoryStorageAdapter } from '../src/core/user-cache';

function typeKeys(engine: IMEStateMachine, keys: string[]): void {
  for (const key of keys) {
    engine.processKey({ key });
  }
}

describe('IMEStateMachine (Core Engine)', () => {
  it('handles mixed Chinese-English sentence "幫我 fix 這個 bug" without switching IME', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // 幫我 -> 1; (ㄅㄤˉ) + ji3 (ㄨㄛˇ) + Space
    typeKeys(engine, ['1', ';', ' ', 'j', 'i', '3', ' ']);
    expect(engine.getState().committedText).toBe('幫我');

    // Space before English word
    engine.processKey({ key: ' ' });
    // fix + Space
    typeKeys(engine, ['f', 'i', 'x', ' ']);
    expect(engine.getState().committedText).toBe('幫我 fix ');

    // 這個 -> 5k4 (ㄓㄜˋ) + ek7 (ㄍㄜ˙) + Space
    typeKeys(engine, ['5', 'k', '4', 'e', 'k', '7', ' ']);
    expect(engine.getState().committedText).toBe('幫我 fix 這個');

    // Space + bug + Enter
    engine.processKey({ key: ' ' });
    typeKeys(engine, ['b', 'u', 'g', 'Enter']);
    expect(engine.getState().committedText).toBe('幫我 fix 這個 bug');
  });

  it('restores Bopomofo detection when Backspace rolls back an invalid English typo', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "ru" -> valid Bopomofo prefix (ㄐㄧ), local score favors zh ("機")
    typeKeys(engine, ['r', 'u']);
    expect(engine.getState().activeLanguage).toBe('zh');
    expect(engine.getState().structureCheck?.status).toBe('VALID_PREFIX');

    // Mistype "n" -> "run" is INVALID_BOPOMOFO -> switches immediately to English
    engine.processKey({ key: 'n' });
    expect(engine.getState().activeLanguage).toBe('en');
    expect(engine.getState().preeditText).toBe('run');

    // Backspace -> back to "ru", restores Bopomofo detection
    engine.processKey({ key: 'Backspace' });
    expect(engine.getState().rawBuffer).toBe('ru');
    expect(engine.getState().activeLanguage).toBe('zh');
    expect(engine.getState().structureCheck?.status).toBe('VALID_PREFIX');
  });

  it('clears only the composition buffer on Escape without modifying committedText', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    typeKeys(engine, ['s', 'u', '3', ' ']);
    expect(engine.getState().committedText).toBe('你');

    typeKeys(engine, ['c', 'o', 'd']);
    expect(engine.getState().rawBuffer).toBe('cod');

    engine.processKey({ key: 'Escape' });
    expect(engine.getState().rawBuffer).toBe('');
    expect(engine.getState().preeditText).toBe('');
    expect(engine.getState().committedText).toBe('你');
  });

  it('supports homophone candidate navigation, number selection, and Layer 1.5 selection memory', () => {
    const storage = new MemoryStorageAdapter();
    const engine = new IMEStateMachine({ storage });

    // Type "ru " (ㄐㄧˉ): candidates are 機, 基, 積, 雞
    typeKeys(engine, ['r', 'u', ' ']);
    expect(engine.getState().candidates.map((c) => c.text).slice(0, 4)).toEqual([
      '機',
      '基',
      '積',
      '雞',
    ]);

    // Press ArrowDown to enter candidate selection mode, then press '4' to select 雞
    engine.processKey({ key: 'ArrowDown' });
    expect(engine.getState().isSelectingCandidate).toBe(true);
    engine.processKey({ key: '4' });
    expect(engine.getState().committedText).toBe('雞');

    // Next time typing "ru ", 雞 should be ranked #1 by Layer 1.5 homophone memory
    typeKeys(engine, ['r', 'u', ' ']);
    expect(engine.getState().candidates[0].text).toBe('雞');
    expect(engine.getState().preeditText).toBe('雞');
  });

  it('locks language on Tab during composition and ignores stale async cloud scores', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "ru " -> zh by default
    typeKeys(engine, ['r', 'u', ' ']);
    expect(engine.getState().activeLanguage).toBe('zh');

    // Press Tab during composition -> flips to en and locks
    engine.processKey({ key: 'Tab' });
    expect(engine.getState().activeLanguage).toBe('en');
    expect(engine.getState().isLanguageLockedByUser).toBe(true);
    expect(engine.getState().preeditText).toBe('ru ');

    // Late async cloud score recommending zh must NOT override user lock
    engine.applyAsyncScore('ru ', {
      zhScore: 0.95,
      enScore: 0.05,
      recommended: 'zh',
      source: 'cloud_llm',
      latencyMs: 80,
    });
    expect(engine.getState().activeLanguage).toBe('en');
    expect(engine.getState().preeditText).toBe('ru ');
  });

  it('losslessly toggles the last committed token on Tab after commit', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "ai " -> auto-commits as English "ai " because en freq (9100) > zh 摸 (5100)
    typeKeys(engine, ['a', 'i', ' ']);
    expect(engine.getState().committedText).toBe('ai ');
    expect(engine.getState().lastCommittedToken?.language).toBe('en');

    // Press Tab right after commit -> flips "ai " to Chinese "摸"
    engine.processKey({ key: 'Tab' });
    expect(engine.getState().committedText).toBe('摸');
    expect(engine.getState().lastCommittedToken?.language).toBe('zh');

    // Press Tab again -> flips back to "ai "
    engine.processKey({ key: 'Tab' });
    expect(engine.getState().committedText).toBe('ai ');
    expect(engine.getState().lastCommittedToken?.language).toBe('en');
  });

  it('auto-segments continuous Chinese -> English typing without requiring Space/Enter in between', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "1; ji3fix 5k4ek7bug" + Enter continuously without Space after Chinese!
    typeKeys(engine, [
      '1', ';', ' ', 'j', 'i', '3',
      'f', 'i', 'x', ' ',
      '5', 'k', '4', 'e', 'k', '7',
      'b', 'u', 'g', 'Enter',
    ]);
    expect(engine.getState().committedText).toBe('幫我fix 這個bug');
  });

  it('preserves converted Chinese prefix and provides homophone candidates during multi-syllable input', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "su3cl" (ㄋㄧˇ + ㄏㄠ incomplete): preedit should show "你ㄏㄠ", not revert to pure Bopomofo
    typeKeys(engine, ['s', 'u', '3', 'c', 'l']);
    expect(engine.getState().preeditText).toBe('你ㄏㄠ');
    expect(engine.getState().candidates.length).toBeGreaterThan(0);

    // Complete with "3" -> "你好" + homophone alternatives
    engine.processKey({ key: '3' });
    expect(engine.getState().preeditText).toBe('你好');
    expect(engine.getState().candidates.length).toBeGreaterThan(1);
  });
});
