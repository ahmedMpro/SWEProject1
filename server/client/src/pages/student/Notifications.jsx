import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { usePoll, useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, ErrorBox, useToast } from '../../components/ui';
import { fmtDateTime } from '../../format';
import { t, tn } from '../../i18n';
import { POLL } from '../../constants';

const KIND = {
  eta: 'Arrival',
  departure: 'Departure',
  update: 'Service update',
  reservation: 'Reservation',
  report: 'Your report',
  reminder: 'Reminder',
};
const PAGE = 20;

export default function Notifications() {
  useDocumentTitle('Notifications');
  const toast = useToast();
  // The newest page is polled; older pages are loaded on request. Everything seen is kept, so a new arrival never pushes an
  // item out of view, and "Mark read" updates the copy on screen straight away.
  const n = usePoll(() => api.get(`/api/student/notifications?limit=${PAGE}`), POLL.LISTS);
  const [items, setItems] = useState(() => new Map());
  const [older, setOlder] = useState(false); // true once "Show older" was used: then the cursor comes from that, not from the newest page
  const [cursor, setCursor] = useState(null);
  const [more, setMore] = useState({ busy: false, error: null });
  const [announce, setAnnounce] = useState('');
  const prevUnread = useRef(null);

  const merge = (rows) =>
    setItems((prev) => {
      const m = new Map(prev);
      rows.forEach((x) => m.set(x.id, x));
      return m;
    });
  useEffect(() => {
    if (!n.data) return;
    merge(n.data.notifications);
    if (!older) setCursor(n.data.next_before);
    if (prevUnread.current != null && n.data.unread > prevUnread.current)
      setAnnounce(tn(n.data.unread - prevUnread.current, '{n} new notification', '{n} new notifications'));
    prevUnread.current = n.data.unread;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n.data]);

  const list = [...items.values()].sort((a, b) => b.id - a.id);
  const unread = n.data?.unread ?? 0;

  const read = async (ids) => {
    try {
      await api.post('/api/student/notifications/read', ids ? { ids } : {});
      setItems((prev) => {
        const m = new Map(prev);
        m.forEach((x, id) => {
          if (!ids || ids.includes(id)) m.set(id, { ...x, read: true });
        });
        return m;
      });
      if (!ids) setAnnounce(t('All notifications marked as read'));
      n.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const showOlder = async () => {
    setMore({ busy: true, error: null });
    try {
      const d = await api.get(`/api/student/notifications?limit=${PAGE}&before=${cursor}`);
      merge(d.notifications);
      setOlder(true);
      setCursor(d.next_before);
      setMore({ busy: false, error: null });
    } catch (e) {
      setMore({ busy: false, error: e });
    }
  };

  return (
    <>
      <PageHead
        title={t('Notifications')}
        actions={
          unread > 0 && (
            <button className="btn secondary" onClick={() => read()}>
              {t('Mark all as read')}
            </button>
          )
        }
      >
        {t(
          'Arrival alerts, departure notices and service changes for your route. Choose what you receive in My settings.',
        )}
      </PageHead>
      <div className="sr-only" role="status" aria-live="polite">
        {announce}
      </div>
      <Async state={n} empty={(d) => d.notifications.length === 0 && list.length === 0}>
        {() => (
          <>
            <p className="small muted" aria-live="off">
              {unread > 0
                ? tn(unread, 'You have {n} unread notification', 'You have {n} unread notifications')
                : t('Everything is read')}
            </p>
            <div className="card" style={{ padding: 0 }} role="list" aria-label={t('Notifications')}>
              {list.map((x) => (
                <div key={x.id} role="listitem" className={`notif ${x.read ? '' : 'unread'}`}>
                  <span className="u" aria-hidden="true" />
                  <div>
                    <b>{x.title}</b>
                    {!x.read && <span className="sr-only"> {t('(unread)')}</span>}
                    <div>{x.body}</div>
                    <div className="small muted">
                      {KIND[x.kind] ? t(KIND[x.kind]) : x.kind} · {fmtDateTime(x.created_at)}
                    </div>
                  </div>
                  {!x.read && (
                    <button
                      type="button"
                      className="btn sm ghost"
                      aria-label={t('Mark “{title}” as read', { title: x.title })}
                      onClick={() => read([x.id])}
                    >
                      {t('Mark read')}
                    </button>
                  )}
                </div>
              ))}
            </div>
            {more.error && <ErrorBox error={more.error} onRetry={showOlder} />}
            {cursor != null ? (
              <div className="row">
                <button className="btn secondary" disabled={more.busy} aria-busy={more.busy} onClick={showOlder}>
                  {more.busy ? t('Loading…') : t('Show older notifications')}
                </button>
              </div>
            ) : (
              list.length > PAGE && <p className="small muted">{t('That is all your notifications.')}</p>
            )}
          </>
        )}
      </Async>
      {n.data && n.data.notifications.length === 0 && list.length === 0 && (
        <Empty title={t('You’re all caught up')}>
          {t('Alerts will appear here when your bus is close, leaves, or the service changes.')}
        </Empty>
      )}
    </>
  );
}
