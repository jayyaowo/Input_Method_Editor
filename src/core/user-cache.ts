import type { CandidateItem, InputLanguage, StorageAdapter, UserCacheEntry } from './types';

const DEFAULT_STORAGE_KEY = 'ime:user-adaptive-cache:v1';
const DEFAULT_ZH_SELECTIONS_KEY = 'ime:user-zh-selections:v1';

export class MemoryStorageAdapter implements StorageAdapter {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }
}

export interface CacheEvaluation {
  hit: 'strong' | 'weak' | 'none';
  preferred?: InputLanguage;
  boost: number;
  entry?: UserCacheEntry;
}

export class UserAdaptiveCache {
  private readonly storage: StorageAdapter;
  private readonly storageKey: string;
  private readonly zhSelectionsKey: string;
  private entries: Map<string, UserCacheEntry>;
  private zhSelections: Map<string, Record<string, number>>;

  constructor(
    storage?: StorageAdapter,
    storageKey = DEFAULT_STORAGE_KEY,
    zhSelectionsKey = DEFAULT_ZH_SELECTIONS_KEY
  ) {
    this.storage = storage ?? new MemoryStorageAdapter();
    this.storageKey = storageKey;
    this.zhSelectionsKey = zhSelectionsKey;
    this.entries = new Map();
    this.zhSelections = new Map();
    this.load();
  }

  public normalizeKey(rawKeys: string): string {
    return rawKeys.trimEnd();
  }

  public recordCorrection(rawKeys: string, preferred: InputLanguage): UserCacheEntry {
    const key = this.normalizeKey(rawKeys);
    const existing = this.entries.get(key);

    const zhCount = (existing?.zhCount ?? 0) + (preferred === 'zh' ? 1 : 0);
    const enCount = (existing?.enCount ?? 0) + (preferred === 'en' ? 1 : 0);

    const resolvedPreferred: InputLanguage =
      zhCount === enCount ? preferred : zhCount > enCount ? 'zh' : 'en';

    const entry: UserCacheEntry = {
      rawKeys: key,
      preferred: resolvedPreferred,
      zhCount,
      enCount,
      updatedAt: Date.now(),
    };

    this.entries.set(key, entry);
    this.save();
    return entry;
  }

  public getEntry(rawKeys: string): UserCacheEntry | undefined {
    return this.entries.get(this.normalizeKey(rawKeys));
  }

  public getAllEntries(): UserCacheEntry[] {
    return Array.from(this.entries.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  public removeEntry(rawKeys: string): void {
    const key = this.normalizeKey(rawKeys);
    if (this.entries.delete(key)) {
      this.save();
    }
  }

  /**
   * Records a user's manual homophone candidate selection for a given Bopomofo key.
   */
  public recordZhSelection(bopomofoKey: string, text: string): void {
    const key = bopomofoKey.trim();
    if (!key || !text) {
      return;
    }
    const counts = this.zhSelections.get(key) ?? {};
    counts[text] = (counts[text] ?? 0) + 1;
    this.zhSelections.set(key, counts);
    this.saveZhSelections();
  }

  public getZhSelectionCount(bopomofoKey: string, text: string): number {
    const counts = this.zhSelections.get(bopomofoKey.trim());
    return counts?.[text] ?? 0;
  }

  /**
   * Re-ranks Chinese homophone candidates by boosting previously selected words.
   * Uses `memoryText ?? text` so multi-syllable trailing homophone candidates
   * (where `text` is full phrase "今天雞" and `memoryText` is "雞") match `recordZhSelection`!
   */
  public rankZhCandidates(candidates: CandidateItem[]): CandidateItem[] {
    if (candidates.length <= 1) {
      return candidates;
    }

    return [...candidates].sort((a, b) => {
      const aTarget = a.memoryText ?? a.text;
      const bTarget = b.memoryText ?? b.text;
      const aCount = a.bopomofo ? this.getZhSelectionCount(a.bopomofo, aTarget) : 0;
      const bCount = b.bopomofo ? this.getZhSelectionCount(b.bopomofo, bTarget) : 0;
      if (aCount !== bCount) {
        return bCount - aCount;
      }
      return b.score - a.score;
    });
  }

  public clear(): void {
    this.entries.clear();
    this.zhSelections.clear();
    this.storage.removeItem(this.storageKey);
    this.storage.removeItem(this.zhSelectionsKey);
  }

  /**
   * Evaluates user preference strength per SPEC 3.2:
   * - |zhCount - enCount| >= 2 -> strong hit (direct user_cache override, skips cloud LLM)
   * - |zhCount - enCount| === 1 -> weak hit (+0.15 boost to Layer 2 local score)
   */
  public evaluate(rawKeys: string): CacheEvaluation {
    const entry = this.getEntry(rawKeys);
    if (!entry) {
      return { hit: 'none', boost: 0 };
    }

    const diff = Math.abs(entry.zhCount - entry.enCount);
    if (diff >= 2) {
      const preferred: InputLanguage = entry.zhCount > entry.enCount ? 'zh' : 'en';
      return { hit: 'strong', preferred, boost: 1, entry };
    }

    if (diff === 1) {
      const preferred: InputLanguage = entry.zhCount > entry.enCount ? 'zh' : 'en';
      return { hit: 'weak', preferred, boost: 0.15, entry };
    }

    return { hit: 'none', boost: 0, entry };
  }

  private load(): void {
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (
              item &&
              typeof item === 'object' &&
              typeof item.rawKeys === 'string' &&
              (item.preferred === 'zh' || item.preferred === 'en') &&
              typeof item.zhCount === 'number' &&
              typeof item.enCount === 'number'
            ) {
              this.entries.set(item.rawKeys, item as UserCacheEntry);
            }
          }
        }
      }
    } catch {
      this.entries.clear();
    }

    try {
      const rawZh = this.storage.getItem(this.zhSelectionsKey);
      if (rawZh) {
        const parsed = JSON.parse(rawZh) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [bopomofoKey, counts] of Object.entries(parsed)) {
            if (counts && typeof counts === 'object' && !Array.isArray(counts)) {
              const cleanCounts: Record<string, number> = {};
              for (const [text, count] of Object.entries(counts as Record<string, unknown>)) {
                if (typeof count === 'number' && count > 0) {
                  cleanCounts[text] = count;
                }
              }
              this.zhSelections.set(bopomofoKey, cleanCounts);
            }
          }
        }
      }
    } catch {
      this.zhSelections.clear();
    }
  }

  private save(): void {
    try {
      const serialized = JSON.stringify(Array.from(this.entries.values()));
      this.storage.setItem(this.storageKey, serialized);
    } catch {
      // Ignore storage quota / serialization errors gracefully
    }
  }

  private saveZhSelections(): void {
    try {
      const obj: Record<string, Record<string, number>> = {};
      for (const [key, counts] of this.zhSelections.entries()) {
        obj[key] = counts;
      }
      this.storage.setItem(this.zhSelectionsKey, JSON.stringify(obj));
    } catch {
      // Ignore storage quota / serialization errors gracefully
    }
  }
}
