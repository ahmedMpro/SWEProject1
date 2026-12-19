import { useNavigate } from 'react-router-dom';
import { Supervisor } from '../../auth';
import Shell from '../../components/Shell';
import { usePoll } from '../../hooks';
import { api } from '../../api';
import { POLL } from '../../constants';

// Bus supervisor area (docs/BUS_SUPERVISOR_PLAN.md §3.2): same shell as the other roles, phone-first, few entries.
const NAV = [
  { group: 'Today' },
  { to: '/supervisor', label: 'My buses', short: 'Buses', icon: 'bus', end: true },
  { to: '/supervisor/incidents', label: 'Incidents', icon: 'flag' },
  { group: 'Account' },
  { to: '/supervisor/settings', label: 'Settings', icon: 'tune' },
];
const TABS = ['/supervisor', '/supervisor/incidents'];

export default function SupervisorLayout() {
  const { user, logout } = Supervisor.useAuth();
  const nav = useNavigate();
  const inc = usePoll(() => api.get('/api/supervisor/incidents?limit=1'), POLL.BACKGROUND);
  return (
    <Shell
      role="supervisor"
      nav={NAV}
      tabs={TABS}
      user={user}
      counts={{ '/supervisor/incidents': inc.data?.open ?? 0 }}
      onLogout={async () => {
        await logout();
        nav('/');
      }}
    />
  );
}
