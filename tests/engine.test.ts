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

  it('auto-segments continuous English -> Chinese typing without requiring Space (while preserving mp4/es6)', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Continuous: "fix" + "5k4" (這) + "ek7" (個) + "bug" + "1; " (幫) + Enter -> "fix這個bug幫"
    typeKeys(engine, [
      'f', 'i', 'x',
      '5', 'k', '4', 'e', 'k', '7',
      'b', 'u', 'g',
      '1', ';', ' ',
      'Enter',
    ]);
    expect(engine.getState().committedText).toBe('fix這個bug幫');

    // Alphanumeric English tokens like "mp4" or "es6" must NOT be falsely split into Chinese
    engine.resetCommittedText('');
    typeKeys(engine, ['m', 'p', '4', ' ', 'e', 's', '6', 'Enter']);
    expect(engine.getState().committedText).toBe('mp4 es6');
  });

  it('splits English collision tail (e.g. "ai ") appended directly after Chinese without Space', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // "1; ji3" (幫我) + "ai " -> should output "幫我ai " instead of "幫我摸"
    typeKeys(engine, ['1', ';', ' ', 'j', 'i', '3', 'a', 'i', ' ']);
    expect(engine.getState().committedText).toBe('幫我ai ');
  });

  it('rolls back auto-segmented prefix into rawBuffer on Backspace so typos across boundaries are recoverable', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // User types "1; ji3" (幫我) then accidentally types "f", "i" -> auto-commits "幫我", rawBuffer="fi"
    typeKeys(engine, ['1', ';', ' ', 'j', 'i', '3', 'f', 'i']);
    expect(engine.getState().committedText).toBe('幫我');
    expect(engine.getState().rawBuffer).toBe('fi');

    // Backspace twice deletes "i", then "f" AND restores "1; ji3" back into composition buffer!
    typeKeys(engine, ['Backspace', 'Backspace']);
    expect(engine.getState().committedText).toBe('');
    expect(engine.getState().rawBuffer).toBe('1; ji3');
    expect(engine.getState().preeditText).toBe('幫我');
    expect(engine.getState().activeLanguage).toBe('zh');
  });

  it('supports Chinese fullwidth punctuation via backtick (`) prefix, Shift shortcuts, and Ctrl+, / Ctrl+.', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "你好" + ` + , -> "你好，"
    typeKeys(engine, ['s', 'u', '3', 'c', 'l', '3', '`', ',']);
    expect(engine.getState().committedText).toBe('你好，');

    // Type "世界" via Ctrl+. -> commits and appends "。"
    typeKeys(engine, ['g', '4', 'r', 'u', ',']);
    engine.processKey({ key: '4' });
    engine.processKey({ key: '.', ctrlKey: true });
    expect(engine.getState().committedText).toBe('你好，世界。');

    // Direct '?' after Chinese outputs fullwidth '？'
    typeKeys(engine, ['s', 'u', '3', '?']);
    expect(engine.getState().committedText).toBe('你好，世界。你？');
  });

  it('remembers trailing homophone choice across multi-syllable input (memoryText fix)', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type "ru4" (ㄐㄧˋ) + "ru " (ㄐㄧˉ): multi-syllable buffer with trailing homophones for ㄐㄧˉ
    typeKeys(engine, ['r', 'u', '4', 'r', 'u', ' ']);
    const chickenIdx = engine.getState().candidates.findIndex((c) => c.text.endsWith('雞'));
    expect(chickenIdx).toBeGreaterThan(0);

    // Select the candidate ending with '雞' -> records memoryText '雞' for 'ㄐㄧˉ'
    engine.selectCandidate(chickenIdx);
    expect(engine.getState().committedText.endsWith('雞')).toBe(true);

    // Next time we type another multi-syllable sequence ending in "ru " (e.g. "5k4" 這 + "ru " ㄐㄧˉ),
    // "這雞" is boosted above other trailing single-char homophones!
    typeKeys(engine, ['5', 'k', '4', 'r', 'u', ' ']);
    expect(engine.getState().candidates[0].text).toBe('這雞');
  });

  it('supports Left/Right per-syllable editing inside multi-syllable Chinese composition', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Type 4 syllables: 今天 (rup wu0 ) + 程式/城市 (t/6 g4)
    typeKeys(engine, ['r', 'u', 'p', ' ', 'w', 'u', '0', ' ', 't', '/', '6', 'g', '4']);
    expect(engine.getState().structureCheck?.syllables).toHaveLength(4);
    expect(engine.getState().preeditText).toBe('今天程式');

    // Press ArrowRight -> enters per-syllable editing at syllable 0 (今), ArrowRight x2 -> syllable 2 (ㄔㄥˊ)
    engine.processKey({ key: 'ArrowRight' });
    expect(engine.getState().editingSyllableIndex).toBe(0);
    engine.processKey({ key: 'ArrowRight' });
    engine.processKey({ key: 'ArrowRight' });
    expect(engine.getState().editingSyllableIndex).toBe(2);

    // Candidates at index 2 include multi-char "城市" (span 2) and single-char "城" (span 1)
    const cityPhraseIdx = engine.getState().candidates.findIndex((c) => c.text === '城市');
    expect(cityPhraseIdx).toBeGreaterThanOrEqual(0);

    // Pick "城市" -> pins span 2 at index 2, exits syllable editing, preedit becomes "今天城市"
    engine.selectCandidate(cityPhraseIdx);
    expect(engine.getState().editingSyllableIndex).toBeNull();
    expect(engine.getState().preeditText).toBe('今天城市');

    // Press Enter to commit the edited phrase
    engine.processKey({ key: 'Enter' });
    expect(engine.getState().committedText).toBe('今天城市');
  });

  it('paginates candidates via PageDown / Space in selection mode and selects from page 2 with number keys', () => {
    const engine = new IMEStateMachine({
      storage: new MemoryStorageAdapter(),
      candidatePageSize: 5,
    });

    // "g4" (ㄕˋ) has 12 homophones -> 3 pages when pageSize = 5
    typeKeys(engine, ['g', '4']);
    expect(engine.getState().candidates.length).toBeGreaterThan(5);
    expect(engine.getState().candidatePage).toBe(0);

    // PageDown moves to page 1 (index 5..9)
    engine.processKey({ key: 'PageDown' });
    expect(engine.getState().candidatePage).toBe(1);
    expect(engine.getState().isSelectingCandidate).toBe(true);
    const sixthCandidateText = engine.getState().candidates[5].text;

    // Pressing '1' on page 1 selects candidate index 5 (the 1st item on page 2)!
    engine.processKey({ key: '1' });
    expect(engine.getState().committedText).toBe(sixthCandidateText);
  });

  it('supports real editor cursor movement, mid-sentence insertion, selection deletion, and paste', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // Commit "幫bug"
    typeKeys(engine, ['1', ';', ' ', 'b', 'u', 'g', 'Enter']);
    expect(engine.getState().committedText).toBe('幫bug');
    expect(engine.getState().cursorIndex).toBe(4);

    // Move cursor left 3 times (before "bug", right after "幫")
    typeKeys(engine, ['ArrowLeft', 'ArrowLeft', 'ArrowLeft']);
    expect(engine.getState().cursorIndex).toBe(1);

    // Insert Chinese "我" ("ji3" + Space) in the middle of the sentence!
    typeKeys(engine, ['j', 'i', '3', ' ']);
    expect(engine.getState().committedText).toBe('幫我bug');
    expect(engine.getState().cursorIndex).toBe(2);

    // Paste " fix 這個 " right at cursorIndex = 2
    engine.insertText(' fix 這個 ');
    expect(engine.getState().committedText).toBe('幫我 fix 這個 bug');

    // Select "這個 " via setSelection and delete with Backspace
    const startIdx = engine.getState().committedText.indexOf('這個 ');
    engine.setSelection(startIdx, startIdx + 3);
    engine.processKey({ key: 'Backspace' });
    expect(engine.getState().committedText).toBe('幫我 fix bug');

    // Ctrl+A selects all, Delete clears all
    engine.processKey({ key: 'a', ctrlKey: true });
    expect(engine.getState().selectionStart).toBe(0);
    expect(engine.getState().selectionEnd).toBe('幫我 fix bug'.length);
    engine.processKey({ key: 'Delete' });
    expect(engine.getState().committedText).toBe('');
  });
});
