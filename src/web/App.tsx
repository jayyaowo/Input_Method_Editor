import { useCallback, useEffect, useRef, useState } from 'react';
import { IMEStateMachine } from '../core/engine';
import type { IMEState, UserCacheEntry } from '../core/types';
import { DebugInspector } from './components/DebugInspector';
import { EditorCanvas } from './components/EditorCanvas';
import { cloudDisambiguateClient } from './services/llmClient';
import { localStorageAdapter } from './services/localStorageAdapter';
import './styles.css';

const CLOUD_DEBOUNCE_MS = 120;

export function App() {
  const engineRef = useRef<IMEStateMachine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new IMEStateMachine({
      storage: localStorageAdapter,
      cloudDisambiguator: cloudDisambiguateClient,
      cloudTimeoutMs: 300,
    });
  }

  const [imeState, setImeState] = useState<IMEState>(() => engineRef.current!.getState());
  const [cacheEntries, setCacheEntries] = useState<UserCacheEntry[]>(() =>
    engineRef.current!.getUserCache().getAllEntries()
  );

  const debounceTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const cancelPendingCloud = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingCloud, [cancelPendingCloud]);

  const syncFromEngine = useCallback(() => {
    const engine = engineRef.current!;
    setImeState(engine.getState());
    setCacheEntries(engine.getUserCache().getAllEntries());
  }, []);

  const scheduleCloudScoring = useCallback(() => {
    cancelPendingCloud();
    debounceTimerRef.current = window.setTimeout(() => {
      const engine = engineRef.current;
      if (!engine) {
        return;
      }
      const controller = new AbortController();
      abortRef.current = controller;
      void engine.evaluateCloudScore(controller.signal).then((updatedState) => {
        if (!controller.signal.aborted) {
          setImeState(updatedState);
        }
      });
    }, CLOUD_DEBOUNCE_MS);
  }, [cancelPendingCloud]);

  const handleKeyInput = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const engine = engineRef.current!;
      const result = engine.processKey({
        key: e.key,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });

      if (result.consumed) {
        e.preventDefault();
        setImeState(result.state);
        setCacheEntries(engine.getUserCache().getAllEntries());

        if (result.shouldQueryCloud) {
          scheduleCloudScoring();
        } else {
          cancelPendingCloud();
        }
      }
    },
    [cancelPendingCloud, scheduleCloudScoring]
  );

  const handleSelectCandidate = useCallback(
    (index: number) => {
      cancelPendingCloud();
      engineRef.current!.selectCandidate(index);
      syncFromEngine();
    },
    [cancelPendingCloud, syncFromEngine]
  );

  const handleChangePage = useCallback(
    (delta: -1 | 1) => {
      engineRef.current!.changeCandidatePage(delta);
      syncFromEngine();
    },
    [syncFromEngine]
  );

  const handleToggleLanguage = useCallback(() => {
    cancelPendingCloud();
    engineRef.current!.processKey({ key: 'Tab' });
    syncFromEngine();
  }, [cancelPendingCloud, syncFromEngine]);

  const handleSetSelection = useCallback(
    (start: number, end: number) => {
      engineRef.current!.setSelection(start, end);
      syncFromEngine();
    },
    [syncFromEngine]
  );

  const handleInsertText = useCallback(
    (text: string) => {
      cancelPendingCloud();
      engineRef.current!.insertText(text);
      syncFromEngine();
    },
    [cancelPendingCloud, syncFromEngine]
  );

  const handleDeleteSelection = useCallback(() => {
    engineRef.current!.processKey({ key: 'Backspace' });
    syncFromEngine();
  }, [syncFromEngine]);

  const handleClearText = useCallback(() => {
    cancelPendingCloud();
    engineRef.current!.resetCommittedText('');
    syncFromEngine();
  }, [cancelPendingCloud, syncFromEngine]);

  const handleClearCache = useCallback(() => {
    engineRef.current!.getUserCache().clear();
    syncFromEngine();
  }, [syncFromEngine]);

  const handleRunDemo = useCallback(
    (keys: string[]) => {
      cancelPendingCloud();
      const engine = engineRef.current!;
      for (const key of keys) {
        engine.processKey({ key });
      }
      syncFromEngine();
    },
    [cancelPendingCloud, syncFromEngine]
  );

  return (
    <div className="app-shell">
      <header className="app-header">
        <div>
          <h1>Smart Bopomofo IME Sandbox</h1>
          <p className="app-subtitle">
            免切換中英文智慧注音輸入法 · Layer 1 結構驗證 × Layer 1.5 個人記憶 × Layer 2 混合權重
          </p>
        </div>
        <span className="version-pill">V1 Sandbox</span>
      </header>

      <main className="app-grid">
        <EditorCanvas
          state={imeState}
          onKeyInput={handleKeyInput}
          onSelectCandidate={handleSelectCandidate}
          onChangePage={handleChangePage}
          onToggleLanguage={handleToggleLanguage}
          onSetSelection={handleSetSelection}
          onInsertText={handleInsertText}
          onDeleteSelection={handleDeleteSelection}
          onClearText={handleClearText}
          onRunDemo={handleRunDemo}
        />

        <DebugInspector
          state={imeState}
          cacheEntries={cacheEntries}
          onClearCache={handleClearCache}
        />
      </main>
    </div>
  );
}
