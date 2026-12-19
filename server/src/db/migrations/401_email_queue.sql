-- M4: delivery state for the email outbox (retry with backoff). email_outbox stays the record of every message;
-- this table says how far its delivery has got. States: queued -> sending -> sent | failed | skipped.
-- A 'queued' row with attempts > 0 is waiting for its next retry (next_retry_at).
CREATE TABLE IF NOT EXISTS email_queue (
  outbox_id INTEGER PRIMARY KEY REFERENCES email_outbox(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','sending','sent','failed','skipped')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at TIMESTAMPTZ,
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_email_queue_due ON email_queue(state, next_retry_at);
