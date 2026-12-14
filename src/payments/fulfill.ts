// Shared fulfillment: idempotent D1 insert -> signed download URL (/download/:token, 302 to secret
// product URL after the D1 counter claim; zero R2) -> relay to Mac n8n/Telegram.
// D1 `n8n_synced=0` is the offline queue: GET /sync/pending lets n8n catch up when the Mac wakes.
import type { Env } from "../env";
import { downloadSecret } from "../env";
import { signDownloadToken } from "../lib/crypto";
import { productFileForSlug } from "../lib/products";
import { notifyTelegram, relayToN8n } from "../lib/relay";
import type { NormalizedOrder } from "./normalize";

export interface FulfillResult {
  duplicate: boolean;
  orderId: number;
  downloadUrl: string;
  productFile: string;
  n8nSynced: boolean;
}

export async function fulfillOrder(env: Env, order: NormalizedOrder, origin: string): Promise<FulfillResult> {
  const productFile = productFileForSlug(order.productSlug);
  const insert = await env.DB.prepare(
    `INSERT INTO orders (provider, event_id, buyer_email, product_slug, amount, currency, status, product_file, n8n_synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
     ON CONFLICT(event_id) DO NOTHING`
  )
    .bind(order.provider, order.eventId, order.buyerEmail, order.productSlug, order.amount, order.currency, order.status, productFile)
    .run();

  const existing = await env.DB.prepare(`SELECT id, product_file, n8n_synced, download_count FROM orders WHERE event_id = ?`)
    .bind(order.eventId)
    .first<any>();
  if (!existing) throw new Error("order insert failed");
  const orderId = Number(existing.id);

  const ttlHours = Math.max(1, parseInt(env.DOWNLOAD_TTL_HOURS || "24", 10) || 24);
  const token = await signDownloadToken(
    { oid: orderId, slug: order.productSlug, file: productFile, exp: Math.floor(Date.now() / 1000) + ttlHours * 3600 },
    downloadSecret(env)
  );
  const downloadUrl = `${origin}/download/${token}`;

  if (insert.meta.changes === 0) {
    // Redelivery: 200 OK, no double fulfillment, no second relay.
    return { duplicate: true, orderId, downloadUrl, productFile, n8nSynced: Number(existing.n8n_synced) === 1 };
  }

  const payload = {
    type: "order.paid",
    order: {
      id: orderId,
      provider: order.provider,
      event_id: order.eventId,
      buyer_email: order.buyerEmail,
      product_slug: order.productSlug,
      amount: order.amount,
      currency: order.currency,
      status: order.status,
      product_file: productFile,
      created_at: new Date().toISOString(),
    },
    download_url: downloadUrl,
  };
  const synced = await relayToN8n(env, env.N8N_ORDER_WEBHOOK_URL, payload);
  if (synced) {
    await env.DB.prepare(`UPDATE orders SET n8n_synced = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`)
      .bind(orderId)
      .run();
  }
  await notifyTelegram(
    env,
    `💰 New paid order #${orderId} (${order.provider})\n${order.productSlug} · ${order.amount ?? "?"} ${order.currency}\nBuyer: ${order.buyerEmail || "—"}\nDownload (24h): ${downloadUrl}\nn8n synced: ${synced ? "yes" : "no — queued in D1, will sync on wake"}`
  );
  return { duplicate: false, orderId, downloadUrl, productFile, n8nSynced: synced };
}
