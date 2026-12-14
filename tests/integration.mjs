// End-to-end local verification against `wrangler dev --local` (real local D1 via miniflare, zero R2:
// /download/:token must 302-redirect to the PRODUCT_URL_* secrets after signed-token + counter checks).
// Run: npm run test:integration
import { spawn, execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync, unlinkSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PORT = 8797;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = {
  RAZORPAY_WEBHOOK_SECRET: "test-razorpay-secret",
  GLOBAL_MOR_SECRET: "test-global-mor-secret",
  IG_VERIFY_TOKEN: "test-verify-token",
  IG_APP_SECRET: "test-ig-app-secret",
  SYNC_BEARER_TOKEN: "test-sync-token",
  DOWNLOAD_SECRET: "test-download-secret",
  PRODUCT_URL_NOVA: "https://private.example/nova-3-starter-kit.zip?sig=test-nova",
  PRODUCT_URL_STACK: "https://private.example/formguard-pro.zip?sig=test-stack",
};
const hmac = (secret, data) => createHmac("sha256", secret).update(data).digest("hex");
let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? " — " + extra : ""}`);
  if (!cond) failures++;
};
const wrangler = (args) => execFileSync("npx", ["wrangler", ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

let devVarsBackup = null;
const devVarsPath = `${ROOT}/.dev.vars`;
let server;
try {
  if (existsSync(devVarsPath)) { devVarsBackup = readFileSync(devVarsPath, "utf8"); }
  writeFileSync(devVarsPath, Object.entries(SECRET).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");

  wrangler(["d1", "execute", "revenue-bridge-db", "--local", "--command", "DROP TABLE IF EXISTS orders; DROP TABLE IF EXISTS ig_dm_queue;"]);
  wrangler(["d1", "execute", "revenue-bridge-db", "--local", "--file=schema.sql"]);

  server = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT)], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try { up = (await fetch(`${BASE}/healthz`)).ok; } catch { await new Promise((r) => setTimeout(r, 1000)); }
  }
  check("wrangler dev boots", up);
  if (!up) throw new Error("server never came up");

  // --- Razorpay: invalid signature rejected ---
  const rpBody = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: "plink_1", amount_paid: 49900, currency: "INR", notes: { product_slug: "nova-3-starter-kit" } } }, payment: { entity: { id: "pay_1", email: "buyer@example.com", status: "captured" } } } });
  let res = await fetch(`${BASE}/webhooks/razorpay`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": "deadbeef" }, body: rpBody });
  check("razorpay invalid HMAC -> 401", res.status === 401, `got ${res.status}`);

  res = await fetch(`${BASE}/webhooks/razorpay`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": hmac(SECRET.RAZORPAY_WEBHOOK_SECRET, rpBody) }, body: rpBody });
  const rpJson = await res.json();
  check("razorpay valid -> 200 + order + download_url", res.status === 200 && rpJson.orderId && rpJson.downloadUrl, JSON.stringify(rpJson).slice(0, 200));

  const dl = await fetch(rpJson.downloadUrl, { redirect: "manual" });
  check("signed download -> 302 to PRODUCT_URL_NOVA secret", dl.status === 302 && dl.headers.get("location") === SECRET.PRODUCT_URL_NOVA, `status=${dl.status} location=${dl.headers.get("location")}`);
  const tampered = await fetch(`${BASE}/download/${rpJson.downloadUrl.split("/download/")[1]}x`, { redirect: "manual" });
  check("tampered download token -> 401", tampered.status === 401);
  // Atomic max-5 counter: 1 redemption above + 4 more = 5 OK, 6th must be 403.
  let counterOk = true;
  for (let i = 0; i < 4; i++) {
    const r = await fetch(rpJson.downloadUrl, { redirect: "manual" });
    if (r.status !== 302) counterOk = false;
  }
  const sixth = await fetch(rpJson.downloadUrl, { redirect: "manual" });
  check("download counter caps at max 5 (6th redemption -> 403)", counterOk && sixth.status === 403, `6th status=${sixth.status}`);

  res = await fetch(`${BASE}/webhooks/razorpay`, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": hmac(SECRET.RAZORPAY_WEBHOOK_SECRET, rpBody) }, body: rpBody });
  const dup = await res.json();
  check("razorpay duplicate event_id replay -> 200 duplicate, no re-fulfill", res.status === 200 && dup.duplicate === true);

  // --- Global MoR ---
  const morBody = JSON.stringify({ event_id: "evt_9", buyer_email: "us@example.com", product_slug: "formguard-pro", amount: 49, currency: "USD" });
  res = await fetch(`${BASE}/webhooks/global-mor`, { method: "POST", headers: { "content-type": "application/json", "x-mor-signature": "00" }, body: morBody });
  check("global-mor invalid HMAC -> 401", res.status === 401);
  res = await fetch(`${BASE}/webhooks/global-mor`, { method: "POST", headers: { "content-type": "application/json", "x-mor-signature": `sha256=${hmac(SECRET.GLOBAL_MOR_SECRET, morBody)}` }, body: morBody });
  const morJson = await res.json();
  check("global-mor valid -> 200 order", res.status === 200 && morJson.duplicate === false && morJson.orderId > rpJson.orderId, JSON.stringify(morJson).slice(0, 160));
  res = await fetch(`${BASE}/webhooks/global-mor`, { method: "POST", headers: { "content-type": "application/json", "x-mor-signature": `sha256=${hmac(SECRET.GLOBAL_MOR_SECRET, morBody)}` }, body: morBody });
  check("global-mor duplicate replay -> duplicate:true", res.status === 200 && (await res.json()).duplicate === true);
  const dl2 = await fetch(morJson.downloadUrl, { redirect: "manual" });
  check("formguard signed download -> 302 to PRODUCT_URL_STACK secret", dl2.status === 302 && dl2.headers.get("location") === SECRET.PRODUCT_URL_STACK, `status=${dl2.status} location=${dl2.headers.get("location")}`);

  // --- Sync pull (n8n offline catch-up) ---
  res = await fetch(`${BASE}/sync/pending`);
  check("sync/pending without bearer -> 401", res.status === 401);
  res = await fetch(`${BASE}/sync/pending`, { headers: { authorization: `Bearer ${SECRET.SYNC_BEARER_TOKEN}` } });
  const pending = await res.json();
  check("sync/pending shows exactly 2 unsynced orders (dedup held)", pending.pending === 2, `pending=${pending.pending}`);
  res = await fetch(`${BASE}/sync/orders/${rpJson.orderId}/ack`, { method: "POST", headers: { authorization: `Bearer ${SECRET.SYNC_BEARER_TOKEN}` } });
  check("order ack works", res.status === 200 && (await res.json()).acked === true);

  // --- Instagram ---
  res = await fetch(`${BASE}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=${SECRET.IG_VERIFY_TOKEN}&hub.challenge=CHALLENGE42`);
  check("IG hub verification returns challenge", res.status === 200 && (await res.text()) === "CHALLENGE42");

  const igBody = JSON.stringify({ object: "instagram", entry: [{ changes: [{ field: "comments", value: { id: "c100", text: "Please send me the NOVA kit!", from: { id: "u1", username: "fan" }, media: { id: "m1" } } }] }] });
  res = await fetch(`${BASE}/webhooks/instagram`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=bad" }, body: igBody });
  check("IG invalid signature -> 401", res.status === 401);
  res = await fetch(`${BASE}/webhooks/instagram`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${hmac(SECRET.IG_APP_SECRET, igBody)}` }, body: igBody });
  const igJson = await res.json();
  check("IG NOVA comment queued exactly once", res.status === 200 && igJson.queued === 1, JSON.stringify(igJson).slice(0, 160));
  res = await fetch(`${BASE}/webhooks/instagram`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${hmac(SECRET.IG_APP_SECRET, igBody)}` }, body: igBody });
  check("IG duplicate comment_id blocked", res.status === 200 && (await res.json()).queued === 0);

  res = await fetch(`${BASE}/ig/queue/pending`, { headers: { authorization: `Bearer ${SECRET.SYNC_BEARER_TOKEN}` } });
  const queue = await res.json();
  check("ig queue pending = 1 (NOVA)", queue.pending === 1 && queue.items[0].keyword === "NOVA", JSON.stringify(queue).slice(0, 200));
  res = await fetch(`${BASE}/ig/queue/${queue.items[0].id}/ack`, { method: "POST", headers: { authorization: `Bearer ${SECRET.SYNC_BEARER_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ status: "sent" }) });
  check("ig queue ack sent", res.status === 200 && (await res.json()).status === "sent");
} catch (e) {
  console.error("INTEGRATION ERROR:", e.message);
  failures++;
} finally {
  if (server) server.kill("SIGTERM");
  if (devVarsBackup !== null) writeFileSync(devVarsPath, devVarsBackup);
  else if (existsSync(devVarsPath)) unlinkSync(devVarsPath);
}
console.log(failures === 0 ? "\nALL INTEGRATION CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
