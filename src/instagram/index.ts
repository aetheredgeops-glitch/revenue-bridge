// Instagram Comment-to-DM (official Graph API, no ManyChat).
// Edge ingress only verifies + queues in D1; the Mac n8n workflow sends the actual
// Private Reply (POST /{ig-user-id}/messages with recipient.comment_id) at a paced rate.
// Rules enforced here: comment_id UNIQUE (Meta allows 1 Private Reply per comment / 7 days),
// <=500 replies/hour pacing cap, never the human_agent tag, never poll Conversations API.
import { Hono } from "hono";
import type { Env } from "../env";
import { pacingCap } from "../env";
import { verifyHmacHex, timingSafeEqual } from "../lib/crypto";
import { keywordConfig, matchKeyword, replyTextFor } from "../lib/products";
import { notifyTelegram, relayToN8n } from "../lib/relay";

export const instagram = new Hono<{ Bindings: Env }>();

export interface IgComment {
  commentId: string;
  igUserId: string | null;
  mediaId: string | null;
  text: string;
}

// GET /webhooks/instagram — Meta hub verification handshake.
instagram.get("/webhooks/instagram", (c) => {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token");
  const challenge = c.req.query("hub.challenge");
  const expected = c.env.IG_VERIFY_TOKEN || "";
  if (mode === "subscribe" && expected && token && timingSafeEqual(token, expected) && challenge) {
    return c.text(challenge, 200);
  }
  return c.text("Forbidden", 403);
});

// POST /webhooks/instagram — verify X-Hub-Signature-256, queue keyword matches.
instagram.post("/webhooks/instagram", async (c) => {
  const raw = await c.req.raw.clone().text();
  const appSecret = c.env.IG_APP_SECRET || "";
  if (appSecret) {
    const sig = c.req.header("x-hub-signature-256") || "";
    if (!(await verifyHmacHex(appSecret, raw, sig))) return c.json({ error: "invalid signature" }, 401);
  }
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid json" }, 400);
  }
  const comments = extractComments(body);
  const queued = [];
  for (const cm of comments) {
    const r = await queueComment(c.env, cm, new URL(c.req.url).origin);
    if (r) queued.push(r);
  }
  return c.json({ received: true, queued: queued.length, items: queued }, 200);
});

// POST /ig/sweep — bearer-authenticated batch ingress used by the n8n 30-min missed-comment sweep.
// Body: {comments:[{comment_id, text, ig_user_id?, media_id?}]} — same dedup/pacing path as webhooks.
instagram.post("/ig/sweep", async (c) => {
  if (!isAuthorized(c.env, c.req.header("authorization"))) return c.json({ error: "unauthorized" }, 401);
  const body = await c.req.json().catch(() => null);
  const list: any[] = Array.isArray(body?.comments) ? body.comments : [];
  const queued = [];
  for (const item of list) {
    const cm: IgComment = {
      commentId: String(item.comment_id || item.id || ""),
      igUserId: item.ig_user_id || item.from?.id || null,
      mediaId: item.media_id || item.media?.id || null,
      text: String(item.text || ""),
    };
    if (!cm.commentId) continue;
    const r = await queueComment(c.env, cm, new URL(c.req.url).origin);
    if (r) queued.push(r);
  }
  return c.json({ received: true, queued: queued.length, items: queued }, 200);
});

export function isAuthorized(env: Env, authHeader: string | undefined): boolean {
  const token = env.SYNC_BEARER_TOKEN || "";
  if (!token) return false;
  return timingSafeEqual((authHeader || "").replace(/^Bearer\s+/i, ""), token);
}

export async function queueComment(env: Env, cm: IgComment, origin: string) {
  const cfg = keywordConfig(env as unknown as Record<string, string | undefined>);
  const keyword = matchKeyword(cm.text, cfg);
  if (!keyword) return null;
  const replyText = replyTextFor(keyword, cfg[keyword]);

  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const countRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM ig_dm_queue WHERE created_at >= ? AND status IN ('queued','paced','sent')`
  )
    .bind(hourAgo)
    .first<any>();
  const inLastHour = Number(countRow?.n ?? 0);
  const status = inLastHour >= pacingCap(env) ? "paced" : "queued";

  const res = await env.DB.prepare(
    `INSERT INTO ig_dm_queue (comment_id, ig_user_id, media_id, keyword, comment_text, reply_text, status)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(comment_id) DO NOTHING`
  )
    .bind(cm.commentId, cm.igUserId, cm.mediaId, keyword, cm.text, replyText, status)
    .run();
  if (res.meta.changes === 0) return null; // duplicate comment_id: blocked, no double reply

  const row = await env.DB.prepare(`SELECT * FROM ig_dm_queue WHERE comment_id = ?`).bind(cm.commentId).first<any>();
  // Live push to Mac n8n (best effort; the 30-min sweep/pull covers the asleep case).
  const pushed = await relayToN8n(env, env.N8N_IG_WEBHOOK_URL, { type: "ig.comment.queued", item: row });
  if (pushed) await env.DB.prepare(`UPDATE ig_dm_queue SET attempts = attempts + 1 WHERE id = ?`).bind(row.id).run();
  await notifyTelegram(env, `📩 IG keyword "${keyword}" queued (DM #${row.id}, status=${status})\n"${cm.text.slice(0, 120)}"`);
  return { id: Number(row.id), comment_id: cm.commentId, keyword, status, origin };
}

export function extractComments(body: any): IgComment[] {
  const out: IgComment[] = [];
  const entries: any[] = Array.isArray(body?.entry) ? body.entry : [];
  for (const entry of entries) {
    for (const change of entry?.changes ?? []) {
      const value = change?.value ?? {};
      const rawList = Array.isArray(value.comments) ? value.comments : value.id ? [value] : [];
      for (const cm of rawList) {
        if (cm?.id) out.push({ commentId: String(cm.id), igUserId: cm.from?.id ?? null, mediaId: value.media?.id ?? cm.media_id ?? null, text: String(cm.text ?? "") });
      }
    }
    // Legacy shape: entry.changes absent, comments directly on entry
    for (const cm of entry?.comments ?? []) {
      if (cm?.id) out.push({ commentId: String(cm.id), igUserId: cm.from?.id ?? null, mediaId: cm.media?.id ?? null, text: String(cm.text ?? "") });
    }
  }
  // Direct test/sweep shape: {comments:[...]}
  if (Array.isArray(body?.comments)) {
    for (const cm of body.comments) {
      if (cm?.id || cm?.comment_id) out.push({ commentId: String(cm.id || cm.comment_id), igUserId: cm.from?.id ?? cm.ig_user_id ?? null, mediaId: cm.media?.id ?? cm.media_id ?? null, text: String(cm.text ?? "") });
    }
  }
  return out;
}
