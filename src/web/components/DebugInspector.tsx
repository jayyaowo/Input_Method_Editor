import { formatSyllableWithTone } from '../../core/keymap';
import type { IMEState, UserCacheEntry } from '../../core/types';

interface DebugInspectorProps {
  state: IMEState;
  cacheEntries: UserCacheEntry[];
  onClearCache: () => void;
}

const SOURCE_LABELS: Record<string, string> = {
  rule_only: 'Layer 1 規則決定',
  user_cache: 'Layer 1.5 個人記憶命中',
  local_heuristic: 'Layer 2 本機詞頻',
  cloud_llm: 'Layer 2 雲端 LLM',
  fallback_timeout: 'Layer 2 降級保底',
};

export function DebugInspector({
  state,
  cacheEntries,
  onClearCache,
}: DebugInspectorProps) {
  const { structureCheck, languageScore } = state;
  const zhPct = Math.round((languageScore?.zhScore ?? 0) * 100);
  const enPct = Math.round((languageScore?.enScore ?? 0) * 100);

  return (
    <aside className="debug-inspector" data-testid="debug-inspector">
      <header className="inspector-header">
        <h2>即時除錯面板</h2>
        <span className="inspector-subtitle">Layer 1 / 1.5 / 2 Telemetry</span>
      </header>

      <div className="inspector-card">
        <h3>緩衝與狀態</h3>
        <dl className="kv-grid">
          <dt>rawBuffer</dt>
          <dd className="mono" data-testid="debug-raw-buffer">
            {state.rawBuffer ? JSON.stringify(state.rawBuffer) : '""'}
          </dd>
          <dt>activeLanguage</dt>
          <dd className="mono">
            {state.activeLanguage.toUpperCase()}
            {state.isLanguageLockedByUser ? ' (LOCKED)' : ''}
          </dd>
          <dt>lastCommitted</dt>
          <dd className="mono">
            {state.lastCommittedToken
              ? `${state.lastCommittedToken.outputText} ← ${JSON.stringify(
                  state.lastCommittedToken.rawKeys
                )}`
              : '—'}
          </dd>
        </dl>
      </div>

      <div className="inspector-card">
        <div className="card-title-row">
          <h3>Layer 1：注音結構驗證</h3>
          {structureCheck && (
            <span className="latency-pill">{structureCheck.latencyMs.toFixed(2)} ms</span>
          )}
        </div>
        {structureCheck ? (
          <>
            <div className="status-row">
              <span className={`status-pill status-${structureCheck.status.toLowerCase()}`}>
                {structureCheck.status}
              </span>
              {structureCheck.isAmbiguousWithEnglish && (
                <span className="status-pill status-ambiguous">中英碰撞</span>
              )}
            </div>
            {structureCheck.syllables.length > 0 ? (
              <ul className="syllable-list">
                {structureCheck.syllables.map((syl, idx) => (
                  <li key={`${syl.rawKeys}-${idx}`} className="syllable-chip">
                    <span className="syllable-zh">{formatSyllableWithTone(syl)}</span>
                    <span className="syllable-meta">
                      {[
                        syl.initial ? `聲:${syl.initial}` : null,
                        syl.medial ? `介:${syl.medial}` : null,
                        syl.final ? `韻:${syl.final}` : null,
                        syl.tone ? `調:${syl.tone}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="muted-note">無合法注音拆解（直接判為英文）</p>
            )}
          </>
        ) : (
          <p className="muted-note">等待輸入按鍵…</p>
        )}
      </div>

      <div className="inspector-card">
        <div className="card-title-row">
          <h3>Layer 2：混合權重評分</h3>
          {languageScore && (
            <span className="latency-pill">{languageScore.latencyMs.toFixed(2)} ms</span>
          )}
        </div>
        {languageScore ? (
          <>
            <div className="score-source" data-testid="debug-score-source">
              來源：{SOURCE_LABELS[languageScore.source] ?? languageScore.source}
            </div>
            <div className="score-bar-group">
              <div className="score-bar-row">
                <span>中文</span>
                <div className="score-track">
                  <div className="score-fill fill-zh" style={{ width: `${zhPct}%` }} />
                </div>
                <span className="mono">{zhPct}%</span>
              </div>
              <div className="score-bar-row">
                <span>英文</span>
                <div className="score-track">
                  <div className="score-fill fill-en" style={{ width: `${enPct}%` }} />
                </div>
                <span className="mono">{enPct}%</span>
              </div>
            </div>
          </>
        ) : (
          <p className="muted-note">尚未觸發權重評分</p>
        )}
      </div>

      <div className="inspector-card">
        <div className="card-title-row">
          <h3>Layer 1.5：個人記憶快取</h3>
          <button
            type="button"
            className="danger-btn"
            onClick={onClearCache}
            disabled={cacheEntries.length === 0}
            data-testid="clear-cache-btn"
          >
            清除記憶
          </button>
        </div>
        {cacheEntries.length > 0 ? (
          <ul className="cache-list" data-testid="debug-cache-list">
            {cacheEntries.map((entry) => (
              <li key={entry.rawKeys} className="cache-item">
                <span className="mono">{JSON.stringify(entry.rawKeys)}</span>
                <span className={`mini-badge ${entry.preferred === 'zh' ? 'lang-zh' : 'lang-en'}`}>
                  {entry.preferred.toUpperCase()}
                </span>
                <span className="cache-counts mono">
                  中:{entry.zhCount} / 英:{entry.enCount}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted-note">尚無個人修正紀錄（按 Tab 切換語系時自動學習）</p>
        )}
      </div>
    </aside>
  );
}
