# Campus in Motion

University bus tracking and smart transportation system. **Node.js (Express + PostgreSQL) API** and a **React (Vite) frontend** with two completely separate areas: a **Student** area and an **Administrator** area, each with its own login page, session cookie and API.

## Quick start (Windows, macOS, Linux)

Requires **Node.js 22.13 or newer** and **PostgreSQL** (16 or newer). Docker is not needed.

The team works on **one shared PostgreSQL database** (hosted). Your own local PostgreSQL is used only for the tests, because `npm test` empties its database on every run.

1. **Install PostgreSQL** from https://www.postgresql.org/download/ (the Windows installer includes pgAdmin). Remember the password you choose for the `postgres` user, and keep the default port 5432.
2. **Configure the connections.** Copy the example env file:
   ```bash
   copy server\.env.example server\.env     # macOS/Linux: cp server/.env.example server/.env
   ```
   In `server/.env`:
   - **`DATABASE_URL`:** paste the shared URL the team sent you privately. It's never committed.
   - **`TEST_DATABASE_URL`:** replace `YOURPASSWORD` with your local password.
3. **Install, check the databases, seed, run:**
   ```bash
   npm install
   npm run db:setup      # checks the shared "campus" database and creates your local "campus_test" if missing
   npm run seed          # only fills an EMPTY database, so it's safe to run on the shared one
   npm run dev
   ```
4. **For a demonstration, load the demo dataset on a LOCAL database.** `npm run seed` creates trips for *today* only, so after
   the last departure (or on any later day) the dashboard and driver app have nothing to show. Instead, point `DATABASE_URL`
   at a local database (for example `postgres://postgres:YOURPASSWORD@localhost:5432/campus_demo`) and run:
   ```bash
   npm run db:setup
   npm run db:reset-demo -- --yes   # empties that database and loads the connected demo data (refuses a remote database)
   ```
   It loads 3 routes, departures for today and the next service day, 6 weeks of trip history (so Admin > Optimise has
   suggestions), and the accounts in the table below. See [extras/docs/DEMO_DATA.md](extras/docs/DEMO_DATA.md). Run it again before each
   demonstration so "today" is today.

### Shared database rules
- **Writing a new migration:** while your migration is still changing, point `DATABASE_URL` at your local database (`postgres://postgres:YOURPASSWORD@localhost:5432/campus`). A migration runs on the shared database as soon as anyone starts the app with it. Once it has run there, it is final: fix mistakes with a new migration file, never by editing an old one.
- **Campus Simulator:** it writes real rows (trips, positions, notifications). Take over only buses nobody else is using and release them when you finish. See [extras/docs/SIMULATOR.md](extras/docs/SIMULATOR.md).
- **Test data:** everyone sees what you create. Prefix your test records with your member number (for example "M3 test bus") and delete them when you're done.
- **Never commit** the shared URL or put it in a document.

### Setting up the shared database (one person, once)
1. Create a free account at https://neon.tech and create a project. Pick the region closest to Egypt (for example AWS Europe, Frankfurt).
2. Create a database named `campus` in the dashboard. Copy its connection string; it ends with `?sslmode=require`.
3. Put that string in your `DATABASE_URL`, then run `npm run db:setup` and `npm run seed` once. This creates the tables and the demo data for everyone.
4. Send the connection string privately to each teammate.

Optional: `npm run db:check -w server` checks `db.get / db.all / db.run / db.tx` against your database. To browse the shared database in pgAdmin, register it as a new server using the host, user and password from the shared URL, with SSL mode set to `require`.

**Optional: Docker.** Instead of installing PostgreSQL for the tests, `docker compose up -d` starts PostgreSQL 16 from `docker-compose.yml`. Then set `TEST_DATABASE_URL=postgres://campus:campus@localhost:5432/campus_test`. A local PostgreSQL already using port 5432 must be stopped first.

Open **http://localhost:5173** (the API runs on port 4000; Vite proxies `/api`).

Production-style run (one server serves the built app):

```bash
npm run build
npm start          # http://localhost:4000
```

Run the tests: `npm test`. They use a separate database (`TEST_DATABASE_URL`, default `campus_test` on the same server). It is created automatically and **emptied on every test run**, so never point it at real data (its name must contain `test`).

## Deploying (Node host + managed PostgreSQL, no Docker)

The app is one Node server: `npm run build` builds the React client into `client/dist`, and `npm start` serves the API **and** that build on `PORT`. Migrations run automatically on start (`server/src/db/migrations`, each once, in a transaction), and the reference data (routes, stops, buses, the standard timetable) is seeded if missing. Health check: `GET /api/health`.

**Live URL:** _not deployed yet. Put the URL here after the first deploy._

### Render (recommended, uses `render.yaml`)
1. Push the repository to GitHub. In Render choose **New → Blueprint** and pick the repository. Render reads `render.yaml` and creates the web service and a PostgreSQL database in Frankfurt.
2. In the service's **Environment** tab add the optional secrets you want (`GEMINI_API_KEY` or `ANTHROPIC_API_KEY`, `INGEST_KEY`, SMTP settings). `JWT_SECRET` and `DATABASE_URL` are filled in by the blueprint.
3. Deploy. When it is live, open the service **Shell** and create the first administrator (production never creates default accounts):
   ```bash
   npm run seed -w server -- --create-admin you@university.edu "Your Name" "A-strong-password-1"
   ```
4. Open the URL, switch العربية / English, and put the URL above.

Render's free web service sleeps after 15 minutes without traffic (the first request then takes about a minute) and the free database expires after 30 days. For a longer demo use a paid plan or point `DATABASE_URL` at another managed PostgreSQL (for example Neon).

### Any other Node host (Railway, a VPS, ...)
- Build: `npm ci --include=dev && npm run build` · Start: `npm start` · Node 22 or newer · Health check: `/api/health`.
- Behind HTTPS set `COOKIE_SECURE=true`. The server trusts one proxy hop (`trust proxy = 1`), which matches Render, Railway and most load balancers.

### Production environment variables
| Variable | Required | Notes |
|---|---|---|
| `NODE_ENV` | yes | `production` |
| `DATABASE_URL` | yes | Managed PostgreSQL connection string (add `?sslmode=require` if the provider needs it) |
| `JWT_SECRET` | yes | 32+ random characters; the server refuses to start with a short or placeholder value |
| `PORT` | set by the host | Defaults to 4000 |
| `COOKIE_SECURE` | recommended | `true` on HTTPS |
| `SIM_KEY` | never in production | Development/demo only: turns on the Campus Simulator API (`/api/sim`). The server refuses to start in production with it set |
| `INGEST_KEY` | for real GPS | Devices send it as `X-Ingest-Key` |
| `ROUTING_PROVIDER`, `OSRM_URL`, `OSRM_TIMEOUT_MS` | no | `straight` (default, labelled estimate) or `osrm` (road routes, falls back visibly) |
| `GEMINI_API_KEY` / `ANTHROPIC_API_KEY` | no | One of them turns the AI features on; without it the screens say AI is off |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `PUBLIC_URL` | no | Real email; otherwise the admin outbox only records messages |

The full list with defaults is in `server/.env.example`. A wrong setting stops the server at start with a message naming the variable.

### Offline timetable
The production build registers a service worker (`client/public/sw.js`). It keeps the app shell and the weekly timetable (`/timetable`) for offline use and labels them "Offline: saved on <date>". It never caches sign-in, reservations or live positions. After changing `sw.js`, bump its `VERSION` so old caches are cleared.

## Sign-in (development seed accounts)

| Area | URL | Email | Password |
|---|---|---|---|
| Student | `/student/login` | `student@campus.test` (Salma, route MIU-01) or `student2@campus.test` (Omar, MIU-05) | `Student#12345` |
| Administrator | `/admin/login` | `admin@campus.test` | `Admin#12345` |
| Driver (demo dataset) | `/driver` | username `driver1` (bus 501), `driver2` (505), `driver3` (506) | `Driver#12345` |
| Bus supervisor | `/supervisor/login` | `supervisor@campus.test` (buses 501 and 505) | `Supervisor#12345` |

Bus supervisors are created by an administrator (**Bus supervisors** page) and see only the buses assigned to them: today's trips, the boarding list (boarded / no-show), a headcount, bus status and incident reports. See [extras/docs/BUS_SUPERVISOR.md](extras/docs/BUS_SUPERVISOR.md).

These exist only when `NODE_ENV` is not `production`. Students can also register themselves; **administrator accounts cannot be self-registered**. Create one with:

```bash
npm run seed -w server -- --create-admin you@university.edu "Your Name" "A-strong-password-1"
```

Passwords for the seed accounts come from `SEED_ADMIN_PASSWORD` / `SEED_STUDENT_PASSWORD` in `server/.env`.

## What is real and what is simulated

* **Real:** accounts, sessions, all CRUD, reservations and seat capacity, notifications, delays/service updates, issue reports, reports, audit log, ETA maths, and the GPS ingest endpoint.
* **Simulated (only while the Campus Simulator drives a bus):** the separate simulator app (`npm run sim`, [extras/docs/SIMULATOR.md](extras/docs/SIMULATOR.md)) plays the GPS box, the driver and the road for the buses you take over, through the same GPS and driver endpoints a real bus uses. Nothing moves on its own. Its positions are flagged `source: demo`, and the UI shows a **DEMO DATA** banner while any simulated bus is on the map.
* **Real GPS:** give each bus a device key (admin Monitor → GPS devices) and send fixes to `POST /api/ingest/batch`, or set `INGEST_KEY` to a long random value and send single positions:

```http
POST /api/ingest/location
X-Ingest-Key: <INGEST_KEY>
Content-Type: application/json

{ "bus_number": "204", "lat": 30.03, "lng": 31.45, "speed_mps": 8.5, "ts": "2026-10-10T08:30:00Z" }
```

Departures are **never inferred from the clock**: a trip becomes "preparing" / "departed" only when an admin (or the driver on the driver screen) says so. The Campus Simulator presses the same driver buttons. If the scheduled time passes with no report, students see "past schedule, not reported" rather than a made-up arrival.

### How arrival times (ETA) are labelled

| Label | Meaning |
|---|---|
| **Live** | Fresh GPS (< 90 s old) on a departed trip: distance left along the route ÷ observed speed (smoothed), plus a short dwell per remaining stop |
| Scheduled estimate | Trip has not left; based on the planned (and delayed) departure. Not live |
| Estimate | Bus is "preparing to leave"; assumes departure in ~2 min (only until 15 min past its departure time: after that it is "No ETA", late and not reported) |
| Paused | GPS has been silent for > 90 s; no number is shown |
| No ETA | Overdue and unreported, cancelled, completed, or no position |
| Passed | The bus has already passed that collection point |

Route lines on the map join collection points in order; they are **not** road geometry, so ETAs follow those straight segments.

## Features

**Students** (`/student`): live university bus dashboard · track bus on a map with ETA to the chosen collection point and journey progress · routes and collection points, nearest stop from device location (asked only when the button is pressed, never stored) · smart notifications ("time to leave" based on your walking time, "about 5 minutes away", preparing to leave / departed, delays, route changes, cancellations, reservation changes) with per-type preferences · reserve and cancel seats with live capacity (including buses outside the assigned route) · bus and driver details · trip history · report issues and see admin replies.

**Administrators** (`/admin`): live monitor with problem flags (no GPS, GPS silent, off route, late and unreported, out of service) · buses (capacity, driver, route, status) · routes and ordered collection points, stop CRUD with coordinates · drivers and assignment to buses/routes · weekly schedules, trip generation, one-off trips, scheduled-vs-actual departure variance, preparing/depart/complete/cancel, delays · seat capacity per trip, outside-route policy (allow + limit), admin reserve/cancel · delay and service updates broadcast to a route or everyone · reports (trips, delays, cancellations, reservations, utilisation per route/bus, filterable by dates, route and bus, with CSV export) · student issue review · audit log screen (filter by record, action, date or text; read-only, paginated; API: `GET /api/admin/audit`)

## Security notes

* Separate login endpoints and separate httpOnly cookies per role (`cm_student`, `cm_admin`); the role is inside the signed token and re-checked against the database on every request. A student session can never call `/api/admin/*`.
* Passwords hashed with bcrypt; account lock after 5 failed sign-ins (10 min); login rate limiting; generic error messages.
* State-changing requests require an `X-CSRF` header (cookies are also `SameSite=Lax`); helmet security headers; JSON body size limit; parameterised SQL everywhere.
* Seat reservations are checked and written inside one database transaction (capacity, duplicate and outside-route policy). On PostgreSQL the seat check takes a `SELECT … FOR UPDATE` row lock (Sprint 1, M3), so the last seat cannot be given twice.
* Set a real `JWT_SECRET` (32+ chars) and `COOKIE_SECURE=true` behind HTTPS. In production the server refuses to start without a strong secret and does not create default accounts.

## Project layout

```
server/  Express API: routes/, middleware/ (auth, CSRF), services/ (ETA, trips, reservations, notifications, simulator, reports), db/ (connection, migrations/, seed), patterns/ (ETA strategies, event bus), tests
client/  React app: pages/student, pages/admin, components (TransitMap, ui kit), styles.css
```

## Brevo email setup

Add these settings to `server/.env`:

```text
BREVO_API_KEY=your-brevo-api-key
BREVO_SENDER_EMAIL=verified-sender@your-domain.com
BREVO_SENDER_NAME=Campus in Motion
PUBLIC_URL=http://localhost:5173
```

`BREVO_SENDER_EMAIL` must be a sender address verified in Brevo. `PUBLIC_URL` should be the public frontend URL in production. Restart the server after changing these values. Brevo is preferred over the existing SMTP settings; SMTP remains available as a fallback.

Email events include successful login, account creation, password changes, password-reset requests, reservation confirmation/cancellation, trip departure/update notices, and live ETA alerts for users who enable email reminders. Delivery records and retries are visible to administrators in `/admin/outbox`.

## Turning the AI on

1. Get a Gemini key at https://aistudio.google.com/apikey and put it in `server/.env` (this file is git-ignored; never commit it):
   `GEMINI_API_KEY=your-key`. Optionally `GEMINI_MODEL=model-a,model-b` (tried in order when one is busy).
   An Anthropic key (`ANTHROPIC_API_KEY`) works too; `AI_PROVIDER=gemini|anthropic` forces one.
2. Restart the server. `GET /api/student/ai/status` returns `{"ai":true}`.
3. Real models are sometimes slow or busy. Screens show a waiting note, and if the AI cannot answer they keep their own deterministic text.

## AI and planning features

* **My timetable** (manual, CSV, or AI-read photo/PDF) with **email reminders that name the bus to take** (the bus is chosen by code, never by the model).
* **Errand planner**: voice or typed errands, a confirm step, feasibility with time ranges, transport modes, backups, and classes as deadlines. Admins add off-campus **Places**.
* **Smart ETA** (learned correction beside the GPS-only value), **crowd forecast**, **anomaly detection** (admin-confirmed), **personalised suggestions**, an upgraded **assistant** with safe one-tap actions, and admin **capacity suggestions**.
* Smart features also show an optional **AI-written** sentence (labelled) that explains their numbers in plain language; the AI only writes, it never changes a figure.
* Every AI step has a manual path and is labelled; times that are estimates are shown as estimates.

## Known limitations

* Off-campus travel times use a labelled straight-line estimate unless `ROUTING_PROVIDER=osrm` is configured. OSRM road routes ignore traffic, and when OSRM is slow or down the leg falls back to the straight line and the plan says so. Public-transport times are always rough straight-line estimates.
* Crowd forecasts and capacity suggestions use seat reservations only; walk-on riders are not counted. They stay empty until enough weeks of trips exist.
* Smart ETA, anomaly "slower than usual" and suggestions need accumulated history; simulated (demo) history is labelled as such.
* Reading a timetable photo/PDF, understanding errand sentences and the assistant need an AI key (Gemini or Anthropic); without it the manual paths are used.

* Live data uses polling every 4–15 s (no websockets).
* The AI features need one key, `GEMINI_API_KEY` or `ANTHROPIC_API_KEY` (`AI_PROVIDER` picks one when both are set); without a key the screens show an honest "AI is off" state and use the manual path (`server/src/services/llm.js` is the shared helper).
* The offline timetable shows planned departures only (no live positions, ETAs or reservations), needs one online visit to be saved, and only works in the production build. Browsers may clear saved copies on their own (for example Safari after some weeks without a visit).
* Notifications are in-app; email goes through an outbox that only records messages until `SMTP_HOST/USER/PASS` and `MAIL_FROM` are set (no SMS/push); they are generated by a 5-second server pass for GPS-based alerts.
* Reports start empty on a fresh install and fill as trips run. No sample history is invented.
* One university campus (the single stop flagged as campus) is assumed for every route.
* Tests run one file at a time against a single PostgreSQL test database that is emptied before each file.
