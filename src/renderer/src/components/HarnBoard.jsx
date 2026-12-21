import { useCallback, useEffect, useState } from 'react';

export const HARN_URL = 'http://127.0.0.1:7778';

export default function HarnBoard({ t }) {
  const [state, setState] = useState('checking');

  const check = useCallback(() => {
    setState('checking');
    fetch(`${HARN_URL}/api/projects`, { mode: 'no-cors', cache: 'no-store' }).then(
      () => setState('up'),
      () => setState('down')
    );
  }, []);

  useEffect(check, [check]);

  if (state === 'up') return <iframe className="harn-frame" src={HARN_URL} title={t('view.harn')} />;

  return (
    <div className="empty-state harn-empty">
      <div className="empty-title">{state === 'checking' ? t('harn.checking') : t('harn.offlineTitle')}</div>
      {state === 'down' && (
        <>
          <div className="empty-sub">{t('harn.offlineSub', { url: HARN_URL.replace('http://', '') })}</div>
          <button className="harn-retry" onClick={check}>{t('harn.retry')}</button>
        </>
      )}
    </div>
  );
}
