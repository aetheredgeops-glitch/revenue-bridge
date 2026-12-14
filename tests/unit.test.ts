import { describe, expect, it } from "vitest";
import { hmacHex, signDownloadToken, verifyDownloadToken, verifyHmacHex } from "../src/lib/crypto";
import { normalizeGlobalMor, normalizeRazorpay } from "../src/payments/normalize";
import { detectSlug, keywordConfig, matchKeyword, PRODUCT_SECRET_KEYS, productFileForSlug, slugify } from "../src/lib/products";
import { productUrlForSlug } from "../src/env";
import { extractComments } from "../src/instagram";

describe("crypto", () => {
  it("verifies HMAC-SHA256 and rejects tampering", async () => {
    const sig = await hmacHex("secret", "payload");
    expect(sig).toHaveLength(64);
    expect(await verifyHmacHex("secret", "payload", sig)).toBe(true);
    expect(await verifyHmacHex("secret", "payload", `sha256=${sig}`)).toBe(true);
    expect(await verifyHmacHex("secret", "tampered", sig)).toBe(false);
    expect(await verifyHmacHex("wrong", "payload", sig)).toBe(false);
  });

  it("round-trips download tokens and rejects expired/tampered ones", async () => {
    const now = Math.floor(Date.now() / 1000);
    const good = await signDownloadToken({ oid: 7, slug: "nova-3-starter-kit", file: "nova-3-starter-kit.zip", exp: now + 86400 }, "dl-secret");
    expect(await verifyDownloadToken(good, "dl-secret")).toMatchObject({ oid: 7 });
    expect(await verifyDownloadToken(good, "other-secret")).toBeNull();
    expect(await verifyDownloadToken(good + "x", "dl-secret")).toBeNull();
    const expired = await signDownloadToken({ oid: 7, slug: "s", file: "f", exp: now - 10 }, "dl-secret");
    expect(await verifyDownloadToken(expired, "dl-secret")).toBeNull();
  });
});

describe("razorpay normalizer", () => {
  const body = {
    event: "payment_link.paid",
    payload: {
      payment_link: { entity: { id: "plink_1", amount_paid: 49900, currency: "INR", notes: { product_slug: "nova-3-starter-kit" } } },
      payment: { entity: { id: "pay_1", email: "buyer@example.com", status: "captured" } },
    },
  };
  it("normalizes a payment_link.paid event (paise -> rupees)", () => {
    const o = normalizeRazorpay(body);
    expect(o).toMatchObject({ provider: "razorpay", buyerEmail: "buyer@example.com", productSlug: "nova-3-starter-kit", amount: 499, currency: "INR" });
    expect(o?.eventId).toContain("pay_1");
  });
  it("ignores non-paid events", () => {
    expect(normalizeRazorpay({ event: "payment_link.pending", payload: body.payload })).toBeNull();
  });
});

describe("global MoR normalizer", () => {
  it("normalizes Playto/Ruba-style JSON", () => {
    const o = normalizeGlobalMor({ event_id: "evt_9", buyer_email: "us@example.com", product_slug: "formguard-pro", amount: 49, currency: "USD" }, null);
    expect(o).toMatchObject({ provider: "global-mor", eventId: "global:evt_9", productSlug: "formguard-pro", amount: 49, currency: "USD" });
  });
  it("normalizes a Gumroad Ping (form-encoded)", () => {
    const form = new URLSearchParams({ sale_id: "gum123", email: "g@example.com", product_name: "Nova 3.0 Starter Kit", price: "499.00" });
    const o = normalizeGlobalMor(null, form);
    expect(o).toMatchObject({ eventId: "global:gum123", buyerEmail: "g@example.com", productSlug: "nova-3-starter-kit", currency: "USD" });
  });
});

describe("products + keywords", () => {
  it("maps known slugs to zip filenames + secret product URLs (zero R2)", () => {
    expect(productFileForSlug("nova-3-starter-kit")).toBe("nova-3-starter-kit.zip");
    expect(productFileForSlug("formguard-pro")).toBe("formguard-pro.zip");
    expect(productFileForSlug("Some Other Thing")).toBe("some-other-thing.zip");
    expect(PRODUCT_SECRET_KEYS["nova-3-starter-kit"]).toBe("PRODUCT_URL_NOVA");
    expect(PRODUCT_SECRET_KEYS["formguard-pro"]).toBe("PRODUCT_URL_STACK");
    const env = { PRODUCT_URL_NOVA: "https://private.example/nova.zip", PRODUCT_URL_STACK: "https://private.example/fg.zip" };
    expect(productUrlForSlug(env as any, "nova-3-starter-kit")).toBe("https://private.example/nova.zip");
    expect(productUrlForSlug(env as any, "formguard-pro")).toBe("https://private.example/fg.zip");
    expect(productUrlForSlug(env as any, "unknown-thing")).toBeNull();
    expect(productUrlForSlug({} as any, "nova-3-starter-kit")).toBeNull();
    expect(detectSlug("Buy FormGuard Pro now")).toBe("formguard-pro");
    expect(slugify("  Héllo World!! ")).toBe("h-llo-world");
  });
  it("matches NOVA/STACK keywords whole-word, case-insensitive", () => {
    const cfg = keywordConfig({});
    expect(matchKeyword("I want the NOVA kit please", cfg)).toBe("NOVA");
    expect(matchKeyword("send me the stack!", cfg)).toBe("STACK");
    expect(matchKeyword("supernova is cool", cfg)).toBeNull();
    expect(matchKeyword("nothing here", cfg)).toBeNull();
  });
});

describe("IG comment extraction", () => {
  it("extracts comments from Meta webhook entry.changes shape", () => {
    const body = { entry: [{ changes: [{ field: "comments", value: { id: "c1", text: "NOVA please", from: { id: "u1" }, media: { id: "m1" } } }] }] };
    expect(extractComments(body)).toEqual([{ commentId: "c1", igUserId: "u1", mediaId: "m1", text: "NOVA please" }]);
  });
});
