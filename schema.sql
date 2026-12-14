-- Revenue Bridge D1 schema (SQLite dialect). Idempotent: safe to re-run.
CREATE TABLE IF NOT EXISTS orders (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  provider      TEXT NOT NULL,               -- 'razorpay' | 'global-mor'
  event_id      TEXT NOT NULL UNIQUE,        -- provider event/payment id; dedup key for redeliveries
  buyer_email   TEXT,
  product_slug  TEXT NOT NULL,
  amount        REAL,
  currency      TEXT,
  status        TEXT NOT NULL DEFAULT 'paid',
  product_file  TEXT NOT NULL,               -- deliverable zip filename (bytes live behind secret PRODUCT_URL_*; no R2)
  n8n_synced    INTEGER NOT NULL DEFAULT 0,   -- 0 = Mac n8n hasn't acked yet (pull via GET /sync/pending)
  download_count INTEGER NOT NULL DEFAULT 0,  -- hard cap: max 5 downloads per signed link
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_orders_n8n_synced ON orders(n8n_synced, id);
CREATE INDEX IF NOT EXISTS idx_orders_buyer ON orders(buyer_email);

CREATE TABLE IF NOT EXISTS ig_dm_queue (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id  TEXT NOT NULL UNIQUE,          -- Meta: exactly 1 Private Reply per comment per 7 days; dedup key
  ig_user_id  TEXT,
  media_id    TEXT,
  keyword     TEXT,                          -- matched trigger, e.g. 'NOVA' | 'STACK'
  comment_text TEXT,
  reply_text  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'queued', -- queued | paced | sent | failed
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sent_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_ig_status ON ig_dm_queue(status, id);
CREATE INDEX IF NOT EXISTS idx_ig_created ON ig_dm_queue(created_at);
