import type { IMEState } from '../../core/types';

interface CandidateBarProps {
  state: IMEState;
  onSelectCandidate: (absoluteIndex: number) => void;
  onChangePage: (delta: -1 | 1) => void;
  onToggleLanguage: () => void;
}

export function CandidateBar({
  state,
  onSelectCandidate,
  onChangePage,
  onToggleLanguage,
}: CandidateBarProps) {
  const hasBuffer = state.rawBuffer.length > 0;
  const canToggle = hasBuffer || Boolean(state.lastCommittedToken);
  const langLabel = state.activeLanguage === 'zh' ? '中' : 'EN';

  const pageSize = state.candidatePageSize || 9;
  const totalCandidates = state.candidates.length;
  const totalPages = Math.max(1, Math.ceil(totalCandidates / pageSize));
  const currentPage = Math.min(state.candidatePage, totalPages - 1);
  const pageStart = currentPage * pageSize;
  const visibleCandidates = state.candidates.slice(pageStart, pageStart + pageSize);

  return (
    <div className="candidate-bar" data-testid="candidate-bar">
      <div className="candidate-bar-left">
        <span
          className={`lang-badge ${state.activeLanguage === 'zh' ? 'lang-zh' : 'lang-en'}`}
          data-testid="lang-badge"
        >
          {langLabel}
          {state.isLanguageLockedByUser ? ' 🔒' : ''}
        </span>

        {state.editingSyllableIndex !== null && (
          <span className="status-pill status-valid_prefix" data-testid="syllable-edit-badge">
            逐字選字：第 {state.editingSyllableIndex + 1} 字
          </span>
        )}

        {state.isSelectingCandidate && state.editingSyllableIndex === null && (
          <span className="status-pill status-valid_complete">選字中 (1-9 / Space翻頁)</span>
        )}

        {hasBuffer ? (
          <div className="candidate-list" role="listbox" aria-label="候選字詞">
            {visibleCandidates.map((cand, localIdx) => {
              const absoluteIdx = pageStart + localIdx;
              const isSelected = absoluteIdx === state.selectedCandidateIndex;
              return (
                <button
                  key={`${cand.text}-${absoluteIdx}`}
                  type="button"
                  className={`candidate-item ${isSelected ? 'selected' : ''} ${
                    state.isSelectingCandidate && isSelected ? 'selecting' : ''
                  }`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelectCandidate(absoluteIdx);
                  }}
                >
                  <span className="candidate-index">{localIdx + 1}</span>
                  <span className="candidate-text">{cand.text}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <span className="candidate-placeholder">
            {state.lastCommittedToken
              ? `上一個詞：「${state.lastCommittedToken.outputText}」(${state.lastCommittedToken.language.toUpperCase()})`
              : '直接盲打中文注音（大千鍵盤）或英文，免切換輸入法'}
          </span>
        )}
      </div>

      <div className="candidate-bar-right">
        {hasBuffer && totalPages > 1 && (
          <div className="page-controls" data-testid="candidate-pagination">
            <button
              type="button"
              className="page-btn"
              onMouseDown={(e) => {
                e.preventDefault();
                onChangePage(-1);
              }}
              title="上一頁 (PageUp)"
            >
              ‹
            </button>
            <span className="page-indicator mono">
              {currentPage + 1}/{totalPages}
            </span>
            <button
              type="button"
              className="page-btn"
              onMouseDown={(e) => {
                e.preventDefault();
                onChangePage(1);
              }}
              title="下一頁 (PageDown / Space)"
            >
              ›
            </button>
          </div>
        )}

        <button
          type="button"
          className="tab-toggle-btn"
          disabled={!canToggle}
          onMouseDown={(e) => {
            e.preventDefault();
            onToggleLanguage();
          }}
          title="按 Tab 一鍵反悔切換中/英文"
        >
          <kbd>Tab</kbd> 反悔切換
        </button>
      </div>
    </div>
  );
}
