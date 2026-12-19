import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useLang } from './i18n';
import { Student, Admin, Supervisor } from './auth';
import { ToastProvider, Loading } from './components/ui';
import LoginForm from './components/LoginForm';
import ResetPassword from './components/ResetPassword';
import Landing from './pages/Landing';
import StudentLayout from './pages/student/StudentLayout';
import Dashboard from './pages/student/Dashboard';
import Track from './pages/student/Track';
import RoutesPage from './pages/student/RoutesPage';
import CampusMap from './pages/student/CampusMap';
import Reserve from './pages/student/Reserve';
import Notifications from './pages/student/Notifications';
import History from './pages/student/History';
import Report from './pages/student/Report';
import Settings from './pages/student/Settings';
import NotFound from './pages/NotFound';
import Schedule from './pages/student/Schedule';
import Errands from './pages/student/Errands';
import Timetable from './pages/Timetable';
import OfflineBanner from './components/OfflineBanner';
import LostFound from './pages/student/LostFound';

// Admin and driver screens load on demand: a student (usually on a phone) never downloads them (A2-N24 bundle split).
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout'));
const Monitor = lazy(() => import('./pages/admin/Monitor'));
const Buses = lazy(() => import('./pages/admin/Buses'));
const RoutesAdmin = lazy(() => import('./pages/admin/RoutesAdmin'));
const Drivers = lazy(() => import('./pages/admin/Drivers'));
const Schedules = lazy(() => import('./pages/admin/Schedules'));
const Reservations = lazy(() => import('./pages/admin/Reservations'));
const Updates = lazy(() => import('./pages/admin/Updates'));
const Reports = lazy(() => import('./pages/admin/Reports'));
const Issues = lazy(() => import('./pages/admin/Issues'));
const Audit = lazy(() => import('./pages/admin/Audit'));
const Outbox = lazy(() => import('./pages/admin/Outbox'));
const Places = lazy(() => import('./pages/admin/Places'));
const Optimise = lazy(() => import('./pages/admin/Optimise'));
const Sos = lazy(() => import('./pages/admin/Sos'));
const Accessibility = lazy(() => import('./pages/admin/Accessibility'));
const Students = lazy(() => import('./pages/admin/Students')); // A2-GAP1
const LostFoundAdmin = lazy(() => import('./pages/admin/LostFound'));
const DriverApp = lazy(() => import('./pages/driver/DriverApp')); // M2
const Supervisors = lazy(() => import('./pages/admin/Supervisors')); // bus supervisor role
const SupervisorIncidents = lazy(() => import('./pages/admin/SupervisorIncidents'));
// Bus supervisor area (docs/BUS_SUPERVISOR_PLAN.md): its own chunks, never downloaded by students.
const SupervisorLayout = lazy(() => import('./pages/supervisor/SupervisorLayout'));
const SupToday = lazy(() => import('./pages/supervisor/Today'));
const SupBusDetail = lazy(() => import('./pages/supervisor/BusDetail'));
const SupTripManifest = lazy(() => import('./pages/supervisor/TripManifest'));
const SupIncidents = lazy(() => import('./pages/supervisor/Incidents'));
const SupSettings = lazy(() => import('./pages/supervisor/Settings'));

export default function App() {
  const lang = useLang(); // switching language remounts the pages so every string re-renders
  return (
    <ToastProvider>
      <OfflineBanner />
      <Student.Provider>
        <Admin.Provider>
          <Supervisor.Provider>
            <Suspense fallback={<Loading />}>
              <Routes key={lang}>
                <Route path="/" element={<Landing />} />
                <Route path="/timetable" element={<Timetable />} />
                <Route path="/student/login" element={<LoginForm role="student" auth={Student} />} />
                <Route path="/admin/login" element={<LoginForm role="admin" auth={Admin} />} />
                <Route path="/student/reset-password" element={<ResetPassword role="student" />} />
                <Route path="/admin/reset-password" element={<ResetPassword role="admin" />} />
                <Route path="/supervisor/login" element={<LoginForm role="supervisor" auth={Supervisor} />} />
                <Route path="/supervisor/reset-password" element={<ResetPassword role="supervisor" />} />
                <Route path="/driver" element={<DriverApp />} />
                {/* M2: own login and cookie, no Student/Admin guard */}

                <Route
                  path="/student"
                  element={
                    <Student.Protected>
                      <StudentLayout />
                    </Student.Protected>
                  }
                >
                  <Route index element={<Dashboard />} />
                  <Route path="track" element={<Track />} />
                  <Route path="routes" element={<RoutesPage />} />
                  <Route path="campus-map" element={<CampusMap />} />
                  <Route path="reserve" element={<Reserve />} />
                  <Route path="notifications" element={<Notifications />} />
                  <Route path="history" element={<History />} />
                  <Route path="report" element={<Report />} />
                  <Route path="schedule" element={<Schedule />} />
                  <Route path="errands" element={<Errands />} />
                  <Route path="lost-found" element={<LostFound />} />
                  <Route path="settings" element={<Settings />} />
                </Route>

                <Route
                  path="/admin"
                  element={
                    <Admin.Protected>
                      <AdminLayout />
                    </Admin.Protected>
                  }
                >
                  <Route index element={<Monitor />} />
                  <Route path="buses" element={<Buses />} />
                  <Route path="routes" element={<RoutesAdmin />} />
                  <Route path="drivers" element={<Drivers />} />
                  <Route path="schedules" element={<Schedules />} />
                  <Route path="reservations" element={<Reservations />} />
                  <Route path="updates" element={<Updates />} />
                  <Route path="reports" element={<Reports />} />
                  <Route path="issues" element={<Issues />} />
                  <Route path="audit" element={<Audit />} />
                  <Route path="outbox" element={<Outbox />} />
                  <Route path="places" element={<Places />} />
                  <Route path="optimise" element={<Optimise />} />
                  <Route path="lost-found" element={<LostFoundAdmin />} />
                  <Route path="sos" element={<Sos />} />
                  <Route path="accessibility" element={<Accessibility />} />
                  <Route path="students" element={<Students />} />
                  <Route path="supervisors" element={<Supervisors />} />
                  <Route path="incidents" element={<SupervisorIncidents />} />
                </Route>

                <Route
                  path="/supervisor"
                  element={
                    <Supervisor.Protected>
                      <SupervisorLayout />
                    </Supervisor.Protected>
                  }
                >
                  <Route index element={<SupToday />} />
                  <Route path="buses/:id" element={<SupBusDetail />} />
                  <Route path="trips/:id" element={<SupTripManifest />} />
                  <Route path="incidents" element={<SupIncidents />} />
                  <Route path="settings" element={<SupSettings />} />
                </Route>
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </Supervisor.Provider>
        </Admin.Provider>
      </Student.Provider>
    </ToastProvider>
  );
}
