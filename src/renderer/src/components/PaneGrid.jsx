import TerminalPane from './TerminalPane.jsx';

export default function PaneGrid({ panes, focusedId, onFocus, onClose, onHide, onShow, onNewHere, canOpen, fontSize, theme, t }) {
  const visible = panes.filter((p) => !p.hidden);
  const background = panes.filter((p) => p.hidden);

  const renderPane = (pane) => (
    <TerminalPane
      key={pane.paneId}
      pane={pane}
      hidden={pane.hidden}
      first={pane === visible[0]}
      focused={pane.paneId === focusedId}
      onFocus={() => onFocus(pane.paneId)}
      onClose={() => onClose(pane.paneId)}
      onHide={() => onHide(pane.paneId)}
      onNewHere={pane.cwd && canOpen ? () => onNewHere(pane.cwd, pane.title) : null}
      fontSize={fontSize}
      theme={theme}
      t={t}
    />
  );

  return (
    <main id="pane-area">
      {background.length > 0 && (
        <div className="background-bar">
          <span>{t('pane.inBackground')}</span>
          {background.map((pane) => (
            <button key={pane.paneId} title={t('pane.show')} onClick={() => onShow(pane.paneId)}>{pane.title}</button>
          ))}
        </div>
      )}
      <div className={`pane-grid layout-${visible.length}`}>
        {panes.map(renderPane)}
      </div>
      {visible.length === 0 && (
        <div className="empty-state">
          <div className="empty-title">{t('empty.title')}</div>
          <div className="empty-sub">{t('empty.sub')}</div>
        </div>
      )}
    </main>
  );
}
