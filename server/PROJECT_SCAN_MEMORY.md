# PROJECT_SCAN_MEMORY — Campus in Motion (University Bus Tracking)

Scan date: 2026-11-24 · branch `main` @ 1ba710a · purpose: context for adding a `BUS_SUPERVISOR` role.

## 1. Stack
- npm workspaces monorepo (`package.json`): `server`, `client`, `simulator`. Node `>=22.13`. `npm run dev` = api + web via concurrently.
- **Server** (`server/`, ESM): Express 4.21, `pg` 8.23 (PostgreSQL), `jsonwebtoken` 9, `bcryptjs` 2.4, `cookie-parser`, `helmet` 8, `express-rate-limit` 7, `nodemailer` 10. No ORM.
- **Client** (`client/`): React 18.3, react-router-dom 6.28, Vite 5.4, Leaflet 1.9. Plain JS/JSX (no TypeScript). Own i18n (`client/src/i18n.js`, `ar.js`; default lang `ar`).
- **Simulator** (`simulator/`): separate Vite app, talks to `/api/sim` with `SIM_KEY` (never prod).
- Tests: `node --test --test-concurrency=1 server/test/*.test.js`; `server/test/helper.js` → `boot()` truncates a local `*_test` DB, seeds, starts app on random port; `Client` class = cookie jar + `X-CSRF: 1`.

## 2. Database
- DB access: `server/src/db/pool.js` — wrapper API `db.get / db.all / db.run / db.exec / db.tx`, `?` placeholders auto-converted to `$n`, INSERTs get `RETURNING *` (so `db.run(...).id`). Flags are `INTEGER 0/1` (code compares `= 1`); instants `TIMESTAMPTZ` → ISO strings; times-of-day `TEXT 'HH:MM'`.
- Migrations: `server/src/db/migrations/NNN_name.sql`, applied in filename order, all pending files in ONE transaction under an advisory lock, tracked in `schema_migrations`. Idempotent style (`IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` + re-add). Latest: `411_issue_thread.sql`. Numbering bands: 0xx base, 1xx perf, 2xx GPS/driver, 3xx ratings/lost-found, 4xx email/sos/a11y/fixes.
- Seeds: `server/src/db/seed.js` (`seedReference`, `seedUsers` — admin@campus.test, operations@campus.test, student@/student2@/student3@campus.test; passwords from `config.seedAdminPassword`/`seedStudentPassword`), `seed-miu*.js`, `seed-demo*.js`.

### Role modelling (the key fact)
- `users.role TEXT NOT NULL CHECK (role IN ('student','admin'))` — `001_init.sql:23`. Students and admins share `users` (email login, `failed_logins`, `locked_until`, `active`, student-only cols `student_no, route_id, stop_id, walk_minutes, notif_*, email_*`).
- **Drivers are NOT users.** `drivers` table (`id, name, phone, license_no, active`) + login columns added by `404_merge_driver_credentials.sql` (`username, password_hash, failed_logins, locked_until, last_login_at, login_created_by → users, login_*_at`; CHECK `drivers_login_pair`; unique `lower(username)`). Unique phone/licence (`406`).
- Core tables (`001_init.sql`): `stops`, `routes`, `route_stops(route_id, stop_id, seq)`, `drivers`, `buses(number UNIQUE, plate, capacity, driver_id→drivers, route_id→routes, status CHECK active|waiting|on_trip|delayed|out_of_service, status_note)`, `schedules`, `trips(schedule_id, bus_id, route_id, driver_id, service_date, scheduled_departure, direction, status CHECK scheduled|preparing|departed|completed|cancelled, delay_minutes, actual_departure, completed_at, progress_m, off_route, …)`, `bus_positions` (1 row/bus), `reservations(user_id, trip_id, stop_id, status CHECK confirmed|cancelled|completed|no_show, made_by CHECK student|admin, cancelled_by, note)`, `service_updates(created_by→users)`, `notifications(user_id, kind, dedupe_key UNIQUE per user)`, `issue_reports`, `audit_log(actor_id, actor_name, action, entity, entity_id, detail)`.
- Others: `sos_alerts` (`402`, acknowledged_by/resolved_by → users), `issue_messages` (`411`, `sender CHECK student|admin`), `bus_device_keys` (`201`), `trip_ratings` (`301`), lost & found (`302`), `email_queue` (`401`), `password_reset_tokens` (`405`), accessibility (`403`).
- One open trip per bus: unique partial index `trips_one_open_per_bus` (`410`).
- **Gap:** reservation statuses `completed` / `no_show` exist but no code path sets them → no attendance/boarding check today.

## 3. Backend auth / RBAC
- `server/src/config.js:90` → `cookieNames: { student: 'cm_student', admin: 'cm_admin' }`; `jwtSecret`; `cookieSecure`.
- `server/src/services/auth.js`: `login(db, role, email, pw)` (role is part of the lookup; lock after 5 fails for 10 min), `issue(res, user)` signs `{sub, role}` (8h, issuer `campus-motion`) into `cookieNames[user.role]`, `clear(res, role)`, `publicUser(u)`, `hashPassword`, `checkPasswordStrength`, `cookieOptions()`.
- `server/src/middleware/auth.js`: `requireRole(db, role)` reads ONLY that role's cookie, verifies JWT, checks `payload.role === role`, re-loads `users WHERE id AND role AND active=1` → `req.user`. `optionalRole` for `/auth/session` probe (200 `{user:null}` when signed out).
- Driver auth is separate & hand-rolled in `server/src/routes/driver.js` (`DRIVER_COOKIE='cm_driver'`, `requireDriver` → `req.driver`, JWT `role:'driver'`, username login).
- **One cookie per role** ⇒ the same browser can hold several sessions; no shared session; no permission matrix — authorisation = "which router + which guard".
- `middleware/csrf.js`: non-GET under `/api` needs `X-CSRF: 1` (except `/ingest/`). `middleware/rate-limit.js` `authLimits(role)` keys by `role:email`.
- `services/passwordReset.js`: `requestPasswordReset(db, role, email)` / `resetPassword(db, role, …)`; link = `${publicUrl}/${role}/reset-password` — role string doubles as URL segment.
- `services/audit.js` `audit(db, actor, action, entity, id, detail)` — actor = users row (or `{id:null,name}` for drivers).
- `services/notifier.js`: `notify(db, userId, …)`, `notifyAdmins` (`role='admin'`), `tripAudience`/`routeAudience` (`role='student'`). Hard-coded role filters also in `reminders.js:116`, `students.js`, `simulator.js:285`.

### Route mounting (`server/src/app.js`)
`/api` public · `/api/student/chat/stream` · `/api/student/timetable` · `/api/student` · `/api/admin` · `/api` ratings · `/api` lost-found · `/api/sos` · `/api` gps · `/api/driver` · `/api` maptiles · `/api/accessibility` · `/api/sim` · `/api` 404. Global error handler maps `HttpError` + PG codes (23505→409, 23503/23514/…→400).
- `routes/admin.js`: auth endpoints (`login`, `logout`, `forgot-password`, `reset-password`, `session`) BEFORE `r.use(requireRole(db,'admin'))`; then CRUD for buses, routes, stops, drivers (`/drivers/:id/assign`), schedules, trips (`PATCH /trips/:id/status|delay`), `/monitor`, `/capacity`, `/reservations`, `/students`, `/updates`, `/reports`, `/issues`, `/audit`, `/overview`, `/anomalies`, `/outbox`, `/optimise`, `/places`.
- `routes/student.js` same pattern for student. `routes/sos.js` mixes `student`/`admin` guards per endpoint.
- Trip state machine: `services/transit.js` → `setTripStatus(db, tripId, next, actor)` (l.226), `allowedActions(trip, bus, busy)` (l.280), `TRIP_ACTIONS`, `tripView`, `seatInfo`, `refreshBusStatus`.
- Util: `server/src/util.js` → `HttpError, bad, conflict, notFound, int, num, str, oneOf, bool, hhmm, ymd, nowIso`; `services/paging.js` `paging/pagedList`.

## 4. Frontend
- `client/src/api.js`: fetch wrapper (`api.get/post/put/patch/del`), sends `X-CSRF`, `ApiError(status,msg,code)`, 401 handlers.
- `client/src/auth.jsx`: `makeAuth(role)` factory → `{Provider, useAuth, Protected}`; calls `/api/${role}/auth/session|login|logout|register`. Exports `Student`, `Admin`. `Protected` redirects to `/${role}/login`.
- `client/src/App.jsx`: `<Student.Provider><Admin.Provider>` nesting; routes `/`, `/timetable`, `/student/login`, `/admin/login`, `/{role}/reset-password`, `/driver` (DriverApp manages its own session), `/student/*` under `Student.Protected` + `StudentLayout`, `/admin/*` under `Admin.Protected` + `AdminLayout` (admin pages `lazy()`-loaded).
- `client/src/pages/admin/AdminLayout.jsx`: `NAV` array of `{group}` / `{to,label,icon,end}` → `<Shell role="admin" nav counts onLogout>`; polls `/api/admin/overview`, `/api/sos?status=new`.
- `client/src/components/Shell.jsx`: generic layout but role labels are binary (`role === 'admin' ? … : 'Student'`) at l.47, 84, 88.
- `client/src/components/LoginForm.jsx` / `ResetPassword.jsx`: `role` prop, binary admin/student text (l.20, 43-46, 74).
- `client/src/pages/driver/DriverApp.jsx`: self-contained phone UI (login, today's trips, big action buttons, GPS sender `useGpsSender.js`).
- Landing staff links: `client/src/pages/Landing.jsx:156,184`.
- Shared UI: `components/ui.jsx` (`Async, Empty, Field, Loading, TripStatusBadge, useConfirm, useToast`), `ListTools.jsx`, `Pager.jsx`, `FormModal.jsx`, `Icons.jsx`; hooks `usePoll`, `useDocumentTitle` (`hooks.js`); strings via `t()` with Arabic in `ar.js` (tests `m*-i18n.test.js` check coverage).

## 5. Existing role patterns (summary)
| Role | Identity table | Login | Cookie | Guard | UI |
|---|---|---|---|---|---|
| student | `users` role=student | email+pw, self-register | `cm_student` | `requireRole(db,'student')` | `/student/*` StudentLayout |
| admin | `users` role=admin | email+pw | `cm_admin` | `requireRole(db,'admin')` | `/admin/*` AdminLayout |
| driver | `drivers` (+login cols) | username+pw (admin sets) | `cm_driver` | `requireDriver` (driver.js) | `/driver` DriverApp |
