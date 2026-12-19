import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, Link, useLocation } from 'react-router-dom';
import Icon from './Icons';
import LangSwitch from './LangSwitch';
import ThemeSwitch from './ThemeSwitch';
import { t, isAr } from '../i18n';
import { usePoll, useAppSkin } from '../hooks';
import { api } from '../api';
import { SimBanner } from './ui';
import { POLL } from '../constants';

/** The nav entry for the current page, plus the group it sits in (for the top bar's "where am I" line). */
function useCurrent(nav) {
  const { pathname } = useLocation();
  let group = null;
  let hit = null;
  for (const n of nav) {
    if (n.group) {
      group = n.group;
      continue;
    }
    const match = n.end ? pathname === n.to : pathname === n.to || pathname.startsWith(`${n.to}/`);
    if (match && (!hit || n.to.length > hit.item.to.length)) hit = { item: n, group };
  }
  return hit;
}

const ROLE_LABEL = {
  admin: ['Administrator', 'Administrator navigation', 'Control room'],
  supervisor: ['Bus supervisor', 'Supervisor navigation', 'Field supervision'],
  student: ['Student', 'Student navigation', 'Student'],
};
const roleText = (role, i) => t((ROLE_LABEL[role] ?? ROLE_LABEL.student)[i]);
const initials = (name = '') =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase();

/** Account button in the top bar: who is signed in, language, theme and sign out, in one place instead of the sidebar foot. */
function AccountMenu({ user, role, onLogout }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const btn = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const out = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    const esc = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        btn.current?.focus();
      }
    };
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', out);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div className="cm-acct" ref={box}>
      <button
        type="button"
        ref={btn}
        className="cm-acct-btn"
        aria-expanded={open}
        aria-haspopup="true"
        aria-controls="cm-acct-pop"
        onClick={() => setOpen(!open)}
      >
        <span className="cm-avatar" aria-hidden="true">
          {initials(user.name)}
        </span>
        <span className="cm-acct-name">{user.name.split(' ')[0]}</span>
      </button>
      {open && (
        <div className="cm-acct-pop" id="cm-acct-pop" role="group" aria-label={t('Account')}>
          <div className="cm-acct-who">
            <b>{user.name}</b>
            <span dir="ltr">{user.email}</span>
            <span className="cm-role">{roleText(role, 0)}</span>
          </div>
          <div className="cm-acct-row">
            <span>{t('Language')}</span>
            <LangSwitch />
          </div>
          <div className="cm-acct-row">
            <span>{t('Theme')}</span>
            <ThemeSwitch />
          </div>
          <button type="button" className="btn secondary cm-signout" onClick={onLogout}>
            <Icon name="logout" size={16} />
            {t('Sign out')}
          </button>
        </div>
      )}
    </div>
  );
}

export default function Shell({ role, nav, user, onLogout, counts = {}, tabs = [] }) {
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('side-collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem('side-collapsed', c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });
  const loc = useLocation();
  const here = useCurrent(nav);
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const k = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open]);
  useAppSkin(); // the landing page keeps its own look
  const overview = usePoll(() => api.get('/api/public/overview'), POLL.BACKGROUND);
  const total = Object.values(counts).reduce((a, b) => a + (b > 0 ? b : 0), 0);
  const tabItems = tabs.map((to) => nav.find((n) => n.to === to)).filter(Boolean);

  return (
    <div className={`cm-shell ${role} ${collapsed ? 'collapsed' : ''} ${tabItems.length ? 'has-tabs' : ''}`}>
      <a className="skip" href="#main">
        {t('Skip to content')}
      </a>
      {open && <div className="cm-scrim" onClick={() => setOpen(false)} />}
      <aside className={`cm-side ${open ? 'open' : ''}`} id="sidenav" aria-label={roleText(role, 1)}>
        <div className="cm-side-head">
          <Link to="/" className="cm-brand" title={t('Campus in Motion')}>
            <span className="cm-mark" aria-hidden="true">
              <Icon name="bus" size={18} />
            </span>
            <span className="cm-brand-txt side-label">
              <b>{t('Campus in Motion')}</b>
              <small>{roleText(role, 2)}</small>
            </span>
          </Link>
          <button type="button" className="cm-close" onClick={() => setOpen(false)} aria-label={t('Close menu')}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <nav className="cm-nav">
          {nav.map((n) =>
            n.group ? (
              <div key={`g-${n.group}`} className="cm-nav-group side-label" role="presentation">
                {t(n.group)}
              </div>
            ) : (
              <NavLink
                key={n.to}
                to={n.to}
                end={n.end}
                className={({ isActive }) => (isActive ? 'active' : '')}
                title={collapsed ? t(n.label) : undefined}
              >
                <Icon name={n.icon} size={18} />
                <span className="side-label">{t(n.label)}</span>
                {counts[n.to] > 0 && (
                  <span className="cm-count" aria-label={t('{n} new', { n: counts[n.to] })}>
                    {counts[n.to]}
                  </span>
                )}
              </NavLink>
            ),
          )}
        </nav>
        <button
          type="button"
          className="cm-collapse"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          aria-controls="sidenav"
        >
          <Icon name={collapsed !== isAr() ? 'chevright' : 'chevleft'} size={16} />
          <span className="side-label">{collapsed ? t('Expand menu') : t('Collapse menu')}</span>
        </button>
      </aside>
      <div className="cm-col">
        <header className="cm-top">
          <button
            type="button"
            className="cm-menu"
            onClick={() => setOpen(true)}
            aria-expanded={open}
            aria-controls="sidenav"
            aria-label={t('Menu')}
          >
            <Icon name="menu" size={20} />
            {total > 0 && <span className="cm-menu-dot" aria-hidden="true" />}
          </button>
          <div className="cm-where">
            {here?.group && <span className="cm-where-group">{t(here.group)}</span>}
            <b>{here ? t(here.item.label) : t('Campus in Motion')}</b>
          </div>
          <AccountMenu user={user} role={role} onLogout={onLogout} />
        </header>
        <main className="main cm-main" id="main" tabIndex={-1}>
          <SimBanner mode={overview.data?.data_mode} />
          <Outlet />
        </main>
      </div>

      {tabItems.length > 0 && (
        <nav className="cm-tabbar" aria-label={t('Quick navigation')}>
          {tabItems.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}>
              <Icon name={n.icon} size={22} />
              <span>{t(n.short ?? n.label)}</span>
              {counts[n.to] > 0 && <span className="cm-count">{counts[n.to]}</span>}
            </NavLink>
          ))}
          <button type="button" onClick={() => setOpen(true)} aria-expanded={open} aria-controls="sidenav">
            <Icon name="grid" size={22} />
            <span>{t('More')}</span>
          </button>
        </nav>
      )}
    </div>
  );
}
