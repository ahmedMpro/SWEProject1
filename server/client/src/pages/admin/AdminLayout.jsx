import { useNavigate } from 'react-router-dom';
import { Admin } from '../../auth';
import Shell from '../../components/Shell';
import { usePoll } from '../../hooks';
import { api } from '../../api';
import { POLL } from '../../constants';

// Grouped by how often an administrator needs them (usability fix C): today's work first, SOS near the top.
const NAV = [
  { group: 'Today' },
  { to: '/admin', label: 'Live monitor', icon: 'live', end: true },
  { to: '/admin/sos', label: 'SOS alerts', icon: 'siren' },
  { to: '/admin/schedules', label: 'Trips & timetable', icon: 'cal' },
  { to: '/admin/reservations', label: 'Reservations', icon: 'ticket' },
  { to: '/admin/updates', label: 'Service updates', icon: 'megaphone' },
  { to: '/admin/issues', label: 'Student issues', icon: 'flag' },
  { to: '/admin/incidents', label: 'Field incidents', icon: 'alert' }, // reported by bus supervisors
  { group: 'Fleet' },
  { to: '/admin/buses', label: 'Buses', icon: 'bus' },
  { to: '/admin/drivers', label: 'Drivers', icon: 'users' },
  { to: '/admin/routes', label: 'Routes & stops', icon: 'route' },
  { group: 'People' },
  { to: '/admin/students', label: 'Students', icon: 'idcard' }, // A2-GAP1
  { to: '/admin/supervisors', label: 'Bus supervisors', icon: 'users' },
  { group: 'Planning' },
  { to: '/admin/reports', label: 'Reports', icon: 'chart' },
  { to: '/admin/optimise', label: 'Timetable suggestions', icon: 'tune' },
  { group: 'More' },
  { to: '/admin/lost-found', label: 'Lost and found', icon: 'box' },
  { to: '/admin/places', label: 'Places', icon: 'building' },
  { to: '/admin/accessibility', label: 'Accessibility', icon: 'access' },
  { to: '/admin/audit', label: 'Audit log', icon: 'shield' },
];
const OUTBOX = { to: '/admin/outbox', label: 'Email outbox', icon: 'mail' };

export default function AdminLayout() {
  const { user, logout } = Admin.useAuth();
  const nav = useNavigate();
  const ov = usePoll(() => api.get('/api/admin/overview'), POLL.OVERVIEW);
  const me = usePoll(() => api.get('/api/admin/auth/me'), POLL.ONCE);
  const sos = usePoll(() => api.get('/api/sos?status=new'), POLL.STATUS);
  const nav_ = me.data?.mail?.provider === 'outbox' ? [...NAV, OUTBOX] : NAV;
  return (
    <Shell
      role="admin"
      nav={nav_}
      user={user}
      counts={{
        '/admin': ov.data?.open_anomalies ?? 0,
        '/admin/issues': ov.data?.open_issues ?? 0,
        '/admin/sos': sos.data?.counts?.new ?? 0,
        '/admin/incidents': ov.data?.open_incidents ?? 0,
      }}
      onLogout={async () => {
        await logout();
        nav('/');
      }}
    />
  );
}
