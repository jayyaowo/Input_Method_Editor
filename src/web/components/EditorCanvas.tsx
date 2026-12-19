import { useEffect, useRef, useState } from 'react';
import type { IMEState } from '../../core/types';
import { CandidateBar } from './CandidateBar';

interface EditorCanvasProps {
  state: IMEState;
  onKeyInput: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onSelectCandidate: (index: number) => void;
  onChangePage: (delta: -1 | 1) => void;
  onToggleLanguage: () => void;
  onSetSelection: (start: number, end: number) => void;
  onInsertText: (text: string) => void;
  onDeleteSelection: () => void;
  onClearText: () => void;
  onRunDemo: (keys: string[]) => void;
}

export function EditorCanvas({
  state,
  onKeyInput,
  onSelectCandidate,
  onChangePage,
  onToggleLanguage,
  onSetSelection,
  onInsertText,
  onDeleteSelection,
  onClearText,
  onRunDemo,
}: EditorCanvasProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [capsLockOn, setCapsLockOn] = useState(false);
  const [osImeWarning, setOsImeWarning] = useState(false);
  const dragAnchorRef = useRef<number | null>(null);

  useEffect(() => {
    surfaceRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (typeof e.getModifierState === 'function') {
      setCapsLockOn(e.getModifierState('CapsLock'));
    }

    // Detect active OS-level CJK IME hijacking raw DaChen keystrokes
    if (e.nativeEvent.isComposing || e.key === 'Process' || e.keyCode === 229) {
      setOsImeWarning(true);
      return;
    }

    if (osImeWarning && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      setOsImeWarning(false);
    }

    onKeyInput(e);
  };

  const handleCopy = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (state.selectionStart !== state.selectionEnd) {
      const selectedText = state.committedText.slice(state.selectionStart, state.selectionEnd);
      e.clipboardData.setData('text/plain', selectedText);
      e.preventDefault();
    }
  };

  const handleCut = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (state.selectionStart !== state.selectionEnd) {
      const selectedText = state.committedText.slice(state.selectionStart, state.selectionEnd);
      e.clipboardData.setData('text/plain', selectedText);
      e.preventDefault();
      onDeleteSelection();
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const pasted = e.clipboardData.getData('text/plain');
    if (pasted) {
      e.preventDefault();
      onInsertText(pasted);
    }
  };

  const committed = state.committedText;
  const selStart = Math.max(0, Math.min(committed.length, state.selectionStart));
  const selEnd = Math.max(selStart, Math.min(committed.length, state.selectionEnd));
  const hasSelection = selStart !== selEnd;
  const isEmpty = committed.length === 0 && state.preeditText.length === 0;

  // Render preedit characters with optional per-syllable active highlight
  const preeditChars = Array.from(state.preeditText);

  const renderInteractiveChars = (sliceStart: number, sliceEnd: number, extraClass = '') => {
    const elements: React.ReactNode[] = [];
    for (let i = sliceStart; i < sliceEnd; i++) {
      const ch = committed[i];
      elements.push(
        <span
          key={i}
          data-char-index={i}
          className={`editor-char ${extraClass}`}
          onMouseDown={(e) => {
            if (state.rawBuffer.length > 0) return;
            e.stopPropagation();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const clickRightHalf = e.clientX > rect.left + rect.width / 2;
            const pos = clickRightHalf ? i + 1 : i;
            dragAnchorRef.current = pos;
            onSetSelection(pos, pos);
            surfaceRef.current?.focus();
          }}
          onMouseEnter={(e) => {
            if (dragAnchorRef.current === null || e.buttons !== 1 || state.rawBuffer.length > 0) {
              return;
            }
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const rightHalf = e.clientX > rect.left + rect.width / 2;
            const pos = rightHalf ? i + 1 : i;
            onSetSelection(dragAnchorRef.current, pos);
          }}
        >
          {ch}
        </span>
      );
    }
    return elements;
  };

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
                '1', ';', ' ', 'j', 'i', '3',
                'f', 'i', 'x', ' ',
                '5', 'k', '4', 'e', 'k', '7',
                'b', 'u', 'g', 'Enter',
              ]);
              surfaceRef.current?.focus();
            }}
          >
            幫我fix 這個bug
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
            同音＋翻頁 ru␣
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

      {(capsLockOn || osImeWarning) && (
        <div className="input-alert-banner" role="alert" data-testid="input-alert-banner">
          {osImeWarning && (
            <div>
              ⚠️ 偵測到您的<strong>系統中文輸入法</strong>正在攔截按鍵！請按 <kbd>Shift</kbd> 或{' '}
              <kbd>Ctrl+Space</kbd> 將電腦系統輸入法切換為<strong>英文（ENG）</strong>，沙盒才能直接接收大千注音鍵碼。
            </div>
          )}
          {capsLockOn && (
            <div>
              ⚠️ 偵測到 <strong>Caps Lock（大寫鎖定）</strong> 已開啟，大寫字母會一律被視為英文輸入。若要輸入中文請關閉 Caps Lock。
            </div>
          )}
        </div>
      )}

      <div
        ref={surfaceRef}
        tabIndex={0}
        role="textbox"
        aria-label="免切換中英文輸入法試打區"
        aria-multiline="true"
        data-testid="editor-surface"
        className={`editor-surface ${focused ? 'focused' : ''}`}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          dragAnchorRef.current = null;
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('editor-content')) {
            if (state.rawBuffer.length === 0) {
              dragAnchorRef.current = committed.length;
              onSetSelection(committed.length, committed.length);
            }
          }
          surfaceRef.current?.focus();
        }}
        onMouseUp={() => {
          dragAnchorRef.current = null;
        }}
        onKeyDown={handleKeyDown}
        onCompositionStart={() => setOsImeWarning(true)}
        onCopy={handleCopy}
        onCut={handleCut}
        onPaste={handlePaste}
      >
        <div className="editor-content">
          {isEmpty ? (
            <>
              <span className="editor-placeholder">
                點此處開始打字（請先將系統輸入法切為英文 ENG 模式以直接傳送大千鍵碼）…
              </span>
              {focused && <span className="caret" aria-hidden="true" />}
            </>
          ) : (
            <>
              {/* Hidden full text readout for backward-compatible test assertions */}
              <span className="sr-only" data-testid="committed-text">
                {committed}
              </span>

              {renderInteractiveChars(0, selStart)}

              {hasSelection && (
                <span className="selected-text" data-testid="selected-text">
                  {renderInteractiveChars(selStart, selEnd)}
                </span>
              )}

              {state.preeditText.length > 0 && (
                <span
                  className={`preedit-text ${
                    state.activeLanguage === 'zh' ? 'preedit-zh' : 'preedit-en'
                  }`}
                  data-testid="preedit-text"
                >
                  {state.editingSyllableIndex !== null && state.activeLanguage === 'zh'
                    ? preeditChars.map((ch, idx) => (
                        <span
                          key={idx}
                          className={
                            idx === state.editingSyllableIndex ? 'preedit-active-char' : undefined
                          }
                        >
                          {ch}
                        </span>
                      ))
                    : state.preeditText}
                </span>
              )}

              {focused && !hasSelection && <span className="caret" aria-hidden="true" />}

              {renderInteractiveChars(selEnd, committed.length)}
            </>
          )}
        </div>
      </div>

      <CandidateBar
        state={state}
        onSelectCandidate={(idx) => {
          onSelectCandidate(idx);
          surfaceRef.current?.focus();
        }}
        onChangePage={(delta) => {
          onChangePage(delta);
          surfaceRef.current?.focus();
        }}
        onToggleLanguage={() => {
          onToggleLanguage();
          surfaceRef.current?.focus();
        }}
      />

      <div className="shortcut-hints">
        <span>
          <kbd>Space</kbd> 一聲 / 送出 / 翻頁
        </span>
        <span>
          <kbd>←</kbd>
          <kbd>→</kbd> 移游標 / 組字內逐字選字
        </span>
        <span>
          <kbd>↓</kbd>
          <kbd>↑</kbd>＋<kbd>1-9</kbd> 選字
        </span>
        <span>
          <kbd>Tab</kbd> 反悔切換中/英
        </span>
        <span>
          <kbd>`</kbd>＋<kbd>,</kbd><kbd>.</kbd> 全形標點
        </span>
      </div>
    </section>
  );
}
