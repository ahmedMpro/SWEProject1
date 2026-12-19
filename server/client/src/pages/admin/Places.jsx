import { useState } from 'react';
import { api } from '../../api';
import { useDocumentTitle } from '../../hooks';
import { Async, PageHead, Empty, useToast, useConfirm } from '../../components/ui';
import FormModal from '../../components/FormModal';
import Pager from '../../components/Pager';
import { useServerList, SearchSort } from '../../components/ListTools';
import { t } from '../../i18n';
import { DAY_KEYS } from '../../format';

const CATS = [
  'bank',
  'pharmacy',
  'printing',
  'food',
  'registrar',
  'library',
  'clinic',
  'worship',
  'building',
  'shop',
  'other',
];
const CAT_LABEL = {
  bank: 'Bank',
  pharmacy: 'Pharmacy',
  printing: 'Printing',
  food: 'Food',
  registrar: 'Registrar',
  library: 'Library',
  clinic: 'Clinic',
  worship: 'Place of worship',
  building: 'Building',
  shop: 'Shop',
  other: 'Other',
};
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const num = (v) => (v === '' || v == null ? '' : Number(v));

export default function Places() {
  useDocumentTitle('Places');
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [area, setArea] = useState('');
  const paged = useServerList('/api/admin/places', { filters: { area }, defaultSort: 'area' });
  const list = paged.state;
  const [edit, setEdit] = useState(null); // null | 'new' | place

  const fields = [
    { key: 'name_en', label: t('English name'), required: true, max: 80 },
    { key: 'name_ar', label: t('Arabic name'), max: 80 },
    {
      key: 'area',
      label: t('Area'),
      type: 'select',
      noBlank: true,
      options: [
        { value: 'off_campus', label: t('Outside campus') },
        { value: 'campus', label: t('On campus') },
      ],
    },
    {
      key: 'category',
      label: t('Category'),
      type: 'select',
      noBlank: true,
      options: CATS.map((c) => ({ value: c, label: t(CAT_LABEL[c]) })),
    },
    {
      key: 'paste',
      label: t('Paste coordinates'),
      hint: t('From a map: "30.0444, 31.2357". Fills latitude and longitude.'),
      validate: (v) =>
        !v || /^\s*-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*$/.test(v) ? '' : t('Use the form "latitude, longitude"'),
    },
    { key: 'lat', label: t('Latitude'), type: 'number', min: -90, max: 90, step: 'any' },
    { key: 'lng', label: t('Longitude'), type: 'number', min: -180, max: 180, step: 'any' },
    {
      key: 'walk_min_from_campus_stop',
      label: t('Walk from the campus stop (min)'),
      type: 'number',
      int: true,
      min: 0,
      max: 60,
    },
    {
      key: 'default_stay_min',
      label: t('Usual time spent here (min)'),
      type: 'number',
      int: true,
      min: 1,
      max: 240,
      required: true,
    },
    { key: 'opens', label: t('Opens (HH:MM)'), pattern: HHMM, placeholder: '09:00' },
    { key: 'closes', label: t('Closes (HH:MM)'), pattern: HHMM, placeholder: '17:00' },
    {
      key: 'closed_days',
      label: t('Closed days'),
      hint: t('Comma separated, for example fri,sat'),
      validate: (v) =>
        !v ||
        String(v)
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean)
          .every((d) => DAY_KEYS.includes(d))
          ? ''
          : t('Use sun, mon, tue, wed, thu, fri, sat'),
    },
    { key: 'active', label: t('Available to students'), type: 'checkbox' },
  ];

  const save = async (v) => {
    let { lat, lng } = v;
    if (v.paste && (lat === '' || lng === '')) {
      const [a, b] = v.paste.split(',').map((x) => Number(x.trim()));
      lat = a;
      lng = b;
    }
    const body = {
      name_en: v.name_en,
      name_ar: v.name_ar,
      area: v.area,
      category: v.category,
      lat: num(lat),
      lng: num(lng),
      walk_min_from_campus_stop: num(v.walk_min_from_campus_stop),
      default_stay_min: Number(v.default_stay_min),
      opens: v.opens || '',
      closes: v.closes || '',
      closed_days: String(v.closed_days || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean),
      active: v.active,
    };
    if (edit === 'new') await api.post('/api/admin/places', body);
    else await api.put(`/api/admin/places/${edit.id}`, body);
    toast(t('Place saved'));
    list.reload();
  };

  return (
    <>
      <PageHead
        title={t('Places')}
        actions={
          <button className="btn" onClick={() => setEdit('new')}>
            {t('Add place')}
          </button>
        }
      >
        {t(
          'Places the errand planner can use. Campus places come from the campus map. Add off-campus places yourself: nothing is invented, and a place without coordinates cannot get a travel-time estimate.',
        )}
      </PageHead>
      {dialog}
      <SearchSort
        id="pl"
        list={paged}
        placeholder={t('English or Arabic name')}
        sorts={[
          ['area', 'Area'],
          ['name', 'Name'],
          ['newest', 'Newest first'],
        ]}
      >
        <div className="seg" role="group" aria-label={t('Area')}>
          {[
            ['', 'All'],
            ['campus', 'On campus'],
            ['off_campus', 'Outside campus'],
          ].map(([v, l]) => (
            <button key={l} aria-pressed={area === v} onClick={() => setArea(v)}>
              {t(l)}
            </button>
          ))}
        </div>
      </SearchSort>
      <Async state={list} empty={(d) => d.places.length === 0}>
        {(d) => (
          <>
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>{t('Name')}</th>
                    <th>{t('Area')}</th>
                    <th>{t('Category')}</th>
                    <th>{t('Coordinates')}</th>
                    <th>{t('Hours')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.places.map((p) => (
                    <tr key={p.id} style={!p.active ? { opacity: 0.6 } : undefined}>
                      <td>
                        <b>{p.name_en}</b>
                        {p.name_ar && <div className="small muted">{p.name_ar}</div>}
                      </td>
                      <td>
                        <span className={`badge ${p.area === 'campus' ? 'sky' : 'navy'}`}>
                          {p.area === 'campus' ? t('On campus') : t('Outside campus')}
                        </span>
                      </td>
                      <td>{t(CAT_LABEL[p.category] ?? 'Other')}</td>
                      <td className="mono small" dir="ltr">
                        {p.lat != null ? (
                          `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`
                        ) : (
                          <span className="muted" dir="auto">
                            {t('Not set')}
                          </span>
                        )}
                      </td>
                      <td className="small">
                        {p.opens && p.closes ? `${p.opens}–${p.closes}` : t('Not set')}
                        {p.closed_days ? ` · ${t('closed')} ${p.closed_days}` : ''}
                      </td>
                      <td className="actions">
                        <div className="row-actions">
                          <button className="btn sm secondary" onClick={() => setEdit(p)}>
                            {t('Edit')}
                          </button>
                          <button
                            className="btn sm danger"
                            onClick={() =>
                              confirm({
                                title: 'Delete place',
                                danger: true,
                                confirmLabel: 'Delete',
                                body: t('Delete {name}? Plans that use it will stop working.', { name: p.name_en }),
                                onConfirm: async () => {
                                  await api.del(`/api/admin/places/${p.id}`);
                                  toast(t('Place deleted'));
                                  list.reload();
                                },
                              })
                            }
                          >
                            {t('Delete')}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager total={d.total} limit={d.limit} offset={d.offset} onChange={paged.setOffset} />
          </>
        )}
      </Async>
      {list.data?.places.length === 0 &&
        (paged.filtered || area ? (
          <Empty title={t('No places match')}>{t('Change the search or the filter.')}</Empty>
        ) : (
          <Empty title={t('No places yet')} />
        ))}
      {edit && (
        <FormModal
          title={edit === 'new' ? t('Add place') : t('Edit place')}
          fields={fields}
          submitLabel={t('Save')}
          initial={
            edit === 'new'
              ? { area: 'off_campus', category: 'other', default_stay_min: 15, active: true }
              : {
                  ...edit,
                  active: !!edit.active,
                  closed_days: edit.closed_days ?? '',
                  lat: edit.lat ?? '',
                  lng: edit.lng ?? '',
                  walk_min_from_campus_stop: edit.walk_min_from_campus_stop ?? '',
                  opens: edit.opens ?? '',
                  closes: edit.closes ?? '',
                }
          }
          onSubmit={save}
          onClose={() => setEdit(null)}
        />
      )}
    </>
  );
}
