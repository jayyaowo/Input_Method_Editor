import { defaultDictionary, type LocalDictionary } from './dictionary';
import type {
  DisambiguationRequest,
  DisambiguationResponse,
  InputLanguage,
  LanguageScore,
  StructureCheckResult,
} from './types';
import { UserAdaptiveCache } from './user-cache';

export type CloudDisambiguator = (
  request: DisambiguationRequest,
  signal?: AbortSignal
) => Promise<DisambiguationResponse>;

export interface HybridScorerOptions {
  dictionary?: LocalDictionary;
  userCache?: UserAdaptiveCache;
  cloudDisambiguator?: CloudDisambiguator;
  cloudTimeoutMs?: number;
}

export interface ScoreInput {
  rawKeys: string;
  structureCheck: StructureCheckResult;
  previousLanguage?: InputLanguage;
  contextBefore?: string;
}

export interface SyncScoreResult {
  score: LanguageScore;
  shouldQueryCloud: boolean;
}

const DEFAULT_CLOUD_TIMEOUT_MS = 300;
const CONTEXT_INERTIA_BOOST = 0.08;
const MAX_FREQ = 10000;

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export class HybridScorer {
  private readonly dictionary: LocalDictionary;
  private readonly userCache: UserAdaptiveCache;
  private readonly cloudDisambiguator?: CloudDisambiguator;
  private readonly cloudTimeoutMs: number;

  constructor(options?: HybridScorerOptions) {
    this.dictionary = options?.dictionary ?? defaultDictionary;
    this.userCache = options?.userCache ?? new UserAdaptiveCache();
    this.cloudDisambiguator = options?.cloudDisambiguator;
    this.cloudTimeoutMs = options?.cloudTimeoutMs ?? DEFAULT_CLOUD_TIMEOUT_MS;
  }

  public getUserCache(): UserAdaptiveCache {
    return this.userCache;
  }

  public getDictionary(): LocalDictionary {
    return this.dictionary;
  }

  /**
   * Synchronous Layer 1 -> Layer 1.5 -> Layer 2 (local heuristic) scoring (< 5ms).
   */
  public scoreSync(input: ScoreInput): SyncScoreResult {
    const start = nowMs();
    const { rawKeys, structureCheck, previousLanguage } = input;

    // Layer 1 deterministic rule: invalid Bopomofo is always English
    if (structureCheck.status === 'INVALID_BOPOMOFO') {
      return {
        score: {
          zhScore: 0,
          enScore: 1,
          recommended: 'en',
          source: 'rule_only',
          latencyMs: nowMs() - start,
        },
        shouldQueryCloud: false,
      };
    }

    // Layer 1 deterministic rule: valid Bopomofo with no English ambiguity
    if (!structureCheck.isAmbiguousWithEnglish) {
      return {
        score: {
          zhScore: 1,
          enScore: 0,
          recommended: 'zh',
          source: 'rule_only',
          latencyMs: nowMs() - start,
        },
        shouldQueryCloud: false,
      };
    }

    // Layer 1.5: User Adaptive Cache (strong hit skips cloud LLM)
    const cacheEval = this.userCache.evaluate(rawKeys);
    if (cacheEval.hit === 'strong' && cacheEval.preferred) {
      const zhScore = cacheEval.preferred === 'zh' ? 0.95 : 0.05;
      const enScore = 1 - zhScore;
      return {
        score: {
          zhScore,
          enScore,
          recommended: cacheEval.preferred,
          source: 'user_cache',
          latencyMs: nowMs() - start,
        },
        shouldQueryCloud: false,
      };
    }

    // Layer 2 (sync): Local dictionary frequency + context inertia + weak user cache boost
    const zhFreq = this.dictionary.getZhTopFrequency(structureCheck.syllables);
    const enFreq = this.dictionary.getEnFrequency(rawKeys);

    let zhRaw = zhFreq / MAX_FREQ;
    let enRaw = enFreq / MAX_FREQ;

    if (previousLanguage === 'zh') {
      zhRaw += CONTEXT_INERTIA_BOOST;
    } else if (previousLanguage === 'en') {
      enRaw += CONTEXT_INERTIA_BOOST;
    }

    if (cacheEval.hit === 'weak' && cacheEval.preferred) {
      if (cacheEval.preferred === 'zh') {
        zhRaw += cacheEval.boost;
      } else {
        enRaw += cacheEval.boost;
      }
    }

    const total = zhRaw + enRaw;
    const zhScore = total > 0 ? clamp01(zhRaw / total) : 0.5;
    const enScore = clamp01(1 - zhScore);
    const recommended: InputLanguage = zhScore >= enScore ? 'zh' : 'en';

    const shouldQueryCloud = Boolean(
      this.cloudDisambiguator &&
        structureCheck.isAmbiguousWithEnglish &&
        zhFreq > 0 &&
        enFreq > 0
    );

    return {
      score: {
        zhScore: Number(zhScore.toFixed(4)),
        enScore: Number(enScore.toFixed(4)),
        recommended,
        source: 'local_heuristic',
        latencyMs: nowMs() - start,
      },
      shouldQueryCloud,
    };
  }

  /**
   * Asynchronous Layer 2 scoring with cloud LLM disambiguation and strict timeout fallback.
   */
  public async scoreAsync(
    input: ScoreInput,
    externalSignal?: AbortSignal
  ): Promise<LanguageScore> {
    const syncResult = this.scoreSync(input);
    if (!syncResult.shouldQueryCloud || !this.cloudDisambiguator) {
      return syncResult.score;
    }

    const start = nowMs();
    const zhCandidates = this.dictionary
      .lookupZhBySyllables(input.structureCheck.syllables, 3)
      .map((c) => c.text);

    const request: DisambiguationRequest = {
      contextBefore: (input.contextBefore ?? '').slice(-50),
      rawKeys: input.rawKeys,
      zhCandidates,
      enCandidate: input.rawKeys.trimEnd(),
    };

    const controller = new AbortController();

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        return {
          ...syncResult.score,
          source: 'fallback_timeout',
          latencyMs: nowMs() - start,
        };
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    const timeoutPromise = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => {
        controller.abort();
        reject(new Error('CLOUD_LLM_TIMEOUT'));
      }, this.cloudTimeoutMs);

      controller.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
        },
        { once: true }
      );
    });

    try {
      const cloudResponse = await Promise.race([
        this.cloudDisambiguator(request, controller.signal),
        timeoutPromise,
      ]);

      // Cancel timer once cloud call completes
      controller.abort();

      const zhScore = clamp01(Number(cloudResponse.zhScore));
      const enScore = clamp01(Number(cloudResponse.enScore));
      const recommended: InputLanguage =
        cloudResponse.recommended === 'zh' || cloudResponse.recommended === 'en'
          ? cloudResponse.recommended
          : zhScore >= enScore
            ? 'zh'
            : 'en';

      return {
        zhScore: Number(zhScore.toFixed(4)),
        enScore: Number(enScore.toFixed(4)),
        recommended,
        source: 'cloud_llm',
        latencyMs: nowMs() - start,
      };
    } catch {
      return {
        ...syncResult.score,
        source: 'fallback_timeout',
        latencyMs: nowMs() - start,
      };
    } finally {
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }
}
