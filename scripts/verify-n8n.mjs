// Verify the live n8n instance: original 4 workflows still active + 2 Revenue Bridge workflows present (inactive ok).
// Usage: npm run verify:n8n   (requires the ai-business-stack n8n container running)
import { execFileSync } from "node:child_process";

const container = process.env.N8N_CONTAINER || "ai-business-stack-n8n-1";
const out = execFileSync("docker", ["exec", container, "n8n", "export:workflow", "--all", "--output=/tmp/rb_verify.json"], { encoding: "utf8" });
const raw = execFileSync("docker", ["exec", container, "cat", "/tmp/rb_verify.json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const workflows = JSON.parse(raw);
const byName = new Map(workflows.map((w) => [w.name, w]));
const originals = ["Instagram Reel Pipeline", "B2B Lead to Demo to SaaS", "Daily Content Pipeline Trigger", "YouTube Publish Pipeline"];
const expectedNew = ["IG Comment-to-DM Paced Worker & 30m Sweep", "IG 60-Day Token Refresh & Revenue Sync"];
let fail = 0;
for (const name of originals) {
  const w = byName.get(name);
  const ok = Boolean(w && w.active);
  console.log(`${ok ? "PASS" : "FAIL"}  original still active: ${name}`);
  if (!ok) fail++;
}
for (const name of expectedNew) {
  const w = byName.get(name);
  const ok = Boolean(w);
  console.log(`${ok ? "PASS" : "FAIL"}  revenue-bridge workflow present: ${name} (active=${w?.active ?? "n/a"})`);
  if (!ok) fail++;
}
console.log(fail === 0 ? "\nn8n VERIFY OK" : `\n${out}\n${fail} CHECK(S) FAILED`);
process.exit(fail === 0 ? 0 : 1);
