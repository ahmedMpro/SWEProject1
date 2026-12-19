// Class reminders with the recommended bus. The recommendation is deterministic code; no AI is involved.
import { config } from '../config.js';
import { dayKey, ymd, pad } from '../util.js';
import { tripView, campusEta } from './transit.js';
import { notify } from './notifier.js';
import { sendEmail } from './mailer.js';
import { classesOn, minutes } from './classes.js';
import { wording } from './wording.js';
import { MINUTE_MS, DAY_MS } from '../units.js';

export const ARRIVAL_BUFFER_MIN = () => config.arrivalBufferMin;
const DAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const hm = (ms) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const startMs = (date, hhmm) => new Date(`${date}T${hhmm}:00`).getTime();

/**
 * The latest trip on the student's saved route, heading to campus, that is expected at campus no later than
 * `class.start - buffer` and has not yet passed the student's collection point. Honest about how sure it is.
 */
export async function recommendBus(db, user, cls, now = Date.now(), date = ymd(new Date(now))) {
  if (!user.route_id || !user.stop_id) return { kind: 'no_route' };
  const deadline = startMs(date, cls.start) - ARRIVAL_BUFFER_MIN() * MINUTE_MS;
  const trips = await db.all(
    "SELECT * FROM trips WHERE service_date = ? AND route_id = ? AND direction = 'to_campus' AND status IN ('scheduled','preparing','departed')",
    date,
    user.route_id,
  );
  const options = [];
  for (const trip of trips) {
    const campus = await campusEta(db, trip, now);
    if (!campus.arrival || campus.seconds == null) continue;
    const arrive = new Date(campus.arrival).getTime();
    if (arrive > deadline) continue;
    const view = await tripView(db, trip, now);
    const stop = view.stops.find((s) => s.id === user.stop_id);
    if (!stop || !stop.eta.arrival || stop.eta.kind === 'passed') continue;
    options.push({ arrive, view, stop });
  }
  if (!options.length) return { kind: 'none', before: hm(deadline + ARRIVAL_BUFFER_MIN() * MINUTE_MS) };
  options.sort((a, b) => a.arrive - b.arrive);
  const best = options[options.length - 1];
  return {
    kind: 'bus',
    trip_id: best.view.id,
    bus_number: best.view.bus.number,
    route: `${best.view.route.code} ${best.view.route.name}`,
    stop_name: best.stop.name,
    pickup_time: hm(new Date(best.stop.eta.arrival).getTime()),
    arrive_time: hm(best.arrive),
    live: best.stop.eta.kind === 'live',
    delay_minutes: best.view.delay_minutes,
  };
}

const T = {
  en: {
    subject: (c) => `Reminder: ${c.title} at ${c.start}`,
    head: (c) => `You have "${c.title}" at ${c.start}${c.location_text ? ` (${c.location_text})` : ''}.`,
    bus: (r) =>
      `Suggested bus: Bus ${r.bus_number} (${r.route}). Expected at ${r.stop_name} about ${r.pickup_time} and at campus about ${r.arrive_time}. ${r.live ? 'Based on live GPS.' : 'Scheduled estimate, not live: it can change.'}${r.delay_minutes ? ` It is delayed by ${r.delay_minutes} min.` : ''}`,
    none: (r, c) => `No bus on your route gets you there before ${c.start}.`,
    no_route: () => 'Set your route and collection point in My settings to get a bus suggestion.',
    later: (r) => `This class is on ${r.day_name}. The bus suggestion is worked out on the day, from the live board.`,
    days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
  },
  ar: {
    subject: (c) => `تذكير: ${c.title} الساعة ${c.start}`,
    head: (c) => `عندك "${c.title}" الساعة ${c.start}${c.location_text ? ` (${c.location_text})` : ''}.`,
    bus: (r) =>
      `الأتوبيس المقترح: أتوبيس ${r.bus_number} (${r.route}). المتوقع عند ${r.stop_name} تقريباً ${r.pickup_time} وعند الجامعة تقريباً ${r.arrive_time}. ${r.live ? 'حسب GPS مباشر.' : 'تقدير حسب الجدول مش مباشر، ممكن يتغير.'}${r.delay_minutes ? ` متأخر ${r.delay_minutes} دقيقة.` : ''}`,
    none: (r, c) => `مفيش أتوبيس على خطك يوصّلك قبل ${c.start}.`,
    no_route: () => 'حدد خطك ونقطة التجمع من إعداداتي عشان نقترح عليك أتوبيس.',
    later: (r) => `المحاضرة دي يوم ${r.day_name}. اقتراح الأتوبيس بيتحسب في نفس اليوم من اللوحة المباشرة.`,
    days: ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'],
  },
};

/** Compose the exact email (subject + text) for one class. Pure given the recommendation. */
/** The line that says which bus to take, per kind of recommendation; any other kind means the student has no route. */
const RECOMMENDATION_LINES = {
  bus: (L, rec) => L.bus(rec),
  none: (L, rec, cls) => L.none(rec, cls),
  later: (L, rec, cls) => L.later({ day_name: L.days[DAY_INDEX[cls.day]] }),
};
const recommendationLine = (L, rec, cls) =>
  Object.hasOwn(RECOMMENDATION_LINES, rec.kind) ? RECOMMENDATION_LINES[rec.kind](L, rec, cls) : L.no_route();

export function composeReminder(user, { cls, rec, extraLines = [], intro = null }) {
  const L = T[user.lang === 'en' ? 'en' : 'ar'];
  const lines = [L.head(cls), recommendationLine(L, rec, cls), ...extraLines];
  if (intro) {
    lines.unshift(intro);
    lines.push(
      user.lang === 'en'
        ? '(The first line was written by AI. The times come from live data and the timetable.)'
        : '(السطر الأول مكتوب بالذكاء الاصطناعي. الأوقات جاية من البيانات المباشرة والجدول.)',
    );
  }
  return { subject: L.subject(cls), text: lines.join('\n'), ai: Boolean(intro) };
}

async function extraLines(db, user, now) {
  try {
    return (await buildExtraLines?.(db, user, now)) ?? [];
  } catch {
    return [];
  }
}
let buildExtraLines = null;
/** ERR-D: the errand planner registers a function that adds "leave by" lines. */
export const registerReminderExtras = (fn) => {
  buildExtraLines = fn;
};

/** Next class today that has not started yet. */
export async function nextClassToday(db, userId, now = Date.now()) {
  const nowMin = new Date(now).getHours() * 60 + new Date(now).getMinutes();
  return (await classesOn(db, userId, dayKey(new Date(now)))).find((c) => minutes(c.start) > nowMin) ?? null;
}

/** A friendly first line written by the model from the same facts the email states. Null when AI is off or its sentence was rejected. */
async function friendlyLine(user, cls, rec) {
  const facts = {
    class: cls.title,
    starts_at: cls.start,
    ...(cls.location_text ? { room: cls.location_text } : {}),
    ...(rec.kind === 'bus'
      ? {
          suggested_bus: rec.bus_number,
          expected_at_your_stop: rec.pickup_time,
          expected_at_campus: rec.arrive_time,
          based_on: rec.live ? 'live GPS' : 'the timetable, not live',
          ...(rec.delay_minutes ? { delay_minutes: rec.delay_minutes } : {}),
        }
      : rec.kind === 'none'
        ? { no_bus_gets_you_there_before_class: true }
        : {}),
  };
  return (
    await wording({ kind: 'a friendly reminder line before a class', facts, lang: user.lang === 'en' ? 'en' : 'ar' })
  ).sentence;
}

export async function previewReminder(db, user, now = Date.now()) {
  const total = (await db.get('SELECT COUNT(*) AS c FROM class_sessions WHERE user_id = ?', user.id)).c;
  if (!total) return { empty: 'no_timetable' };
  const cls = await nextClassToday(db, user.id, now);
  if (!cls) {
    // nothing left today: show the next class on a following day, without pretending we know that day's buses
    for (let i = 1; i <= 7; i++) {
      const day = dayKey(new Date(now + i * DAY_MS));
      const c = (await classesOn(db, user.id, day))[0];
      if (c) {
        const rec = { kind: 'later' };
        return { class: c, recommendation: rec, ...composeReminder(user, { cls: c, rec, extraLines: [] }) };
      }
    }
    return { empty: 'no_more_classes' };
  }
  const rec = await recommendBus(db, user, cls, now);
  return {
    class: cls,
    recommendation: rec,
    ...composeReminder(user, {
      cls,
      rec,
      extraLines: await extraLines(db, user, now),
      intro: await friendlyLine(user, cls, rec),
    }),
  };
}

/** Run about once a minute: one email (and one in-app notification) per class per day. */
export async function runReminderPass(db, now = Date.now()) {
  const date = ymd(new Date(now));
  const today = dayKey(new Date(now));
  const nowMin = new Date(now).getHours() * 60 + new Date(now).getMinutes();
  const users = await db.all("SELECT * FROM users WHERE role='student' AND active=1 AND email_reminders=1");
  let sent = 0;
  for (const user of users) {
    if (!String(user.email_days).split(',').includes(today)) continue;
    for (const cls of await classesOn(db, user.id, today)) {
      const startMin = minutes(cls.start);
      if (nowMin >= startMin || nowMin < startMin - user.email_lead_minutes) continue;
      const key = `rem:${user.id}:${cls.id}:${date}`;
      if (await db.get('SELECT 1 AS x FROM notifications WHERE user_id = ? AND dedupe_key = ?', user.id, key)) continue;
      const rec = await recommendBus(db, user, cls, now, date);
      const msg = composeReminder(user, {
        cls,
        rec,
        extraLines: await extraLines(db, user, now),
        intro: await friendlyLine(user, cls, rec),
      });
      await notify(db, user.id, { kind: 'reminder', title: msg.subject, body: msg.text, key });
      await sendEmail(db, { userId: user.id, subject: msg.subject, text: msg.text, key });
      sent++;
    }
  }
  return sent;
}
