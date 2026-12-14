// product_slug -> deliverable zip filename (stored on the order row), and
// product_slug -> Worker secret holding that product's private download URL.
// Zero R2: after a valid signed token + D1 download-counter claim, /download/:token
// 302-redirects to the secret URL (see productUrlForSlug in env.ts).

/** slug -> secret env var name that holds its private download URL. */
export const PRODUCT_SECRET_KEYS: Record<string, "PRODUCT_URL_NOVA" | "PRODUCT_URL_STACK"> = {
  "nova-3-starter-kit": "PRODUCT_URL_NOVA",
  "formguard-pro": "PRODUCT_URL_STACK",
};

/** slug -> deliverable filename recorded at fulfillment time (display/logging only). */
export const PRODUCT_FILES: Record<string, string> = {
  "nova-3-starter-kit": "nova-3-starter-kit.zip",
  "formguard-pro": "formguard-pro.zip",
};

export function productFileForSlug(slug: string): string {
  const s = slugify(slug) || "nova-3-starter-kit";
  return PRODUCT_FILES[s] ?? `${s}.zip`;
}

export function slugify(input: string): string {
  return (input || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** Detect known SKUs inside free-text product names/descriptions (Gumroad/Playto often send display names). */
export function detectSlug(...texts: Array<string | undefined | null>): string {
  const blob = texts.filter(Boolean).join(" ").toLowerCase();
  if (blob.includes("formguard")) return "formguard-pro";
  if (blob.includes("nova")) return "nova-3-starter-kit";
  const first = texts.map((t) => slugify(t || "")).find(Boolean);
  return first || "nova-3-starter-kit";
}

export interface KeywordConfig {
  [keyword: string]: string; // KEYWORD -> public link
}

export function keywordConfig(env: Record<string, string | undefined>): KeywordConfig {
  const defaults: KeywordConfig = {
    NOVA: env.PRODUCT_LINK_NOVA || "https://your-domain.example/nova-3-starter-kit",
    STACK: env.PRODUCT_LINK_STACK || "https://your-domain.example/free-blueprint",
  };
  if (env.IG_KEYWORDS_JSON) {
    try {
      const parsed = JSON.parse(env.IG_KEYWORDS_JSON) as Record<string, string>;
      for (const [k, v] of Object.entries(parsed)) if (k && v) defaults[k.toUpperCase()] = v;
    } catch {
      /* keep defaults */
    }
  }
  return defaults;
}

/** Whole-word, case-insensitive keyword match. Returns the matched keyword or null. */
export function matchKeyword(text: string, cfg: KeywordConfig): string | null {
  const upper = ` ${(text || "").toUpperCase()} `;
  for (const kw of Object.keys(cfg)) {
    const needle = ` ${kw.toUpperCase()} `;
    if (upper.includes(needle) || upper.includes(` ${kw.toUpperCase()}.`) || upper.includes(` ${kw.toUpperCase()}!`)) return kw.toUpperCase();
  }
  return null;
}

export function replyTextFor(keyword: string, link: string): string {
  if (keyword === "NOVA") return `Here's the Nova 3.0 Starter Kit you asked for 👇\n${link}\nIt's a $0-start digital pack — download link is valid for 24h.`;
  if (keyword === "STACK") return `Here's the free blueprint 👇\n${link}`;
  return `Here's the link you asked for 👇\n${link}`;
}
