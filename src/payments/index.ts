// Payment webhook adapters. Lemon Squeezy / Stripe Managed Payments are intentionally excluded.
import { Hono } from "hono";
import type { Env } from "../env";
import { verifyHmacHex, timingSafeEqual } from "../lib/crypto";
import { fulfillOrder } from "./fulfill";
import { normalizeGlobalMor, normalizeRazorpay } from "./normalize";

export const payments = new Hono<{ Bindings: Env }>();

// POST /webhooks/razorpay — verify X-Razorpay-Signature (HMAC-SHA256 over the RAW body).
payments.post("/webhooks/razorpay", async (c) => {
  const raw = await c.req.raw.clone().text();
  const sig = c.req.header("x-razorpay-signature") || "";
  const secret = c.env.RAZORPAY_WEBHOOK_SECRET || "";
  if (!secret || !(await verifyHmacHex(secret, raw, sig))) return c.json({ error: "invalid signature" }, 401);
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "invalid json" }, 400);
  }
  const order = normalizeRazorpay(body);
  if (!order) return c.json({ received: true, ignored: true, reason: "not a paid event" }, 200);
  const result = await fulfillOrder(c.env, order, new URL(c.req.url).origin);
  return c.json({ received: true, ...result }, 200);
});

// POST /webhooks/global-mor — Playto / Ruba / Gumroad Ping (USD).
// Verification is modular, first match wins:
//   1. X-Mor-Signature: sha256=<hex>  HMAC-SHA256(raw body, GLOBAL_MOR_SECRET)
//   2. Authorization: Bearer <GLOBAL_MOR_SECRET>
//   3. Body field `token`/`secret` == GLOBAL_MOR_SECRET (legacy Gumroad-style pings)
payments.post("/webhooks/global-mor", async (c) => {
  const secret = c.env.GLOBAL_MOR_SECRET || "";
  if (!secret) return c.json({ error: "GLOBAL_MOR_SECRET not configured" }, 500);
  const raw = await c.req.raw.clone().text();
  const contentType = c.req.header("content-type") || "";

  let form: URLSearchParams | null = null;
  let json: any = null;
  if (contentType.includes("application/x-www-form-urlencoded")) {
    form = new URLSearchParams(raw);
  } else {
    try {
      json = JSON.parse(raw);
    } catch {
      form = new URLSearchParams(raw); // tolerate form body without correct content-type
    }
  }

  const headerSig = c.req.header("x-mor-signature") || c.req.header("x-global-mor-signature") || "";
  const bearer = (c.req.header("authorization") || "").replace(/^Bearer\s+/i, "");
  const bodyToken = strField(form, json, "token") || strField(form, json, "secret");
  const ok =
    (headerSig !== "" && (await verifyHmacHex(secret, raw, headerSig))) ||
    (bearer !== "" && timingSafeEqual(bearer, secret)) ||
    (bodyToken !== "" && timingSafeEqual(bodyToken, secret));
  if (!ok) return c.json({ error: "invalid signature" }, 401);

  const normalized = normalizeGlobalMor(json, form);
  if (!normalized) return c.json({ received: true, ignored: true, reason: "no event_id/sale_id" }, 200);
  const result = await fulfillOrder(c.env, normalized, new URL(c.req.url).origin);
  return c.json({ received: true, ...result }, 200);
});

function strField(form: URLSearchParams | null, json: any, key: string): string {
  if (form) return form.get(key) || "";
  const v = json?.[key];
  return typeof v === "string" ? v : "";
}
