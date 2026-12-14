import { describe, expect, it } from 'vitest';
import { MemoryStorageAdapter, UserAdaptiveCache } from '../src/core/user-cache';

describe('Layer 1.5: UserAdaptiveCache', () => {
  it('records corrections, evaluates weak vs strong hits, and normalizes trailing space', () => {
    const storage = new MemoryStorageAdapter();
    const cache = new UserAdaptiveCache(storage);

    expect(cache.evaluate('ai ').hit).toBe('none');

    // First Tab correction -> weak hit (+0.15)
    cache.recordCorrection('ai ', 'en');
    const firstEval = cache.evaluate('ai');
    expect(firstEval.hit).toBe('weak');
    expect(firstEval.preferred).toBe('en');
    expect(firstEval.boost).toBe(0.15);

    // Second Tab correction -> strong hit (|enCount - zhCount| >= 2)
    cache.recordCorrection('ai', 'en');
    const secondEval = cache.evaluate('ai ');
    expect(secondEval.hit).toBe('strong');
    expect(secondEval.preferred).toBe('en');
    expect(secondEval.entry?.enCount).toBe(2);
    expect(secondEval.entry?.zhCount).toBe(0);
  });

  it('persists entries across cache instances via StorageAdapter', () => {
    const storage = new MemoryStorageAdapter();
    const cacheA = new UserAdaptiveCache(storage);
    cacheA.recordCorrection('ru ', 'zh');
    cacheA.recordCorrection('ru ', 'zh');

    const cacheB = new UserAdaptiveCache(storage);
    const evalB = cacheB.evaluate('ru ');
    expect(evalB.hit).toBe('strong');
    expect(evalB.preferred).toBe('zh');
    expect(cacheB.getAllEntries()).toHaveLength(1);
  });

  it('removes individual entries and clears all cached preferences', () => {
    const storage = new MemoryStorageAdapter();
    const cache = new UserAdaptiveCache(storage);

    cache.recordCorrection('ai ', 'en');
    cache.recordCorrection('i ', 'en');
    expect(cache.getAllEntries()).toHaveLength(2);

    cache.removeEntry('ai ');
    expect(cache.getEntry('ai ')).toBeUndefined();
    expect(cache.getAllEntries()).toHaveLength(1);

    cache.clear();
    expect(cache.getAllEntries()).toHaveLength(0);
    expect(storage.getItem('ime:user-adaptive-cache:v1')).toBeNull();
  });

  it('recovers gracefully from corrupted storage JSON', () => {
    const storage = new MemoryStorageAdapter();
    storage.setItem('ime:user-adaptive-cache:v1', '{invalid-json');
    const cache = new UserAdaptiveCache(storage);
    expect(cache.getAllEntries()).toEqual([]);
  });

  it('remembers Chinese homophone selections and re-ranks candidates across reloads', () => {
    const storage = new MemoryStorageAdapter();
    const cacheA = new UserAdaptiveCache(storage);

    cacheA.recordZhSelection('ㄐㄧˉ', '雞');
    expect(cacheA.getZhSelectionCount('ㄐㄧˉ', '雞')).toBe(1);

    const cacheB = new UserAdaptiveCache(storage);
    const ranked = cacheB.rankZhCandidates([
      { text: '機', bopomofo: 'ㄐㄧˉ', language: 'zh', score: 0.89 },
      { text: '基', bopomofo: 'ㄐㄧˉ', language: 'zh', score: 0.74 },
      { text: '雞', bopomofo: 'ㄐㄧˉ', language: 'zh', score: 0.56 },
    ]);

    expect(ranked[0].text).toBe('雞');
    expect(ranked[1].text).toBe('機');

    cacheB.clear();
    expect(cacheB.getZhSelectionCount('ㄐㄧˉ', '雞')).toBe(0);
  });
});
