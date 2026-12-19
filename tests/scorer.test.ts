import { describe, expect, it, vi } from 'vitest';
import { LocalDictionary } from '../src/core/dictionary';
import { HybridScorer, type CloudDisambiguator } from '../src/core/scorer';
import { MemoryStorageAdapter, UserAdaptiveCache } from '../src/core/user-cache';
import { BopomofoValidator } from '../src/core/validator';

describe('LocalDictionary & Layer 2 HybridScorer', () => {
  const validator = new BopomofoValidator();
  const dictionary = new LocalDictionary();

  it('looks up single, multi-syllable, and prefix Chinese candidates + English frequencies', () => {
    const ni = validator.validate('su3');
    const niCandidates = dictionary.lookupZhBySyllables(ni.syllables);
    expect(niCandidates[0].text).toBe('你');

    const nihao = validator.validate('su3cl3');
    const nihaoCandidates = dictionary.lookupZhBySyllables(nihao.syllables);
    expect(nihaoCandidates[0].text).toBe('你好');

    const prefixRu = validator.validate('ru');
    const prefixCandidates = dictionary.lookupZhBySyllables(prefixRu.syllables);
    expect(prefixCandidates.length).toBeGreaterThan(0);

    expect(dictionary.getEnFrequency('ai ')).toBeGreaterThan(8000);
    expect(dictionary.getEnFrequency('co')).toBeGreaterThan(0);
  });

  it('returns rule_only for unambiguous Bopomofo and invalid Bopomofo without calling cloud', async () => {
    const cloudMock = vi.fn<CloudDisambiguator>();
    const scorer = new HybridScorer({ dictionary, cloudDisambiguator: cloudMock });

    const invalidCheck = validator.validate('fix');
    const enScore = await scorer.scoreAsync({ rawKeys: 'fix', structureCheck: invalidCheck });
    expect(enScore.source).toBe('rule_only');
    expect(enScore.recommended).toBe('en');

    const zhCheck = validator.validate('su3');
    const zhScore = await scorer.scoreAsync({ rawKeys: 'su3', structureCheck: zhCheck });
    expect(zhScore.source).toBe('rule_only');
    expect(zhScore.recommended).toBe('zh');

    expect(cloudMock).not.toHaveBeenCalled();
  });

  it('scores ambiguous collisions offline using local heuristics when no cloud disambiguator is set', async () => {
    const scorer = new HybridScorer({ dictionary });

    // "ai " -> en "ai" (9100) vs zh "摸" (5100) => recommends English
    const aiCheck = validator.validate('ai ');
    const aiScore = await scorer.scoreAsync({ rawKeys: 'ai ', structureCheck: aiCheck });
    expect(aiScore.source).toBe('local_heuristic');
    expect(aiScore.recommended).toBe('en');
    expect(aiScore.enScore).toBeGreaterThan(aiScore.zhScore);

    // "ru " -> zh "機" (8900) vs en "ru" (3200) => recommends Chinese
    const ruCheck = validator.validate('ru ');
    const ruScore = await scorer.scoreAsync({ rawKeys: 'ru ', structureCheck: ruCheck });
    expect(ruScore.source).toBe('local_heuristic');
    expect(ruScore.recommended).toBe('zh');
    expect(ruScore.zhScore).toBeGreaterThan(ruScore.enScore);
  });

  it('hits Layer 1.5 user_cache and skips cloud LLM after 2 Tab corrections', async () => {
    const userCache = new UserAdaptiveCache(new MemoryStorageAdapter());
    const cloudMock = vi.fn<CloudDisambiguator>();
    const scorer = new HybridScorer({
      dictionary,
      userCache,
      cloudDisambiguator: cloudMock,
    });

    // User corrects "ru " to English twice
    userCache.recordCorrection('ru ', 'en');
    userCache.recordCorrection('ru ', 'en');

    const ruCheck = validator.validate('ru ');
    const score = await scorer.scoreAsync({ rawKeys: 'ru ', structureCheck: ruCheck });

    expect(score.source).toBe('user_cache');
    expect(score.recommended).toBe('en');
    expect(cloudMock).not.toHaveBeenCalled();
  });

  it('uses cloud LLM response for ambiguous collisions when within timeout', async () => {
    const cloudMock = vi.fn<CloudDisambiguator>(async (req) => {
      expect(req.rawKeys).toBe('i ');
      expect(req.zhCandidates).toContain('喔');
      expect(req.enCandidate).toBe('i');
      return {
        recommended: 'en',
        zhScore: 0.08,
        enScore: 0.92,
        reason: 'English sentence context',
      };
    });

    const scorer = new HybridScorer({
      dictionary,
      cloudDisambiguator: cloudMock,
      cloudTimeoutMs: 300,
    });

    const iCheck = validator.validate('i ');
    const score = await scorer.scoreAsync({
      rawKeys: 'i ',
      structureCheck: iCheck,
      contextBefore: 'I think ',
    });

    expect(cloudMock).toHaveBeenCalledTimes(1);
    expect(score.source).toBe('cloud_llm');
    expect(score.recommended).toBe('en');
    expect(score.enScore).toBe(0.92);
  });

  it('falls back gracefully to fallback_timeout when cloud LLM exceeds timeout (> 300ms)', async () => {
    const slowCloud: CloudDisambiguator = async (_req, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          resolve({ recommended: 'zh', zhScore: 0.99, enScore: 0.01 });
        }, 450);

        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(new Error('Aborted'));
        });
      });

    const scorer = new HybridScorer({
      dictionary,
      cloudDisambiguator: slowCloud,
      cloudTimeoutMs: 300,
    });

    const aiCheck = validator.validate('ai ');
    const score = await scorer.scoreAsync({ rawKeys: 'ai ', structureCheck: aiCheck });

    expect(score.source).toBe('fallback_timeout');
    // Falls back to local heuristic for "ai " -> en
    expect(score.recommended).toBe('en');
  });

  it('falls back gracefully to fallback_timeout when cloud LLM throws network error', async () => {
    const failingCloud: CloudDisambiguator = async () => {
      throw new Error('Network unreachable');
    };

    const scorer = new HybridScorer({
      dictionary,
      cloudDisambiguator: failingCloud,
      cloudTimeoutMs: 300,
    });

    const ruCheck = validator.validate('ru ');
    const score = await scorer.scoreAsync({ rawKeys: 'ru ', structureCheck: ruCheck });

    expect(score.source).toBe('fallback_timeout');
    expect(score.recommended).toBe('zh');
  });

  it('resolves Chinese word segmentation ambiguity via DP Viterbi instead of left-to-right greedy match', () => {
    // Greedy longest-match from left to right would pick 3-char "研究生" + 1-char "命" ("研究生命" split 3+1),
    // whereas DP Viterbi picks balanced 2+2 high-frequency "研究" + "生命" (with distinct characters to prove split choice).
    const customDict = new LocalDictionary({
      zhDict: {
        'ㄧㄢˊ ㄐㄧㄡˋ ㄕㄥˉ': [{ text: '研舊生', freq: 5200 }],
        'ㄇㄧㄥˋ': [{ text: '命', freq: 1800 }],
        'ㄧㄢˊ ㄐㄧㄡˋ': [{ text: '研究', freq: 9200 }],
        'ㄕㄥˉ ㄇㄧㄥˋ': [{ text: '生命', freq: 9100 }],
      },
      enDict: { i: 9900 },
    });

    // DaChen keys: ㄧㄢˊ(u06) ㄐㄧㄡˋ(ru.4) ㄕㄥˉ(g/ ) ㄇㄧㄥˋ(au/4)
    const parsed = validator.validate('u06ru.4g/ au/4');
    expect(parsed.status).toBe('VALID_COMPLETE');
    expect(parsed.syllables).toHaveLength(4);

    const segmented = customDict.segmentBestZh(parsed.syllables);
    expect(segmented.text).toBe('研究生命');
  });
});
