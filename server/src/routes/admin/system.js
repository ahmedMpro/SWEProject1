// Admin: anomaly review, ETA accuracy, and the recorded-email outbox.
import { conflict, int, oneOf, nowIso } from '../../util.js';
import { audit } from '../../services/audit.js';
import { wording } from '../../services/wording.js';
import { anomalyList, draftFor } from '../../services/anomaly.js';
import { accuracyReport } from '../../services/predict.js';
import { mailProvider } from '../../services/mailer.js';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../../services/paging.js';
import { actor } from './context.js';

const MAX_OUTBOX_PAGE = 10000;

export function systemRoutes(r, { db, exists }) {
  // ---- anomalies: the system suggests, an admin decides ----
  r.get('/anomalies', async (req, res) => {
    const status = req.query.status
      ? oneOf(req.query.status, 'status', ['open', 'dismissed', 'published', 'all'])
      : 'open';
    res.json({ anomalies: await anomalyList(db, status) });
  });
  r.patch('/anomalies/:id', async (req, res) => {
    const id = int(req.params.id, 'id');
    const cur = await exists('anomalies', id, 'Anomaly');
    const action = oneOf(req.body?.action, 'action', ['dismiss', 'publish']);
    if (cur.status !== 'open') throw conflict('This item was already handled');
    await db.run(
      'UPDATE anomalies SET status = ?, handled_by = ?, handled_at = ? WHERE id = ?',
      action === 'dismiss' ? 'dismissed' : 'published',
      req.user.id,
      nowIso(),
      id,
    );
    await audit(db, { actor: actor(req), action: `anomaly.${action}`, entity: 'anomaly', id, detail: cur.evidence });
    const full = (await anomalyList(db, 'all')).find((x) => x.id === id);
    const draft = action === 'publish' ? await publishedDraft(full) : null;
    res.json({ anomaly: full, ...(draft ? { draft } : {}) });
  });
  r.get('/eta-accuracy', async (_req, res) => res.json(await accuracyReport(db)));

  // Read-only list of recorded/sent emails (meaningful while the provider is 'outbox').
  r.get('/outbox', async (req, res) => {
    const limit = int(Number(req.query.limit ?? DEFAULT_PAGE_SIZE), 'limit', { min: 1, max: MAX_PAGE_SIZE });
    const page = int(Number(req.query.page ?? 1), 'page', { min: 1, max: MAX_OUTBOX_PAGE });
    const emails = await db.all(
      'SELECT id, to_email, subject, status, error, created_at, sent_at FROM email_outbox ORDER BY id DESC LIMIT ? OFFSET ?',
      limit,
      (page - 1) * limit,
    );
    res.json({
      emails,
      total: (await db.get('SELECT COUNT(*) AS c FROM email_outbox')).c,
      page,
      limit,
      provider: mailProvider(),
    });
  });
}

/** The pre-filled service update for a published anomaly, reworded by the AI when it can (the admin still edits it). */
async function publishedDraft(anomaly) {
  const draft = draftFor(anomaly);
  const w = await wording({
    kind: 'a delay notice for students, from what the monitoring system found',
    lang: 'ar',
    facts: { finding: anomaly.evidence, route: anomaly.route_code ?? 'unknown route' },
  });
  return w.sentence ? { ...draft, body: `${w.sentence}`, ai: true } : draft;
}
