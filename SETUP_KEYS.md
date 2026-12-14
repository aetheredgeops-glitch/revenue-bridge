# Revenue Bridge — Secrets & One-Time Setup

$0/mo, **no credit card, zero R2**: Cloudflare Worker (free) + D1 (free 5 GB) only.
Product files are never stored on Cloudflare — after payment, `GET /download/:token` verifies the
HMAC-signed token (24h) and the atomic D1 max-5 counter, then returns a **302 redirect** to the
product's private download URL held in Worker secrets (`PRODUCT_URL_NOVA` / `PRODUCT_URL_STACK`).
Lemon Squeezy and Stripe Managed Payments are **not** used.

## 1. Secrets to plug in

Set each with `wrangler secret put <NAME>` in `revenue-bridge/` (production), or copy
`.dev.vars.example` → `.dev.vars` for local `wrangler dev` only.

| Secret | Where it comes from | Used for |
|---|---|---|
| `RAZORPAY_WEBHOOK_SECRET` | Razorpay Dashboard → Settings → Webhooks → create webhook for `https://revenue-bridge.<account>.workers.dev/webhooks/razorpay`, events `payment_link.paid` (+ `payment.captured`), copy the signing secret | Verifies `X-Razorpay-Signature` (HMAC-SHA256 over raw body) |
| `GLOBAL_MOR_SECRET` | Playto/Ruba dashboard webhook secret (or your own generated token for Gumroad-style pings) | `X-Mor-Signature` HMAC, or `Authorization: Bearer …`, or body `token` field on `POST /webhooks/global-mor` (Gumroad Ping) |
| `IG_VERIFY_TOKEN` | You invent it (long random string); paste the same value into Meta App → Webhooks → Instagram setup | GET hub handshake (`hub.challenge`) |
| `IG_APP_SECRET` | Meta App → Settings → Basic → App Secret | Verifies `X-Hub-Signature-256` on every IG webhook POST |
| `IG_ACCESS_TOKEN` | Long-lived Instagram User token (60-day expiry; refresh via `ig_refresh_token` — the n8n *IG 60-Day Token Refresh* workflow automates this every 50 days). Store it in **n8n credentials/env on the Mac**, not needed by the Worker edge | n8n sends Private Replies via Graph API |
| `SYNC_BEARER_TOKEN` | You invent it (long random string) | Bearer auth for Mac n8n → Worker pulls: `GET /sync/pending`, `GET /ig/queue/pending`, acks, `POST /ig/sweep` |
| `DOWNLOAD_SECRET` | You invent it (long random string) | Signs 24h download links. Optional: falls back to `SYNC_BEARER_TOKEN` |
| `PRODUCT_URL_NOVA` | Private, unguessable/signed download URL for `nova-3-starter-kit.zip` on whatever file host you use | 302 target for paid Nova 3.0 Starter Kit orders |
| `PRODUCT_URL_STACK` | Private, unguessable/signed download URL for `formguard-pro.zip` | 302 target for paid FormGuard Pro orders |

> No Cloudflare storage is involved: upload `dist-products/*.zip` to any host that gives you a
> private link (signed URL, unguessable path, your own server, etc.) and store that link as the
> secret. The secret URL is only revealed to a buyer after a valid signed token and a successful
> D1 download-counter claim (max 5). Rotate access anytime by replacing the secret with a fresh link.

## 2. One-time Cloudflare provisioning (free tier)

```bash
cd ~/ai-business-stack/revenue-bridge
npx wrangler login
npx wrangler d1 create revenue-bridge-db        # copy returned database_id into wrangler.toml [[d1_databases]]
npm run db:migrate:remote                        # applies migrations/ (0001 + 0002 zero-R2 rename)
npx wrangler secret put RAZORPAY_WEBHOOK_SECRET  # …repeat for every secret above, incl.:
npx wrangler secret put PRODUCT_URL_NOVA         # private download URL for nova-3-starter-kit.zip
npx wrangler secret put PRODUCT_URL_STACK        # private download URL for formguard-pro.zip
npm run deploy
```

Build/host the products (no R2 bucket, no card):

```bash
python3 scripts/build-products.py   # writes sanitized dist-products/nova-3-starter-kit.zip + formguard-pro.zip
# Upload both zips to your private file host, then store those URLs as PRODUCT_URL_NOVA / PRODUCT_URL_STACK.
```

## 3. n8n side (Mac, already running on :5678)

```bash
docker cp n8n/*.json ai-business-stack-n8n-1:/tmp/
docker exec ai-business-stack-n8n-1 n8n import:workflow --input=/tmp/01-ig-comment-to-dm-paced-worker.json
docker exec ai-business-stack-n8n-1 n8n import:workflow --input=/tmp/02-ig-token-refresh-revenue-sync.json
```

Then set n8n env/credentials: `IG_ACCESS_TOKEN`, `SYNC_BEARER_TOKEN`, `REVENUE_BRIDGE_URL=<worker url>`,
`IG_MEDIA_IDS=<comma-separated active Reel/media ids for the sweep>`, and activate the two workflows.
Existing 4 active workflows are untouched (imports land inactive).

## 4. Meta/IG webhook subscription

Meta App → Webhooks: callback `https://revenue-bridge.<account>.workers.dev/webhooks/instagram`,
verify token = `IG_VERIFY_TOKEN`, subscribe to `comments` (Instagram object). Keywords:
`NOVA` → Nova 3.0 Starter Kit link, `STACK` → free blueprint link (override via `IG_KEYWORDS_JSON` /
`PRODUCT_LINK_NOVA` / `PRODUCT_LINK_STACK` in `wrangler.toml` `[vars]`).

## 5. Verify locally

```bash
npm test                    # unit tests (crypto, normalizers, keywords/tokens)
npm run db:migrate:local    # local D1
npm run test:integration    # boots wrangler dev --local (D1 only), exercises the 302 signed-redirect flow end-to-end
```
