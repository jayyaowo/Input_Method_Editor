import type { IMEState } from '../../core/types';

interface CandidateBarProps {
  state: IMEState;
  onSelectCandidate: (index: number) => void;
  onToggleLanguage: () => void;
}

export function CandidateBar({
  state,
  onSelectCandidate,
  onToggleLanguage,
}: CandidateBarProps) {
  const hasBuffer = state.rawBuffer.length > 0;
  const canToggle = hasBuffer || Boolean(state.lastCommittedToken);
  const langLabel = state.activeLanguage === 'zh' ? '中' : 'EN';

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

        {state.isSelectingCandidate && (
          <span className="status-pill status-valid_complete">選字中 (1-9 / Enter)</span>
        )}

        {hasBuffer ? (
          <div className="candidate-list" role="listbox" aria-label="候選字詞">
            {state.candidates.map((cand, idx) => {
              const isSelected = idx === state.selectedCandidateIndex;
              return (
                <button
                  key={`${cand.text}-${idx}`}
                  type="button"
                  className={`candidate-item ${isSelected ? 'selected' : ''} ${
                    state.isSelectingCandidate && isSelected ? 'selecting' : ''
                  }`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onSelectCandidate(idx);
                  }}
                >
                  <span className="candidate-index">{idx + 1}</span>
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
  );
}
