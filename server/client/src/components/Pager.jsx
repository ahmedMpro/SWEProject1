// M3: Previous / Next paging for server-paged admin lists ({ total, limit, offset } from the API).
import { t } from '../i18n';

export default function Pager({ total, limit, offset, onChange, label }) {
  if (!total) return null;
  const a = offset + 1;
  const b = Math.min(offset + limit, total);
  return (
    <nav className="row between" aria-label={label ?? t('Pages')}>
      <span className="small muted" aria-live="polite">
        {t('Showing {a}–{b} of {c}', { a, b, c: total })}
      </span>
      {total > limit && (
        <div className="row" style={{ gap: 8 }}>
          <button
            className="btn sm secondary"
            disabled={offset === 0}
            onClick={() => onChange(Math.max(0, offset - limit))}
          >
            {t('Previous')}
          </button>
          <button className="btn sm secondary" disabled={b >= total} onClick={() => onChange(offset + limit)}>
            {t('Next')}
          </button>
        </div>
      )}
    </nav>
  );
}
