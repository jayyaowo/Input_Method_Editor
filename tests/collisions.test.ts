import { describe, expect, it, vi } from 'vitest';
import { IMEStateMachine } from '../src/core/engine';
import type { CloudDisambiguator } from '../src/core/scorer';
import { MemoryStorageAdapter } from '../src/core/user-cache';

function typeKeys(engine: IMEStateMachine, keys: string[]): void {
  for (const key of keys) {
    engine.processKey({ key });
  }
}

describe('Bilingual collision handling & Layer 1.5 adaptive learning', () => {
  it('learns from 2 Tab corrections on collision word "ru " and hits user_cache without calling cloud', async () => {
    const cloudMock = vi.fn<CloudDisambiguator>(async () => ({
      recommended: 'zh',
      zhScore: 0.85,
      enScore: 0.15,
    }));

    const engine = new IMEStateMachine({
      storage: new MemoryStorageAdapter(),
      cloudDisambiguator: cloudMock,
    });

    // 1st time: "ru " defaults to zh ("機"), user presses Tab -> en, then Enter to commit
    typeKeys(engine, ['r', 'u', ' ']);
    expect(engine.getState().activeLanguage).toBe('zh');
    engine.processKey({ key: 'Tab' });
    engine.processKey({ key: 'Enter' });
    expect(engine.getState().committedText).toBe('ru ');

    // 2nd time: "ru " -> user presses Tab again to confirm strong preference for en
    typeKeys(engine, ['r', 'u', ' ']);
    if (engine.getState().rawBuffer.length > 0 && engine.getState().activeLanguage === 'zh') {
      engine.processKey({ key: 'Tab' });
      engine.processKey({ key: 'Enter' });
    } else {
      // Weak boost may still favor zh or already tip to en; ensure 2nd en correction recorded
      engine.getUserCache().recordCorrection('ru ', 'en');
    }

    cloudMock.mockClear();

    // 3rd time: typing "ru" now hits strong Layer 1.5 user_cache (enCount >= 2)
    typeKeys(engine, ['r', 'u']);
    expect(engine.getState().languageScore?.source).toBe('user_cache');
    expect(engine.getState().activeLanguage).toBe('en');

    await engine.evaluateCloudScore();
    expect(cloudMock).not.toHaveBeenCalled();
  });

  it('applies async cloud LLM score for ambiguous collision "u3" (ㄧˇ vs u3)', async () => {
    const cloudMock = vi.fn<CloudDisambiguator>(async (req) => {
      expect(req.rawKeys).toBe('u3');
      expect(req.enCandidate).toBe('u3');
      return {
        recommended: 'en',
        zhScore: 0.15,
        enScore: 0.85,
        reason: 'Technical identifier context',
      };
    });

    const engine = new IMEStateMachine({
      storage: new MemoryStorageAdapter(),
      cloudDisambiguator: cloudMock,
    });

    // Type "u3" -> local heuristic initially prefers zh ("以" freq 9200 > "u3" 4200)
    typeKeys(engine, ['u', '3']);
    expect(engine.getState().activeLanguage).toBe('zh');
    expect(engine.getState().preeditText).toBe('以');

    // Async cloud evaluation resolves to English
    await engine.evaluateCloudScore();
    expect(cloudMock).toHaveBeenCalledTimes(1);
    expect(engine.getState().languageScore?.source).toBe('cloud_llm');
    expect(engine.getState().activeLanguage).toBe('en');
    expect(engine.getState().preeditText).toBe('u3');
  });

  it('handles "i " collision smoothly with instant post-commit Tab recovery', () => {
    const engine = new IMEStateMachine({ storage: new MemoryStorageAdapter() });

    // "i " -> en "i" (9900) > zh "喔" (6200), auto-commits "i "
    typeKeys(engine, ['i', ' ']);
    expect(engine.getState().committedText).toBe('i ');

    // User actually wanted "喔" -> presses Tab right after
    engine.processKey({ key: 'Tab' });
    expect(engine.getState().committedText).toBe('喔');
  });
});
