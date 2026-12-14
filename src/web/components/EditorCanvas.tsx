import { useEffect, useRef, useState } from 'react';
import type { IMEState } from '../../core/types';
import { CandidateBar } from './CandidateBar';

interface EditorCanvasProps {
  state: IMEState;
  onKeyInput: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onSelectCandidate: (index: number) => void;
  onToggleLanguage: () => void;
  onClearText: () => void;
  onRunDemo: (keys: string[]) => void;
}

export function EditorCanvas({
  state,
  onKeyInput,
  onSelectCandidate,
  onToggleLanguage,
  onClearText,
  onRunDemo,
}: EditorCanvasProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    surfaceRef.current?.focus();
  }, []);

  return (
    <section className="editor-panel">
      <div className="editor-toolbar">
        <div className="toolbar-demos">
          <span className="toolbar-label">快速試打：</span>
          <button
            type="button"
            className="chip-btn"
            onClick={() => {
              onRunDemo([
                '1', ';', ' ', 'j', 'i', '3', ' ',
                ' ', 'f', 'i', 'x', ' ',
                '5', 'k', '4', 'e', 'k', '7', ' ',
                ' ', 'b', 'u', 'g', 'Enter',
              ]);
              surfaceRef.current?.focus();
            }}
          >
            幫我 fix 這個 bug
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => {
              onRunDemo(['a', 'i', ' ']);
              surfaceRef.current?.focus();
            }}
          >
            碰撞詞 ai␣
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => {
              onRunDemo(['r', 'u', ' ']);
              surfaceRef.current?.focus();
            }}
          >
            同音＋碰撞 ru␣
          </button>
        </div>

        <button
          type="button"
          className="ghost-btn"
          onClick={() => {
            onClearText();
            surfaceRef.current?.focus();
          }}
        >
          清空編輯區
        </button>
      </div>

      <div
        ref={surfaceRef}
        tabIndex={0}
        role="textbox"
        aria-label="免切換中英文輸入法試打區"
        aria-multiline="true"
        data-testid="editor-surface"
        className={`editor-surface ${focused ? 'focused' : ''}`}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={onKeyInput}
      >
        <div className="editor-content">
          {state.committedText.length === 0 && state.preeditText.length === 0 ? (
            <span className="editor-placeholder">
              點此處開始打字（請先將系統輸入法切為英文模式以直接傳送大千鍵碼）…
            </span>
          ) : (
            <>
              <span className="committed-text" data-testid="committed-text">
                {state.committedText}
              </span>
              {state.preeditText.length > 0 && (
                <span
                  className={`preedit-text ${
                    state.activeLanguage === 'zh' ? 'preedit-zh' : 'preedit-en'
                  }`}
                  data-testid="preedit-text"
                >
                  {state.preeditText}
                </span>
              )}
            </>
          )}
          {focused && <span className="caret" aria-hidden="true" />}
        </div>
      </div>

      <CandidateBar
        state={state}
        onSelectCandidate={(idx) => {
          onSelectCandidate(idx);
          surfaceRef.current?.focus();
        }}
        onToggleLanguage={() => {
          onToggleLanguage();
          surfaceRef.current?.focus();
        }}
      />

      <div className="shortcut-hints">
        <span>
          <kbd>Space</kbd> 一聲 / 送出
        </span>
        <span>
          <kbd>Enter</kbd> 送出
        </span>
        <span>
          <kbd>↓</kbd>
          <kbd>↑</kbd>＋<kbd>1-9</kbd> 選同音字
        </span>
        <span>
          <kbd>Tab</kbd> 反悔切換中/英
        </span>
        <span>
          <kbd>Esc</kbd> 清除組字
        </span>
      </div>
    </section>
  );
}
