import { useState } from 'react';
import { api } from '../api';
import { usePoll } from '../hooks';
import { Async, Modal, useConfirm, useToast } from './ui';
import { ago, secondsSince } from '../format';
import { t, tn } from '../i18n';
import { POLL } from '../constants';

// Admin monitor panel (M2): which buses report from a REAL device, which from the Campus Simulator, when each bus key was last used,
// and how many batches / fixes the server refused in the last 24 hours. Keys are created, rotated and revoked here.
const DATA = { real: ['badge live', 'Real device'], simulated: ['badge warn', 'Simulated'], none: ['badge', 'No GPS'] };

export default function GpsDevices() {
  const dev = usePoll(() => api.get('/api/gps/devices'), POLL.STATUS);
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [issued, setIssued] = useState(null);

  const issue = async (d) => {
    try {
      const r = await api.post(`/api/gps/buses/${d.bus_id}/key`, { label: null });
      setIssued({ bus: d.number, key: r.key });
      dev.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const revoke = async (d) => {
    try {
      await api.del(`/api/gps/buses/${d.bus_id}/key`);
      toast(t('Key revoked.'));
      dev.refresh();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const hasSimulatorKey = (d) => d.has_key && d.key_simulated === 1; // the Campus Simulator holds this bus's key right now
  const ask = (d) =>
    d.has_key
      ? confirm({
          title: 'Replace this bus key?',
          body: hasSimulatorKey(d)
            ? t(
                'Bus {n} is being driven by the Campus Simulator. A new key stops the simulation of this bus at once.',
                { n: d.number },
              )
            : t(
                "The old key for bus {n} stops working at once. The driver's phone must be paired again with the new key.",
                { n: d.number },
              ),
          confirmLabel: 'Replace key',
          onConfirm: () => issue(d),
        })
      : issue(d);

  return (
    <section className="card stack" aria-labelledby="gpsdev-h">
      {dialog}
      <div className="card-head">
        <h2 id="gpsdev-h">{t('GPS devices')}</h2>
      </div>
      <Async state={dev}>
        {(d) => {
          const real = d.devices.filter((x) => x.data === 'real').length;
          const sim = d.devices.filter((x) => x.data === 'simulated').length;
          return (
            <>
              <p className="small muted">
                {t(
                  '{a} buses report from a real device, {b} from the demo simulator. Counts below are for the last 24 hours.',
                  { a: real, b: sim },
                )}
              </p>
              <div className="table-wrap">
                <table className="t">
                  <thead>
                    <tr>
                      <th>{t('Bus')}</th>
                      <th>{t('Position from')}</th>
                      <th>{t('Bus key')}</th>
                      <th>{t('Batches')}</th>
                      <th>{t('Batch errors')}</th>
                      <th>{t('Fixes refused')}</th>
                      <th>
                        <span className="sr-only">{t('Actions')}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.devices.map((x) => (
                      <tr key={x.bus_id}>
                        <td>
                          <span className="bus-chip">{x.number}</span>
                        </td>
                        <td>
                          <span className={DATA[x.data][0]}>{t(DATA[x.data][1])}</span>
                          {x.position_age_sec != null && (
                            <div className="small muted">{t('updated {when}', { when: ago(x.position_age_sec) })}</div>
                          )}
                        </td>
                        <td>
                          {x.has_key ? (
                            <>
                              <span className="mono" dir="ltr">
                                ••••{x.key_hint}
                              </span>
                              {hasSimulatorKey(x) && (
                                <>
                                  {' '}
                                  <span className="badge warn">{t('Campus Simulator')}</span>
                                </>
                              )}
                              <div className="small muted">
                                {x.last_used_at
                                  ? t('last used {when}', {
                                      when: ago(secondsSince(x.last_used_at, d.server_time)),
                                    })
                                  : t('never used')}
                              </div>
                            </>
                          ) : (
                            <span className="muted">{t('No key')}</span>
                          )}
                        </td>
                        <td>
                          {x.batches_24h}
                          <div className="small muted">{tn(x.fixes_24h, '{n} fix', '{n} fixes')}</div>
                        </td>
                        <td>
                          {x.batch_errors_24h > 0 ? (
                            <span className="badge warn">⚠ {x.batch_errors_24h}</span>
                          ) : (
                            <span className="muted">0</span>
                          )}
                        </td>
                        <td>
                          {x.rejected_24h > 0 ? (
                            <span className="badge warn">⚠ {x.rejected_24h}</span>
                          ) : (
                            <span className="muted">0</span>
                          )}
                          {(x.duplicates_24h > 0 || x.out_of_order_24h > 0) && (
                            <div className="small muted">
                              {t('{a} repeated, {b} late', { a: x.duplicates_24h, b: x.out_of_order_24h })}
                            </div>
                          )}
                        </td>
                        <td>
                          <div className="row" style={{ gap: 6 }}>
                            <button
                              className="btn sm secondary"
                              onClick={() => ask(x)}
                              aria-label={`${x.has_key ? t('Replace key') : t('Create key')} · ${t('Bus {n}', { n: x.number })}`}
                            >
                              {x.has_key ? t('Replace key') : t('Create key')}
                            </button>
                            {x.has_key && (
                              <button
                                className="btn sm danger outline"
                                onClick={() =>
                                  confirm({
                                    title: 'Revoke this bus key?',
                                    body: hasSimulatorKey(x)
                                      ? t('The Campus Simulator stops driving bus {n} at once.', { n: x.number })
                                      : t(
                                          'Bus {n} will stop being tracked from its phone until a new key is created.',
                                          { n: x.number },
                                        ),
                                    confirmLabel: 'Revoke key',
                                    danger: true,
                                    onConfirm: () => revoke(x),
                                  })
                                }
                                aria-label={`${t('Revoke key')} · ${t('Bus {n}', { n: x.number })}`}
                              >
                                {t('Revoke key')}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          );
        }}
      </Async>
      {issued && <KeyDialog issued={issued} onClose={() => setIssued(null)} />}
    </section>
  );
}

function KeyDialog({ issued, onClose }) {
  const toast = useToast();
  const link = `${window.location.origin}/driver#key=${issued.key}`;
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('Copied.'));
    } catch {
      toast(t('Could not copy. Select the text and copy it by hand.'), 'error');
    }
  };
  return (
    <Modal
      title={t('Key for bus {n}', { n: issued.bus })}
      onClose={onClose}
      footer={
        <button className="btn" onClick={onClose}>
          {t('Close')}
        </button>
      }
    >
      <div className="stack">
        <div className="alert warn" role="alert">
          {t('This is the only time the key is shown. Save it now; if it is lost, create a new one.')}
        </div>
        <label className="field">
          <span>{t('Bus key')}</span>
          <input className="input mono" dir="ltr" readOnly value={issued.key} onFocus={(e) => e.target.select()} />
        </label>
        <button className="btn sm secondary" onClick={() => copy(issued.key)}>
          {t('Copy key')}
        </button>
        <label className="field">
          <span>{t('Driver link (opens the driver screen and pairs the phone)')}</span>
          <input className="input mono" dir="ltr" readOnly value={link} onFocus={(e) => e.target.select()} />
        </label>
        <button className="btn sm secondary" onClick={() => copy(link)}>
          {t('Copy driver link')}
        </button>
      </div>
    </Modal>
  );
}
