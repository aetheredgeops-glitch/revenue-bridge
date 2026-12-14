export interface Env {
  DB: D1Database;
  // Secrets (wrangler secret put / .dev.vars locally) — see SETUP_KEYS.md. No R2 binding anywhere:
  // downloads are a 302 redirect to these private product URLs after signed-token + D1 counter checks.
  RAZORPAY_WEBHOOK_SECRET?: string;
  GLOBAL_MOR_SECRET?: string;
  IG_VERIFY_TOKEN?: string;
  IG_APP_SECRET?: string;
  IG_ACCESS_TOKEN?: string; // long-lived token lives in n8n; Worker only needs it if you enable direct sends
  SYNC_BEARER_TOKEN?: string;
  DOWNLOAD_SECRET?: string; // falls back to SYNC_BEARER_TOKEN, then GLOBAL_MOR_SECRET
  PRODUCT_URL_NOVA?: string; // private download URL for slug `nova-3-starter-kit`
  PRODUCT_URL_STACK?: string; // private download URL for slug `formguard-pro`
  // Vars (wrangler.toml)
  PRODUCT_LINK_NOVA?: string;
  PRODUCT_LINK_STACK?: string;
  IG_KEYWORDS_JSON?: string;
  IG_PACING_CAP_PER_HOUR?: string;
  DOWNLOAD_MAX_DOWNLOADS?: string;
  DOWNLOAD_TTL_HOURS?: string;
  N8N_ORDER_WEBHOOK_URL?: string;
  N8N_IG_WEBHOOK_URL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
}

export function downloadSecret(env: Env): string {
  return env.DOWNLOAD_SECRET || env.SYNC_BEARER_TOKEN || env.GLOBAL_MOR_SECRET || env.RAZORPAY_WEBHOOK_SECRET || "dev-only-change-me";
}

/** Private product download URL (Worker secret) for a slug, or null if not configured. */
export function productUrlForSlug(env: Env, slug: string): string | null {
  const s = (slug || "").toLowerCase();
  if (s.includes("formguard")) return env.PRODUCT_URL_STACK || null;
  if (s.includes("nova")) return env.PRODUCT_URL_NOVA || null;
  return null;
}

export function pacingCap(env: Env): number {
  const n = parseInt(env.IG_PACING_CAP_PER_HOUR || "500", 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 500) : 500; // hard ceiling below Meta's 750/hr
}
