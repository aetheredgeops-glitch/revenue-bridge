// Revenue Bridge — 24/7 Cloudflare edge ingress for payments + IG Comment-to-DM queueing.
// Local truth (CRM, sending) stays on the Mac n8n; D1 is the offline queue when it's asleep.
import { Hono } from "hono";
import type { Env } from "./env";
import { downloadSecret, productUrlForSlug } from "./env";
import { verifyDownloadToken } from "./lib/crypto";
import { payments } from "./payments";
import { instagram, isAuthorized } from "./instagram";

const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => c.json({ service: "revenue-bridge", ok: true, ts: new Date().toISOString() }));
app.get("/healthz", (c) => c.json({ ok: true }));

app.route("/", payments);
app.route("/", instagram);

// GET /download/:token — HMAC-signed, 24h expiry, atomic D1 max-5 counter, then 302 to the
// product's private download URL from Worker secrets (PRODUCT_URL_NOVA / PRODUCT_URL_STACK).
// Zero R2 / zero storage dependency: the Worker never hosts the file bytes.
app.get("/download/:token", async (c) => {
  const payload = await verifyDownloadToken(c.req.param("token"), downloadSecret(c.env));
  if (!payload) return c.json({ error: "invalid or expired link" }, 401);
  const order = await c.env.DB.prepare(`SELECT id, product_slug, download_count FROM orders WHERE id = ?`)
    .bind(payload.oid)
    .first<any>();
  if (!order) return c.json({ error: "order not found" }, 404);
  // Resolve the destination BEFORE burning a download on the counter.
  const target = productUrlForSlug(c.env, String(order.product_slug));
  if (!target) return c.json({ error: "product download URL not configured" }, 500);
  const max = Math.max(1, parseInt(c.env.DOWNLOAD_MAX_DOWNLOADS || "5", 10) || 5);
  if (Number(order.download_count) >= max) return c.json({ error: "download limit reached (max 5)" }, 403);
  const claim = await c.env.DB.prepare(
    `UPDATE orders SET download_count = download_count + 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = ? AND download_count < ?`
  )
    .bind(payload.oid, max)
    .run();
  if (claim.meta.changes === 0) return c.json({ error: "download limit reached (max 5)" }, 403);
  return c.redirect(target, 302);
});

// GET /sync/pending — Mac n8n pulls unsynced orders when it wakes (Bearer SYNC_BEARER_TOKEN).
app.get("/sync/pending", async (c) => {
  if (!isAuthorized(c.env, c.req.header("authorization"))) return c.json({ error: "unauthorized" }, 401);
  const limit = Math.min(200, Math.max(1, parseInt(c.req.query("limit") || "50", 10) || 50));
  const { results } = await c.env.DB.prepare(
    `SELECT id, provider, event_id, buyer_email, product_slug, amount, currency, status, product_file, n8n_synced, download_count, created_at
     FROM orders WHERE n8n_synced = 0 ORDER BY id ASC LIMIT ?`
  )
    .bind(limit)
    .all<any>();
  return c.json({ pending: results.length, orders: results });
});

// POST /sync/orders/:id/ack — n8n marks an order synced after writing it to the local CRM/log.
app.post("/sync/orders/:id/ack", async (c) => {
  if (!isAuthorized(c.env, c.req.header("authorization"))) return c.json({ error: "unauthorized" }, 401);
  const id = parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id)) return c.json({ error: "bad id" }, 400);
  const res = await c.env.DB.prepare(
    `UPDATE orders SET n8n_synced = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`
  )
    .bind(id)
    .run();
  return c.json({ acked: res.meta.changes > 0, id });
});

// GET /ig/queue/pending — n8n paced worker pulls queued DMs (oldest first).
app.get("/ig/queue/pending", async (c) => {
  if (!isAuthorized(c.env, c.req.header("authorization"))) return c.json({ error: "unauthorized" }, 401);
  const limit = Math.min(500, Math.max(1, parseInt(c.req.query("limit") || "50", 10) || 50));
  const { results } = await c.env.DB.prepare(
    `SELECT id, comment_id, ig_user_id, media_id, keyword, comment_text, reply_text, status, attempts, created_at
     FROM ig_dm_queue WHERE status IN ('queued','paced') ORDER BY id ASC LIMIT ?`
  )
    .bind(limit)
    .all<any>();
  return c.json({ pending: results.length, items: results });
});

// POST /ig/queue/:id/ack — n8n reports sent/failed after the Graph API Private Reply call.
app.post("/ig/queue/:id/ack", async (c) => {
  if (!isAuthorized(c.env, c.req.header("authorization"))) return c.json({ error: "unauthorized" }, 401);
  const id = parseInt(c.req.param("id"), 10);
  if (!Number.isFinite(id)) return c.json({ error: "bad id" }, 400);
  const body = await c.req.json().catch(() => ({}));
  const status = body?.status === "failed" ? "failed" : "sent";
  const res = await c.env.DB.prepare(
    `UPDATE ig_dm_queue SET status = ?, attempts = attempts + 1,
       sent_at = CASE WHEN ? = 'sent' THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE sent_at END
     WHERE id = ?`
  )
    .bind(status, status, id)
    .run();
  return c.json({ acked: res.meta.changes > 0, id, status });
});

export default app;
