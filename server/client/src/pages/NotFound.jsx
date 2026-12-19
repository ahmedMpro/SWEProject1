import { Link } from 'react-router-dom';
import Icon from '../components/Icons';
import { useDocumentTitle } from '../hooks';
import { t } from '../i18n';

export default function NotFound() {
  useDocumentTitle('Page not found');

  return (
    <div className="auth" style={{ textAlign: 'center' }}>
      <div className="card auth-card stack" style={{ padding: '36px 28px', maxWidth: 480 }}>
        <div style={{ display: 'grid', placeItems: 'center', margin: '0 auto' }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 20,
              background: 'var(--soft)',
              color: 'var(--brand-ink)',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon name="map" size={32} />
          </div>
        </div>
        <div className="stack-sm">
          <span className="label" style={{ letterSpacing: '0.12em' }}>
            {t('404 Error')}
          </span>
          <h1 style={{ fontSize: '1.8rem' }}>{t('Stop Not Found')}</h1>
          <p className="muted">
            {t(
              'The page or route you are looking for does not exist, has been rescheduled, or is no longer in service.',
            )}
          </p>
        </div>
        <div className="row" style={{ justifyContent: 'center', gap: 12, marginTop: 8 }}>
          <Link to="/" className="btn">
            <Icon name="home" size={18} />
            {t('Return to Home')}
          </Link>
          <Link to="/student" className="btn secondary">
            <Icon name="bus" size={18} />
            {t('Student Portal')}
          </Link>
        </div>
      </div>
    </div>
  );
}
