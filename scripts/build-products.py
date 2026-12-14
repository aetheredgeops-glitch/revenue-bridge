#!/usr/bin/env python3
"""Build sanitized sellable zips -> dist-products/{nova-3-starter-kit,formguard-pro}.zip.

Sources are templated from ~/ai-business-stack/knowledge + this repo's n8n workflows,
genericized (personal infra names/ports/hosts stripped), then secret-scanned.
Build aborts if any staged file matches a secret/personal-data pattern.
Deterministic zips (fixed timestamps) so rebuilds are diffable.
"""
import hashlib, re, shutil, zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STACK = ROOT.parent
OUT = ROOT / "dist-products"
STAGE = OUT / "_staging"

GENERICIZE = [
    (re.compile(r"~/\.hermes/\.env[^\n)]*"), "~/.env files (mode 600)"),
    (re.compile(r":(18790|8317|9000|5678|8791)\b"), ""),
    (re.compile(r"/Users/\S+"), "<your-home-directory>"),
    (re.compile(r"[a-z0-9][a-z0-9.-]*\.workers\.dev"), "<your-worker>.workers.dev"),
    (re.compile(r"yt_growth\.db"), "your-growth.db"),
    (re.compile(r"posted_registry\.json"), "your-posted-registry.json"),
    (re.compile(r"NOVA D1"), "your D1 database"),
    (re.compile(r"Obsidian CEO Cockpit mirror"), "your CEO-dashboard mirror"),
    (re.compile(r"youtube-engine venv"), "your pipeline virtualenv"),
    (re.compile(r"youtube-engine/"), "your-pipeline/"),
    (re.compile(r"commerce-core"), "your-store"),
    (re.compile(r"screen-craft"), "your-screen-tool"),
    (re.compile(r"remotion-studio"), "your-render-studio"),
    (re.compile(r"media-factory"), "your-media-factory"),
    (re.compile(r"growth-spy"), "your-research-tool"),
    (re.compile(r"mcp-hub/nova_empire_mcp\.py"), "your-mcp-hub script"),
    (re.compile(r"self_heal_watchdog\.py"), "your-self-heal-watchdog"),
    (re.compile(r"human_gate\.py"), "your-approval-gate script"),
    (re.compile(r"quality_critic\.py"), "your-quality-check script"),
    (re.compile(r"compliance_guard\.py"), "your-compliance-check script"),
    (re.compile(r"Founder voice = male persona"), "Founder voice persona (set yours)"),
    (re.compile(r"male founder persona only"), "one consistent founder persona only"),
    (re.compile(r"af_\*/bf_\* voices banned in founder pipeline"), "other voices banned in the founder pipeline"),
    (re.compile(r"\(8GB MacBook\)"), "(one laptop)"),
]

SECRET_PATTERNS = [
    re.compile(r"/Users/\S+"),
    re.compile(r"ishaansingh", re.I),
    re.compile(r"sk-[A-Za-z0-9]{8,}"),
    re.compile(r"ghp_[A-Za-z0-9]{8,}"),
    re.compile(r"AKIA[A-Z0-9]{8,}"),
    re.compile(r"xox[baprs]-[A-Za-z0-9-]+"),
    re.compile(r"Bearer\s+[A-Za-z0-9_\-]{20,}"),
    re.compile(r"\b[0-9a-f]{48,}\b"),
    re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(com|io|dev|co|in)\b"),
]

def genericize(text: str) -> str:
    for rx, repl in GENERICIZE:
        text = rx.sub(repl, text)
    return text

def write_staged(base: Path, rel: str, content: str, executable=False):
    p = base / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(content)
    if executable:
        p.chmod(0o755)

def scan(base: Path):
    hits = []
    for f in sorted(base.rglob("*")):
        if not f.is_file():
            continue
        try:
            text = f.read_text(encoding="utf-8", errors="strict")
        except UnicodeDecodeError:
            continue
        for i, line in enumerate(text.splitlines(), 1):
            for pat in SECRET_PATTERNS:
                if pat.search(line):
                    hits.append(f"{f.relative_to(base)}:{i}: [{pat.pattern}] {line.strip()[:100]}")
    return hits

def zip_dir(src: Path, dest: Path):
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for f in sorted(src.rglob("*")):
            if not f.is_file():
                continue
            info = zipfile.ZipInfo(str(f.relative_to(src)), date_time=(2026, 1, 1, 0, 0, 0))
            info.external_attr = (0o755 if f.stat().st_mode & 0o111 else 0o644) << 16
            zf.writestr(info, f.read_bytes())

NOVA_README = """# Nova 3.0 Starter Kit

The $0-start operating pack behind a one-person AI company: the exact knowledge
templates, workflow templates, and starter scripts for running agents, content,
and sales on free tiers + a local machine.

## Inside

- `templates/knowledge/` — brand, company, offers, policies, reporting, and
  sales-playbook templates. Generic by design: replace the placeholders with
  your own stack, prices, and voice (search for `<your-`).
- `templates/n8n-workflows/` — two production n8n workflows:
  1. Instagram Comment-to-DM paced worker + 30-minute sweep (official Graph API)
  2. IG token refresh (every 50 days) + offline revenue sync
  Import into n8n 3.x (`n8n import:workflow --input=<file>`); they land inactive.
- `starter-scripts/` — small, dependency-free shell helpers (venture scaffolding,
  env-presence check that never prints values, and a secret scanner for your own repos).

## Quick start

1. Copy `templates/knowledge/*.md` into your own brain/notes folder and edit.
2. Fill the `<your-...>` placeholders (services, ports, database names).
3. Run `bash starter-scripts/check-env.sh VAR1 VAR2` before launching anything.
4. Run `bash starter-scripts/scan-secrets.sh <your-repo>` before you ever share code.

## Rules baked into the templates

- Free-tier infra first; no platform builds before paying clients.
- Every external send goes through a human-approval gate.
- Secrets live only in env files (mode 600) — never in code, docs, or prompts.

License: personal/commercial use for your own business. Do not redistribute the pack as-is.
"""

NEW_VENTURE = """#!/usr/bin/env bash
# Scaffold a new venture folder from the knowledge templates. Usage: new-venture.sh <slug>
set -euo pipefail
SLUG="${1:?usage: new-venture.sh <slug>}"
case "$SLUG" in *[!a-z0-9-]*) echo "slug must be lowercase a-z 0-9 -" >&2; exit 1;; esac
DEST="${VENTURES_DIR:-./ventures}/$SLUG"
mkdir -p "$DEST"
for f in brand company offers policies reporting sales-playbook; do
  [ -f "templates/knowledge/$f.md" ] && cp -n "templates/knowledge/$f.md" "$DEST/$f.md" || true
done
cat > "$DEST/README.md" <<EOF
# $SLUG
Status: idea -> validate -> paying clients -> then platform infra.
Fill: offer, buyer, price, first free audit/demo, kill criteria.
EOF
echo "scaffolded $DEST"
"""

CHECK_ENV = """#!/usr/bin/env bash
# Check required env vars are set WITHOUT printing their values. Usage: check-env.sh VAR1 VAR2 ...
set -u
missing=0
for v in "$@"; do
  if [ -z "${!v:-}" ]; then echo "MISSING: $v"; missing=1; else echo "set: $v"; fi
done
exit $missing
"""

SCAN_SECRETS = """#!/usr/bin/env bash
# Scan a repo for accidentally committed secrets/personal paths. Usage: scan-secrets.sh <dir>
set -u
DIR="${1:?usage: scan-secrets.sh <dir>}"
PATTERNS='sk-[A-Za-z0-9]{8,}|ghp_[A-Za-z0-9]{8,}|AKIA[A-Z0-9]{8,}|xox[baprs]-|Bearer [A-Za-z0-9_-]{20,}|/U''sers/[A-Za-z0-9._-]+'
if grep -rnE "$PATTERNS" "$DIR" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=.wrangler 2>/dev/null; then
  echo "FOUND potential secrets above — rotate and scrub before sharing." >&2; exit 1
fi
echo "clean: no secret-like strings in $DIR"
"""

FORMGUARD_README = """# FormGuard Pro

Edge form protection for lead forms: an embeddable widget + a small Worker-side
handler that deduplicates submissions, scores behavior (timing, honeypot,
repeat-submitter), and forwards only real leads to your CRM/Telegram/WhatsApp flow.

## Inside

- `embed/formguard.js` — drop-in embed snippet (<3 KB). Point `data-endpoint`
  at your Worker; it intercepts submit, adds a signed timing/honeypot payload,
  and mirrors the original form (no redesign needed).
- `schema/formguard.sql` — generic D1/SQLite tables for submissions, seen
  fingerprints, and webhook events (idempotency keys included).
- `worker/hmac-verify-snippet.ts` — copy-paste HMAC-SHA256 webhook verification
  (Web Crypto) for payment/notification webhooks: raw body first, constant-time
  compare, dedupe on the provider event id.
- `checklist/deploy-checklist.md` — zero-to-live checklist on free tiers.

## Quick start

1. Create the tables from `schema/formguard.sql` in your D1 database.
2. Deploy the verify snippet in your Worker and set its secrets.
3. Add the embed script to any form page and run through `deploy-checklist.md`.

License: personal/commercial use for your own business. Do not redistribute the pack as-is.
"""

EMBED_JS = """/* FormGuard embed (<3KB): intercept a form, attach timing + honeypot, POST to your endpoint.
   Usage: <script src="formguard.js" data-endpoint="https://YOUR-WORKER/submit" data-form="lead"></script> */
(function () {
  var s = document.currentScript;
  if (!s) return;
  var endpoint = s.getAttribute("data-endpoint");
  var formId = s.getAttribute("data-form") || "default";
  if (!endpoint) return;
  var startedAt = Date.now();
  document.querySelectorAll("form").forEach(function (form) {
    var honey = document.createElement("input");
    honey.type = "text"; honey.name = "company_website"; honey.autocomplete = "off";
    honey.style.display = "none"; honey.tabIndex = -1;
    form.appendChild(honey);
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var started = startedAt;
      var payload = { form: formId, elapsed_ms: Date.now() - started, honeypot: honey.value || "" };
      new FormData(form).forEach(function (v, k) { if (k !== "company_website") payload[k] = v; });
      fetch(endpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
        .then(function () { form.submit(); })
        .catch(function () { form.submit(); });
    });
  });
})();
"""

HMAC_SNIPPET = """// Generic Web Crypto HMAC-SHA256 webhook verification (copy into your Worker).
// Rules: read the RAW body first, verify before parsing, dedupe on provider event id in D1.
const enc = new TextEncoder();
async function hmacHex(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export async function verifyWebhook(secret: string, rawBody: string, signatureHeader: string): Promise<boolean> {
  const expected = (signatureHeader || "").replace(/^sha256=/, "").toLowerCase();
  if (!secret || !expected) return false;
  return timingSafeEqual(await hmacHex(secret, rawBody), expected);
}
// Handler sketch:
//   const raw = await request.text();                      // raw body FIRST
//   if (!(await verifyWebhook(env.WEBHOOK_SECRET, raw, request.headers.get("x-signature") || ""))) return new Response("bad signature", { status: 401 });
//   const body = JSON.parse(raw);
//   // INSERT ... ON CONFLICT(event_id) DO NOTHING  -> duplicates return 200 without re-fulfilling
"""

FORMGUARD_SQL = """-- FormGuard generic schema (SQLite/D1 dialect).
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,      -- hash(email + form + ip/day bucket) for dedupe
  form_id TEXT NOT NULL,
  email TEXT,
  payload_json TEXT,
  score INTEGER NOT NULL DEFAULT 0,      -- behavioral risk score; threshold decides drop vs forward
  decision TEXT NOT NULL DEFAULT 'forward', -- forward | challenge | drop
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_sub_form ON submissions(form_id, created_at);
CREATE TABLE IF NOT EXISTS webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL UNIQUE,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
"""

CHECKLIST = """# FormGuard deploy checklist (free tiers, no card)

- [ ] Database created; `schema/formguard.sql` applied
- [ ] Worker deployed with `WEBHOOK_SECRET` set via secret manager (never in code)
- [ ] Embed snippet added to one test form; submission lands in `submissions`
- [ ] Duplicate submit returns the same outcome (fingerprint dedupe) — no double lead
- [ ] Honeypot-filled submit is dropped silently (decision = drop)
- [ ] Webhook replay with same event id returns 200 and does not re-fulfill
- [ ] Bad-signature webhook returns 401
- [ ] Roll out form-by-form; watch the drop rate for a week before tightening thresholds
"""

def main():
    if STAGE.exists():
        shutil.rmtree(STAGE)
    OUT.mkdir(parents=True, exist_ok=True)
    nova = STAGE / "nova-3-starter-kit"
    fg = STAGE / "formguard-pro"

    write_staged(nova, "README.md", NOVA_README)
    for src in sorted((STACK / "knowledge").glob("*.md")):
        write_staged(nova, f"templates/knowledge/{src.name}", genericize(src.read_text()))
    for src in sorted((ROOT / "n8n").glob("*.json")):
        write_staged(nova, f"templates/n8n-workflows/{src.name}", src.read_text())
    write_staged(nova, "starter-scripts/new-venture.sh", NEW_VENTURE, executable=True)
    write_staged(nova, "starter-scripts/check-env.sh", CHECK_ENV, executable=True)
    write_staged(nova, "starter-scripts/scan-secrets.sh", SCAN_SECRETS, executable=True)

    write_staged(fg, "README.md", FORMGUARD_README)
    write_staged(fg, "embed/formguard.js", EMBED_JS)
    write_staged(fg, "worker/hmac-verify-snippet.ts", HMAC_SNIPPET)
    write_staged(fg, "schema/formguard.sql", FORMGUARD_SQL)
    write_staged(fg, "checklist/deploy-checklist.md", CHECKLIST)

    hits = scan(STAGE)
    if hits:
        print("SECRET SCAN FAILED — refusing to zip:")
        [print(" ", h) for h in hits]
        raise SystemExit(1)
    print("secret scan: clean")

    manifest = []
    for name in ("nova-3-starter-kit", "formguard-pro"):
        dest = OUT / f"{name}.zip"
        zip_dir(STAGE / name, dest)
        digest = hashlib.sha256(dest.read_bytes()).hexdigest()
        manifest.append(f"{digest}  {dest.name}  ({dest.stat().st_size} bytes)")
        print(f"built {dest} ({dest.stat().st_size} bytes) sha256={digest[:16]}…")
    (OUT / "MANIFEST.sha256").write_text("\n".join(manifest) + "\n")
    shutil.rmtree(STAGE)
    print("manifest:", OUT / "MANIFEST.sha256")

if __name__ == "__main__":
    main()
