// M3: shared pieces for server-paged admin lists: state + query string, and the search/sort fields.
import { useEffect, useState } from 'react';
import { api } from '../api';
import { usePoll } from '../hooks';
import { useDebounced } from './ui';
import Icon from './Icons';
import { t } from '../i18n';
import { POLL } from '../constants';

/**
 * Server-side list state. `filters` is an object of extra query values ('' or null are left out).
 * Returns the usePoll state plus search/sort/offset controls; the page resets to the first page when a filter changes.
 */
export function useServerList(path, { filters = {}, defaultSort, limit = 25, ms = POLL.ONCE } = {}) {
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState(defaultSort);
  const [offset, setOffset] = useState(0);
  const q = useDebounced(search.trim(), 300);
  const f = Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== '' && v != null));
  const key = JSON.stringify(f);
  useEffect(() => {
    setOffset(0);
  }, [q, sort, key]);
  const params = new URLSearchParams({ limit, offset, ...(sort && { sort }), ...(q && { q }), ...f }).toString();
  const state = usePoll((signal) => api.get(`${path}?${params}`, signal), ms, [params]);
  return {
    state,
    search,
    setSearch,
    sort,
    setSort,
    offset,
    setOffset,
    filtered: Boolean(q || Object.keys(f).length || sort !== defaultSort),
  };
}

/**
 * One toolbar row: the page's filters (children), a search box and a sort select.
 * `sorts` is [[value, label], ...] with untranslated labels.
 */
export function SearchSort({ id, list, placeholder, sorts, children }) {
  return (
    <div className="toolbar" role="search">
      {children}
      <div className="tb-search">
        <Icon name="search" size={18} />
        <label className="sr-only" htmlFor={`${id}-q`}>
          {t('Search')}
        </label>
        <input
          id={`${id}-q`}
          type="search"
          className="input"
          value={list.search}
          maxLength={80}
          placeholder={placeholder}
          onChange={(e) => list.setSearch(e.target.value)}
        />
      </div>
      {sorts && (
        <div className="tb-sort">
          <label htmlFor={`${id}-s`}>{t('Sort')}</label>
          <select id={`${id}-s`} className="input" value={list.sort} onChange={(e) => list.setSort(e.target.value)}>
            {sorts.map(([v, l]) => (
              <option key={v} value={v}>
                {t(l)}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
