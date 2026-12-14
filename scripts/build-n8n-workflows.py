#!/usr/bin/env python3
"""Generate the 2 Revenue Bridge n8n workflows (n8n 3.5.6 node typeVersions, matching live exports)."""
import json, uuid
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "n8n"
OUT.mkdir(exist_ok=True)

def node(name, typ, pos, params, tv, **extra):
    d = {"name": name, "type": typ, "position": pos, "parameters": params, "typeVersion": tv, "id": uuid.uuid4().hex[:16]}
    d.update(extra)
    return d

def conn(*targets):
    return {"main": [[{"node": t, "type": "main", "index": 0} for t in targets]]}

GRAPH = "https://graph.facebook.com/v21.0"
BRIDGE = "={{ $env.REVENUE_BRIDGE_URL }}"
AUTH = "Bearer={{ $env.SYNC_BEARER_TOKEN }}"

wf1_nodes = [
    node("Webhook: IG DM Push", "n8n-nodes-base.webhook", [250, 300],
         {"path": "ig-dm-push", "httpMethod": "POST", "responseMode": "onReceived"}, 2),
    node("Code: Normalize Live Push", "n8n-nodes-base.code", [480, 300],
         {"jsCode": "// Worker live push: {type:'ig.comment.queued', item:<ig_dm_queue row>}\nconst b = $input.first().json;\nconst item = b.item || b;\nif (!item || !item.comment_id) return [];\nreturn [{ json: { id: item.id, comment_id: item.comment_id, ig_user_id: item.ig_user_id, keyword: item.keyword, reply_text: item.reply_text } }];"}, 2),
    node("Schedule: Every 30 Minutes", "n8n-nodes-base.scheduleTrigger", [250, 560],
         {"rule": {"interval": [{"field": "cronExpression", "expression": "*/30 * * * *"}]}}, 1.2),
    node("HTTP: Pull Pending DM Queue", "n8n-nodes-base.httpRequest", [480, 480],
         {"url": f"{BRIDGE}/ig/queue/pending?limit=100", "method": "GET",
          "sendHeaders": True, "headerParameters": {"parameters": [{"name": "Authorization", "value": AUTH}]},
          "options": {"timeout": 15000}}, 4.2),
    node("Code: Normalize Queue Items", "n8n-nodes-base.code", [700, 480],
         {"jsCode": "// Worker returns {pending, items:[...]}; flatten to one item per queued DM.\nconst b = $input.first().json;\nconst items = Array.isArray(b.items) ? b.items : [];\nreturn items.filter(i => i.comment_id).map(i => ({ json: { id: i.id, comment_id: i.comment_id, ig_user_id: i.ig_user_id, keyword: i.keyword, reply_text: i.reply_text } }));"}, 2),
    node("Code: Sweep List Active Media", "n8n-nodes-base.code", [480, 680],
         {"jsCode": "// 30-min missed-comment sweep: media ids come from n8n env IG_MEDIA_IDS (comma-separated Reel/Post ids).\nconst ids = ($env.IG_MEDIA_IDS || '').split(',').map(s => s.trim()).filter(Boolean);\nreturn ids.map(media_id => ({ json: { media_id } }));"}, 2),
    node("HTTP: IG Graph List Comments", "n8n-nodes-base.httpRequest", [700, 680],
         {"url": f"={GRAPH}/{{{{ $json.media_id }}}}/comments?fields=id,text,from,media&access_token={{{{ $env.IG_ACCESS_TOKEN }}}}&limit=100",
          "method": "GET", "options": {"timeout": 15000}}, 4.2),
    node("Code: Sweep Comments to Worker", "n8n-nodes-base.code", [920, 680],
         {"jsCode": "// Hand sweep results to the Worker sweep ingress; D1 comment_id UNIQUE dedups anything already queued.\nconst b = $input.first().json;\nconst data = Array.isArray(b.data) ? b.data : [];\nreturn [{ json: { comments: data.map(c => ({ comment_id: c.id, text: c.text || '', ig_user_id: c.from?.id || null, media_id: c.media?.id || null })) } }];"}, 2),
    node("HTTP: POST Swept Comments", "n8n-nodes-base.httpRequest", [1140, 680],
         {"url": f"{BRIDGE}/ig/sweep", "method": "POST",
          "sendHeaders": True, "headerParameters": {"parameters": [{"name": "Authorization", "value": AUTH}]},
          "sendBody": True, "contentType": "json", "body": "={{ JSON.stringify($json) }}",
          "options": {"timeout": 15000}}, 4.2),
    node("Code: Build Private Reply Requests", "n8n-nodes-base.code", [1140, 380],
         {"jsCode": "// Pacing: Worker caps queueing at <=500/hour (Meta cap 750/hr). Never add a human_agent tag:\n// Private Replies are 1 automated reply per comment within 7 days, sent via recipient.comment_id.\nconst CAP = 500;\nreturn $input.all().slice(0, CAP).map(item => ({ json: {\n  queue_id: item.json.id, comment_id: item.json.comment_id, ig_user_id: item.json.ig_user_id,\n  keyword: item.json.keyword, message_text: item.json.reply_text,\n} }));"}, 2),
    node("HTTP: IG Private Reply", "n8n-nodes-base.httpRequest", [1360, 380],
         {"url": f"={GRAPH}/{{{{ $json.ig_user_id }}}}/messages?access_token={{{{ $env.IG_ACCESS_TOKEN }}}}",
          "method": "POST", "sendBody": True, "contentType": "json",
          "body": "={{ JSON.stringify({ recipient: { comment_id: $json.comment_id }, message: { text: $json.message_text } }) }}",
          "options": {"timeout": 20000}}, 4.2, onError="continueRegularOutput"),
    node("Code: Build Ack", "n8n-nodes-base.code", [1580, 380],
         {"jsCode": "// Graph success returns {recipient_id, message_id}; errors arrive with Continue-on-Error output.\nconst src = $('Code: Build Private Reply Requests');\nreturn $input.all().map((item, i) => {\n  const orig = src.all()[item.pairedItem?.item ?? i]?.json || {};\n  const ok = Boolean($input.first().json?.message_id) || Boolean(item.json?.message_id);\n  return { json: { queue_id: orig.queue_id, status: ok ? 'sent' : 'failed', message_id: item.json?.message_id || null, error: ok ? null : (item.json?.error?.message || 'no message_id in Graph response') } };\n});"}, 2),
    node("HTTP: Ack DM Queue Row", "n8n-nodes-base.httpRequest", [1800, 380],
         {"url": f"{BRIDGE}/ig/queue/{{{{ $json.queue_id }}}}/ack", "method": "POST",
          "sendHeaders": True, "headerParameters": {"parameters": [{"name": "Authorization", "value": AUTH}]},
          "sendBody": True, "contentType": "json", "body": "={{ JSON.stringify({ status: $json.status }) }}",
          "options": {"timeout": 15000}}, 4.2, onError="continueRegularOutput"),
]

wf1_conn = {
    "Webhook: IG DM Push": conn("Code: Normalize Live Push"),
    "Code: Normalize Live Push": conn("Code: Build Private Reply Requests"),
    "Schedule: Every 30 Minutes": conn("HTTP: Pull Pending DM Queue", "Code: Sweep List Active Media"),
    "HTTP: Pull Pending DM Queue": conn("Code: Normalize Queue Items"),
    "Code: Normalize Queue Items": conn("Code: Build Private Reply Requests"),
    "Code: Sweep List Active Media": conn("HTTP: IG Graph List Comments"),
    "HTTP: IG Graph List Comments": conn("Code: Sweep Comments to Worker"),
    "Code: Sweep Comments to Worker": conn("HTTP: POST Swept Comments"),
    "Code: Build Private Reply Requests": conn("HTTP: IG Private Reply"),
    "HTTP: IG Private Reply": conn("Code: Build Ack"),
    "Code: Build Ack": conn("HTTP: Ack DM Queue Row"),
}
wf1 = {"name": "IG Comment-to-DM Paced Worker & 30m Sweep", "nodes": wf1_nodes, "connections": wf1_conn, "active": False}

wf2_nodes = [
    node("Schedule: Every 50 Days (Token)", "n8n-nodes-base.scheduleTrigger", [250, 300],
         {"rule": {"interval": [{"field": "days", "daysInterval": 50}]}}, 1.2),
    node("Code: Token Preflight", "n8n-nodes-base.code", [480, 300],
         {"jsCode": "if (!$env.IG_ACCESS_TOKEN) return [{ json: { skipped: true, reason: 'IG_ACCESS_TOKEN env not set in n8n' } }];\nreturn [{ json: { present: true } }];"}, 2),
    node("HTTP: Refresh Long-Lived Token", "n8n-nodes-base.httpRequest", [700, 300],
         {"url": f"={GRAPH}/oauth/access_token?grant_type=fb_exchange_token&client_id={{{{ $env.IG_APP_ID }}}}&client_secret={{{{ $env.IG_APP_SECRET }}}}&fb_exchange_token={{{{ $env.IG_ACCESS_TOKEN }}}}",
          "method": "GET", "options": {"timeout": 20000}}, 4.2, onError="continueRegularOutput"),
    node("Code: Surface Refreshed Token", "n8n-nodes-base.code", [920, 300],
         {"jsCode": "// Long-lived IG tokens last 60 days; refreshing at day ~50 keeps the chain alive.\nconst b = $input.first().json;\nconst tok = b.access_token || '';\nlet stored = false;\ntry { const sd = $workflow.staticData; sd.igAccessTokenRefreshedAt = new Date().toISOString(); sd.igAccessTokenExpiresInSec = b.expires_in || null; stored = true; } catch {}\n// NOTE: rotate the refreshed token into the n8n IG_ACCESS_TOKEN env/credential (masked preview only is logged).\nreturn [{ json: { refreshed: Boolean(tok), token_preview: tok ? tok.slice(0, 6) + '…' + tok.slice(-4) : null, expires_in_days: b.expires_in ? Math.round(b.expires_in / 86400) : null, static_data_saved: stored, action: tok ? 'Update n8n env IG_ACCESS_TOKEN with the refreshed token from the Graph response field shown in Executions output (check credential store), then confirm.' : (b.error?.message || 'refresh failed') } }];"}, 2),
    node("Schedule: Daily (Revenue Sync)", "n8n-nodes-base.scheduleTrigger", [250, 560],
         {"rule": {"interval": [{"field": "cronExpression", "expression": "30 8 * * *"}]}}, 1.2),
    node("HTTP: Pull Unsynced Orders", "n8n-nodes-base.httpRequest", [480, 560],
         {"url": f"{BRIDGE}/sync/pending?limit=100", "method": "GET",
          "sendHeaders": True, "headerParameters": {"parameters": [{"name": "Authorization", "value": AUTH}]},
          "options": {"timeout": 15000}}, 4.2),
    node("Code: Normalize Orders", "n8n-nodes-base.code", [700, 560],
         {"jsCode": "const b = $input.first().json;\nconst orders = Array.isArray(b.orders) ? b.orders : [];\nreturn orders.map(o => ({ json: { id: o.id, provider: o.provider, event_id: o.event_id, buyer_email: o.buyer_email, product_slug: o.product_slug, amount: o.amount, currency: o.currency, status: o.status, product_file: o.product_file, created_at: o.created_at } }));"}, 2),
    node("Code: Write Local CRM/Sales Log", "n8n-nodes-base.code", [920, 560],
         {"jsCode": "// Local CRM/log sink: keep the order row and mark it for Worker ack next.\nreturn $input.all().map(item => ({ json: { ...item.json, crm_logged_at: new Date().toISOString(), source: 'revenue-bridge-sync' } }));"}, 2),
    node("HTTP: Telegram Sales Log", "n8n-nodes-base.httpRequest", [1140, 560],
         {"url": "=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/sendMessage", "method": "POST",
          "sendBody": True, "contentType": "json",
          "body": "={{ JSON.stringify({ chat_id: $env.TELEGRAM_CHAT_ID, text: '💰 Revenue Bridge sync: order #' + $json.id + ' ' + $json.product_slug + ' · ' + $json.amount + ' ' + $json.currency + ' · ' + ($json.buyer_email || 'no email') }) }}",
          "options": {"timeout": 15000}}, 4.2, onError="continueRegularOutput"),
    node("HTTP: Ack Order Synced", "n8n-nodes-base.httpRequest", [1360, 560],
         {"url": f"{BRIDGE}/sync/orders/{{{{ $json.id }}}}/ack", "method": "POST",
          "sendHeaders": True, "headerParameters": {"parameters": [{"name": "Authorization", "value": AUTH}]},
          "options": {"timeout": 15000}}, 4.2, onError="continueRegularOutput"),
]
# Telegram log node drops fields on success path; ack reads $json.id from... fix by ordering ack after CRM log via paired source
wf2_conn = {
    "Schedule: Every 50 Days (Token)": conn("Code: Token Preflight"),
    "Code: Token Preflight": conn("HTTP: Refresh Long-Lived Token"),
    "HTTP: Refresh Long-Lived Token": conn("Code: Surface Refreshed Token"),
    "Schedule: Daily (Revenue Sync)": conn("HTTP: Pull Unsynced Orders"),
    "HTTP: Pull Unsynced Orders": conn("Code: Normalize Orders"),
    "Code: Normalize Orders": conn("Code: Write Local CRM/Sales Log"),
    "Code: Write Local CRM/Sales Log": conn("HTTP: Telegram Sales Log"),
    "Code: Surface Refreshed Token": conn(),
}
# Ack directly after CRM log (Telegram is a side branch off the log code node) -> $json.id preserved
wf2_conn["Code: Write Local CRM/Sales Log"] = conn("HTTP: Telegram Sales Log", "HTTP: Ack Order Synced")

wf2 = {"name": "IG 60-Day Token Refresh & Revenue Sync", "nodes": wf2_nodes, "connections": wf2_conn, "active": False}

for name, wf in [("01-ig-comment-to-dm-paced-worker.json", wf1), ("02-ig-token-refresh-revenue-sync.json", wf2)]:
    (OUT / name).write_text(json.dumps(wf, indent=2))
    print("wrote", OUT / name, "| nodes:", len(wf["nodes"]))
