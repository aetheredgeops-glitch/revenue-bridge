// Best-effort relay to the local Mac n8n (+ optional Telegram bot hook).
// The Mac is often asleep/unreachable from Cloudflare: failures just leave D1 rows
// with n8n_synced=0 / status='queued', and n8n pulls them later via /sync/pending.
import type { Env } from "../env";

async function postJson(url: string, payload: unknown, headers: Record<string, string> = {}, timeoutMs = 4000): Promise<boolean> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}

export async function relayToN8n(env: Env, url: string | undefined, payload: unknown): Promise<boolean> {
  if (!url) return false;
  return postJson(url, payload, env.SYNC_BEARER_TOKEN ? { authorization: `Bearer ${env.SYNC_BEARER_TOKEN}` } : {});
}

export async function notifyTelegram(env: Env, text: string): Promise<boolean> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return false;
  return postJson(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    chat_id: env.TELEGRAM_CHAT_ID,
    text,
    disable_web_page_preview: true,
  });
}
