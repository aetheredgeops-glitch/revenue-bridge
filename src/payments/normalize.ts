// Provider payload -> NormalizedOrder. Pure functions (unit-testable without bindings).
import { detectSlug, slugify } from "../lib/products";

export interface NormalizedOrder {
  provider: "razorpay" | "global-mor";
  eventId: string;
  buyerEmail: string | null;
  productSlug: string;
  amount: number | null; // major units (INR rupees / USD dollars)
  currency: string;
  status: string;
  rawEvent: string;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : v == null ? "" : String(v);
}

/**
 * Razorpay Payment Links webhook, e.g. event "payment_link.paid":
 * payload.payment_link.entity {id, amount_paid (paise), currency, reference_id, notes}
 * payload.payment.entity {id, email, amount (paise), currency, status}
 * There is no top-level event_id on most deliveries, so the dedup key is
 * razorpay:<event>:<payment.id|payment_link.id>.
 */
export function normalizeRazorpay(body: any, fallbackProductSlug?: string): NormalizedOrder | null {
  const event: string = str(body?.event);
  const pl = body?.payload?.payment_link?.entity ?? {};
  const pay = body?.payload?.payment?.entity ?? {};
  const notes = pl?.notes ?? pay?.notes ?? {};
  // When the provider sends an event name it is authoritative (a .pending event may still carry a captured payment entity).
  const isPaid = event
    ? event.endsWith(".paid") || event.endsWith(".captured")
    : pay?.status === "captured" || pay?.status === "authorized";
  if (!isPaid) return null;
  const eventId = str(body?.event_id) || str(pay?.id) || str(pl?.id);
  if (!eventId) return null;
  const amountPaise = Number(pl?.amount_paid ?? pay?.amount ?? 0);
  const explicitSlug = slugify(str(notes?.product_slug || notes?.slug || pl?.reference_id || ""));
  const slug =
    explicitSlug ||
    detectSlug(str(pl?.description), str(notes?.product_name)) ||
    (fallbackProductSlug ? slugify(fallbackProductSlug) : "") ||
    "nova-3-starter-kit";
  return {
    provider: "razorpay",
    eventId: `razorpay:${event || "payment"}:${eventId}`,
    buyerEmail: str(pay?.email || pl?.customer?.email || body?.payload?.payment_link?.entity?.email) || null,
    productSlug: slug,
    amount: amountPaise ? amountPaise / 100 : null,
    currency: str(pl?.currency || pay?.currency || "INR").toUpperCase(),
    status: "paid",
    rawEvent: event,
  };
}

/**
 * Global MoR (Playto / Ruba) JSON webhooks + Gumroad Ping (form-encoded).
 * JSON shapes are normalized instead of assuming one rigid schema:
 *   {event_id|id|sale_id, buyer_email|email, product_slug|product_name, amount|price, currency}
 * Gumroad Ping fields: sale_id, product_name, product_id, price, email, custom_fields...
 */
export function normalizeGlobalMor(
  jsonBody: any,
  formBody: URLSearchParams | null,
  fallbackProductSlug?: string
): NormalizedOrder | null {
  const src: Record<string, any> = formBody
    ? Object.fromEntries(formBody.entries())
    : jsonBody && typeof jsonBody === "object"
      ? (jsonBody.data ?? jsonBody)
      : {};
  const eventId = str(src.event_id || src.sale_id || src.transaction_id || src.id);
  if (!eventId) return null;
  const slugHint = str(src.product_slug || src.product_id || src.custom_fields?.product_slug || "");
  const slug =
    slugify(slugHint) ||
    detectSlug(str(src.product_name), str(src.description)) ||
    (fallbackProductSlug ? slugify(fallbackProductSlug) : "") ||
    "nova-3-starter-kit";
  const rawAmount = Number(src.amount ?? src.price ?? src.amount_paid ?? 0);
  return {
    provider: "global-mor",
    eventId: `global:${eventId}`,
    buyerEmail: str(src.buyer_email || src.email || src.customer_email) || null,
    productSlug: slug,
    amount: rawAmount || null,
    currency: str(src.currency || "USD").toUpperCase(),
    status: "paid",
    rawEvent: str(src.event || src.type || (formBody ? "gumroad_ping" : "global_mor")),
  };
}
