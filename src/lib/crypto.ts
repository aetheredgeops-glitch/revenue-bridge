// Web Crypto helpers: HMAC-SHA256 verify/sign + time-limited download tokens.
const enc = new TextEncoder();

export function bytesToHex(bytes: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacHex(secret: string, data: string | ArrayBuffer): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToHex(await crypto.subtle.sign("HMAC", key, typeof data === "string" ? enc.encode(data) : data));
}

export async function sha256Hex(data: string): Promise<string> {
  return bytesToHex(await crypto.subtle.digest("SHA-256", enc.encode(data)));
}

/** Constant-time-ish equality for hex strings (length check first; no early exit on content). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyHmacHex(secret: string, data: string | ArrayBuffer, expectedHex: string): Promise<boolean> {
  if (!secret || !expectedHex) return false;
  const actual = await hmacHex(secret, data);
  return timingSafeEqual(actual, expectedHex.toLowerCase().replace(/^sha256=/, ""));
}

// ---- Signed download token: base64url(JSON payload) + "." + hex HMAC(payloadB64) ----
export interface DownloadPayload {
  oid: number; // orders.id
  slug: string;
  file: string; // deliverable zip filename (informational; handler resolves URL from the order's product_slug)
  exp: number; // epoch seconds
}

function b64urlEncode(s: string): string {
  const bytes = enc.encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s: string): string {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export async function signDownloadToken(payload: DownloadPayload, secret: string): Promise<string> {
  const body = b64urlEncode(JSON.stringify(payload));
  return `${body}.${await hmacHex(secret, body)}`;
}

export async function verifyDownloadToken(token: string, secret: string): Promise<DownloadPayload | null> {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!(await verifyHmacHex(secret, body, sig))) return null;
  try {
    const payload = JSON.parse(b64urlDecode(body)) as DownloadPayload;
    if (!payload || typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}
