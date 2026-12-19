import { Student } from '../../auth';
import Shell from '../../components/Shell';
import ChatBot from '../../components/ChatBot';
import { usePoll } from '../../hooks';
import { api } from '../../api';
import { useNavigate } from 'react-router-dom';
import { POLL } from '../../constants';

// Grouped by what a student is trying to do (usability fix D): the daily three first.
const NAV = [
  { group: 'My bus' },
  { to: '/student', label: 'Home', icon: 'home', end: true },
  { to: '/student/track', label: 'Track my bus', short: 'Track', icon: 'live' },
  { to: '/student/reserve', label: 'Reserve a seat', short: 'Reserve', icon: 'ticket' },
  { group: 'Plan' },
  { to: '/student/schedule', label: 'My timetable', short: 'Timetable', icon: 'cal' },
  { to: '/student/routes', label: 'Routes & stops', icon: 'route' },
  { to: '/student/campus-map', label: 'Campus map', icon: 'map' },
  { to: '/student/errands', label: 'Errand planner', icon: 'tasks' },
  { group: 'Me' },
  { to: '/student/notifications', label: 'Notifications', icon: 'bell' },
  { to: '/student/history', label: 'Trip history', icon: 'history' },
  { to: '/student/settings', label: 'My settings', icon: 'user' },
  { group: 'Help' },
  { to: '/student/report', label: 'Report a problem', icon: 'flag' },
  { to: '/student/lost-found', label: 'Lost and found', icon: 'box' },
];

// on phones these four sit in a bottom tab bar; everything else is under "More"
const TABS = ['/student', '/student/track', '/student/reserve', '/student/schedule'];

export default function StudentLayout() {
  const { user, logout } = Student.useAuth();
  const nav = useNavigate();
  const unread = usePoll(() => api.get('/api/student/auth/me'), POLL.ROUTINE);
  return (
    <>
      <Shell
        role="student"
        nav={NAV}
        tabs={TABS}
        user={user}
        counts={{ '/student/notifications': unread.data?.unread ?? 0 }}
        onLogout={async () => {
          await logout();
          nav('/');
        }}
      />
      <ChatBot />
    </>
  );
}
