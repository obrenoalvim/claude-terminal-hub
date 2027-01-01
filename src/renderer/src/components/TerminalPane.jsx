import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { registerTerminal } from '../terminals.js';

const THEMES = {
  dark: {
    background: '#08090c',
    foreground: '#e7e8ee',
    cursor: '#d97757',
    selectionBackground: 'rgba(217,119,87,0.35)',
  },
  light: {
    background: '#ffffff',
    foreground: '#1c1d24',
    cursor: '#c9663f',
    selectionBackground: 'rgba(201,102,63,0.25)',
  },
};

const ACTIVITY_DECAY_MS = 1500;
const AGENT_SCROLLBACK = 5000;

export default function TerminalPane({ pane, hidden, first, focused, onFocus, onClose, onHide, onNewHere, fontSize, theme, t }) {
  const bodyRef = useRef(null);
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const searchRef = useRef(null);
  const searchInputRef = useRef(null);
  const searchUsedRef = useRef(false);
  const activityTimerRef = useRef(null);
  const activeRef = useRef(false);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;
  const tRef = useRef(t);
  tRef.current = t;
  const { paneId, title, cwd, command, shell, agent } = pane;
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [status, setStatus] = useState('idle'); // idle | active | dead
  const [confirmClose, setConfirmClose] = useState(false);

  useEffect(() => {
    const term = new Terminal({
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
      fontSize: fontSize || 13,
      cursorBlink: true,
      ...(agent && { scrollback: AGENT_SCROLLBACK }),
      theme: THEMES[theme] || THEMES.dark,
    });
    termRef.current = term;
    const fit = new FitAddon();
    fitRef.current = fit;
    const search = new SearchAddon();
    searchRef.current = search;
    term.loadAddon(fit);
    term.loadAddon(search);
    term.open(bodyRef.current);
    if (!hiddenRef.current) fit.fit();
    const unregister = registerTerminal(paneId, term);

    window.api.startPty(paneId, { cwd, cols: term.cols, rows: term.rows, command, shell });

    const offData = window.api.onPtyData(paneId, (data) => {
      term.write(data);
      activeRef.current = true;
      setStatus('active');
      clearTimeout(activityTimerRef.current);
      activityTimerRef.current = setTimeout(() => {
        activeRef.current = false;
        setStatus('idle');
      }, ACTIVITY_DECAY_MS);
      if (data.includes('\x07') && !document.hasFocus()) {
        try { new Notification(tRef.current('app.name'), { body: tRef.current('notification.needsAttention', { title }) }); } catch { /* notifications may be unavailable */ }
      }
    });
    const offExit = window.api.onPtyExit(paneId, () => {
      activeRef.current = false;
      setStatus('dead');
      if (!document.hasFocus()) {
        try { new Notification(tRef.current('app.name'), { body: tRef.current('notification.terminalClosed', { title }) }); } catch { /* notifications may be unavailable */ }
      }
    });

    const onInput = term.onData((data) => window.api.sendInput(paneId, data));
    const onResize = term.onResize(({ cols, rows }) => window.api.resizePty(paneId, cols, rows));
    const onSelection = term.onSelectionChange(() => {
      const sel = term.getSelection();
      if (sel) navigator.clipboard.writeText(sel).catch(() => {});
    });

    const resizeObserver = new ResizeObserver(() => {
      if (!hiddenRef.current) fit.fit();
    });
    resizeObserver.observe(bodyRef.current);

    if (!agent) term.focus();

    return () => {
      unregister();
      clearTimeout(activityTimerRef.current);
      resizeObserver.disconnect();
      onInput.dispose();
      onResize.dispose();
      onSelection.dispose();
      offData();
      offExit();
      window.api.killPty(paneId);
      term.dispose();
    };
    // paneId identity never changes across this pane's lifetime; the rest are its launch params.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId]);

  useEffect(() => {
    if (termRef.current && fontSize) termRef.current.options.fontSize = fontSize;
  }, [fontSize]);

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = THEMES[theme] || THEMES.dark;
  }, [theme]);

  useEffect(() => {
    if (!hidden) fitRef.current?.fit();
  }, [hidden]);

  useEffect(() => {
    if (focused) termRef.current?.focus();
  }, [focused]);

  useEffect(() => {
    function onToggleSearch(e) {
      if (e.detail?.paneId !== paneId) return;
      setSearchOpen((open) => !open);
    }
    window.addEventListener('terminal:toggle-search', onToggleSearch);
    return () => window.removeEventListener('terminal:toggle-search', onToggleSearch);
  }, [paneId]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
    else if (searchUsedRef.current) termRef.current?.focus();
    searchUsedRef.current = searchOpen;
  }, [searchOpen]);

  const runSearch = (dir) => {
    if (!searchQuery) return;
    if (dir === 'next') searchRef.current?.findNext(searchQuery);
    else searchRef.current?.findPrevious(searchQuery);
  };

  const requestClose = () => setConfirmClose(true);

  return (
    <div className={`pane${focused ? ' focused' : ''}${first ? ' first' : ''}`} hidden={hidden} onMouseDown={onFocus}>
      <div className="pane-head">
        <div className="pane-title">
          <span className={`pane-dot${status === 'dead' ? ' dead' : ''}${status === 'active' ? ' active' : ''}`} />
          {agent && <span className="pane-badge">{t('pane.byClaude')}</span>}
          <span className="pane-title-text" title={title}>{title}</span>
        </div>
        <div className="pane-actions">
          {onNewHere && (
            <button
              className="pane-action"
              title={t('pane.newHere')}
              onClick={(e) => { e.stopPropagation(); onNewHere(); }}
            >
              +
            </button>
          )}
          <button className="pane-close" title={t('pane.close')} onClick={(e) => { e.stopPropagation(); requestClose(); }}>
            ✕
          </button>
        </div>
      </div>
      {confirmClose && (
        <div className="pane-confirm" onMouseDown={(e) => e.stopPropagation()}>
          <span>{t('pane.confirmClose')}</span>
          <div className="pane-confirm-actions">
            <button className="pane-confirm-cancel" onClick={() => setConfirmClose(false)}>{t('pane.cancel')}</button>
            <button className="pane-confirm-keep" onClick={() => { setConfirmClose(false); onHide(); }}>{t('pane.keepRunning')}</button>
            <button className="pane-confirm-ok" onClick={onClose}>{t('pane.close')}</button>
          </div>
        </div>
      )}
      {searchOpen && (
        <div className="pane-search" onMouseDown={(e) => e.stopPropagation()}>
          <input
            ref={searchInputRef}
            type="text"
            placeholder={t('pane.searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runSearch(e.shiftKey ? 'prev' : 'next');
              else if (e.key === 'Escape') setSearchOpen(false);
            }}
          />
          <button title={t('pane.searchPrev')} onClick={() => runSearch('prev')}>↑</button>
          <button title={t('pane.searchNext')} onClick={() => runSearch('next')}>↓</button>
          <button title={t('pane.searchClose')} onClick={() => setSearchOpen(false)}>✕</button>
        </div>
      )}
      <div className="pane-body" ref={bodyRef} />
    </div>
  );
}
