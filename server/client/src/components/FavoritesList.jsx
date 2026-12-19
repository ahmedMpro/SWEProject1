import { useState } from 'react';
import { api } from '../api';
import { usePoll } from '../hooks';
import { Async, Field, useConfirm, useToast } from './ui';
import { t } from '../i18n';
import { POLL } from '../constants';

/** Settings card: rename (label) and remove favourites. */
export default function FavoritesList() {
  const toast = useToast();
  const favs = usePoll(() => api.get('/api/student/favorites'), POLL.ONCE);
  const [ask, dialog] = useConfirm();
  const [edit, setEdit] = useState(null); // { id, label }
  const [err, setErr] = useState('');

  const saveLabel = async (e) => {
    e.preventDefault();
    setErr('');
    try {
      await api.patch(`/api/student/favorites/${edit.id}`, { label: edit.label });
      setEdit(null);
      toast(t('Favourite updated'));
      favs.refresh();
    } catch (e2) {
      setErr(e2.message);
    }
  };

  return (
    <div className="card stack">
      <h2 style={{ fontSize: '1.15rem' }}>{t('My favourites')}</h2>
      <Async state={favs}>
        {(d) =>
          d.favorites.length === 0 ? (
            <p className="small muted">
              {t('No favourites yet. Open Routes & stops and tap the star next to a collection point to add one.')}
            </p>
          ) : (
            <ul className="stack-sm" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {d.favorites.map((f) => (
                <li key={f.id} className="row between">
                  {edit?.id === f.id ? (
                    <form className="row" onSubmit={saveLabel} style={{ flex: 1 }}>
                      <Field label={t('Name')} id={`fl-${f.id}`}>
                        <input
                          id={`fl-${f.id}`}
                          className="input"
                          maxLength={40}
                          value={edit.label}
                          onChange={(e) => setEdit({ ...edit, label: e.target.value })}
                        />
                      </Field>
                      <button className="btn sm">{t('Save')}</button>
                      <button type="button" className="btn sm secondary" onClick={() => setEdit(null)}>
                        {t('Cancel')}
                      </button>
                    </form>
                  ) : (
                    <>
                      <div>
                        <b>{f.label || f.stop_name}</b>
                        <div className="small muted">
                          {f.label ? `${f.stop_name} · ` : ''}
                          {f.route_code} · {f.route_name}
                        </div>
                      </div>
                      <div className="row">
                        <button
                          className="btn sm secondary"
                          onClick={() => {
                            setErr('');
                            setEdit({ id: f.id, label: f.label ?? '' });
                          }}
                        >
                          {t('Rename')}
                        </button>
                        <button
                          className="btn sm danger"
                          onClick={() =>
                            ask({
                              title: 'Remove favourite',
                              danger: true,
                              confirmLabel: 'Remove',
                              body: t('Remove {name} from your favourites?', { name: f.label || f.stop_name }),
                              onConfirm: async () => {
                                await api.del(`/api/student/favorites/${f.id}`);
                                toast(t('Removed from favourites'));
                                favs.refresh();
                              },
                            })
                          }
                        >
                          {t('Remove')}
                        </button>
                      </div>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Async>
      {err && (
        <div className="alert error" role="alert">
          {err}
        </div>
      )}
      {dialog}
    </div>
  );
}
