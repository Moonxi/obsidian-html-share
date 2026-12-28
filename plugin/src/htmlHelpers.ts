/**
 * Pure cross-platform HTML, Web Crypto, passphrase, and POSIX path helpers.
 * Zero `node:*`, Electron, or Obsidian runtime dependencies so Desktop, Mobile (iOS/Android),
 * and unit tests share identical deterministic behavior.
 */

const SHARE_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const RESERVED_SHARE_IDS = new Set(["_auth", "_api", "_health", "robots.txt"]);

/**
 * 64 unambiguous, easy-to-read lowercase English words (power-of-two length for zero modulo bias).
 */
const PASSPHRASE_WORDS: readonly string[] = [
  "amber",
  "anchor",
  "apple",
  "atlas",
  "aurora",
  "autumn",
  "bamboo",
  "beacon",
  "birch",
  "breeze",
  "bridge",
  "canyon",
  "cedar",
  "cherry",
  "clover",
  "cobalt",
  "comet",
  "coral",
  "cosmos",
  "crystal",
  "cypress",
  "dawn",
  "delta",
  "dune",
  "ember",
  "falcon",
  "fern",
  "fjord",
  "flint",
  "forest",
  "frost",
  "garden",
  "glacier",
  "grove",
  "harbor",
  "hazel",
  "horizon",
  "island",
  "jasper",
  "lagoon",
  "lantern",
  "laurel",
  "lemon",
  "linden",
  "lotus",
  "lunar",
  "maple",
  "meadow",
  "meteor",
  "nebula",
  "olive",
  "orchid",
  "pebble",
  "pine",
  "quartz",
  "river",
  "saffron",
  "silver",
  "SOLAR".toLowerCase(),
  "spruce",
  "summit",
  "velvet",
  "willow",
  "zephyr",
];

function randomIntUnbiased(maxExclusive: number): number {
  if (maxExclusive <= 1) {
    return 0;
  }
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    const val = buf[0] ?? 0;
    if (val < limit) {
      return val % maxExclusive;
    }
  }
}

/**
 * Generates a high-entropy, human-friendly passphrase using Web Crypto `crypto.getRandomValues`
 * (for example `amber-cedar-42-river`).
 */
export function generateReadablePassphrase(wordCount = 3): string {
  const safeCount = Math.max(2, Math.min(8, Math.floor(wordCount)));
  const picked: string[] = [];
  for (let i = 0; i < safeCount; i++) {
    let candidate = PASSPHRASE_WORDS[randomIntUnbiased(PASSPHRASE_WORDS.length)] ?? "amber";
    if (picked.length > 0 && picked[picked.length - 1] === candidate) {
      candidate =
        PASSPHRASE_WORDS[
          (PASSPHRASE_WORDS.indexOf(candidate) + 1 + randomIntUnbiased(PASSPHRASE_WORDS.length - 1)) %
            PASSPHRASE_WORDS.length
        ] ?? "cedar";
    }
    picked.push(candidate);
  }
  const digits = String(10 + randomIntUnbiased(90));
  return [...picked.slice(0, -1), digits, picked[picked.length - 1]!].join("-");
}

/**
 * Computes lowercase hex SHA-256 digest using standard Web Crypto (`crypto.subtle.digest`).
 */
export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const exact = new Uint8Array(bytes.byteLength);
  exact.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", exact.buffer);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i++) {
    hex += (view[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function normalizePosixParts(rawPath: string): { isAbsolute: boolean; parts: string[] } {
  const slashPath = rawPath.replace(/\\/g, "/");
  const isAbsolute = slashPath.startsWith("/");
  const parts: string[] = [];

  for (const seg of slashPath.split("/")) {
    if (!seg || seg === ".") {
      continue;
    }
    if (seg === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") {
        parts.pop();
      } else if (!isAbsolute) {
        parts.push("..");
      }
    } else {
      parts.push(seg);
    }
  }

  return { isAbsolute, parts };
}

/**
 * Pure string POSIX `path.posix.join` equivalent across Windows, macOS, iOS, and Android.
 */
export function posixJoin(...parts: string[]): string {
  const nonEmpty = parts.filter((p) => p.length > 0);
  if (nonEmpty.length === 0) {
    return ".";
  }
  const joined = nonEmpty.join("/");
  const { isAbsolute, parts: normalized } = normalizePosixParts(joined);
  if (normalized.length === 0) {
    return isAbsolute ? "/" : ".";
  }
  return `${isAbsolute ? "/" : ""}${normalized.join("/")}`;
}

/**
 * Pure string POSIX `path.posix.dirname` equivalent.
 */
export function posixDirname(p: string): string {
  if (!p) {
    return ".";
  }
  const slash = p.replace(/\\/g, "/");
  const trimmed = slash.length > 1 ? slash.replace(/\/+$/, "") : slash;
  if (!trimmed) {
    return ".";
  }
  if (trimmed === "/") {
    return "/";
  }
  const idx = trimmed.lastIndexOf("/");
  if (idx === -1) {
    return ".";
  }
  if (idx === 0) {
    return "/";
  }
  return trimmed.slice(0, idx);
}

/**
 * Pure string POSIX `path.posix.basename` equivalent.
 */
export function posixBasename(p: string, ext?: string): string {
  if (!p) {
    return "";
  }
  const slash = p.replace(/\\/g, "/");
  const trimmed = slash.length > 1 ? slash.replace(/\/+$/, "") : slash;
  if (!trimmed || trimmed === "/") {
    return "";
  }
  const idx = trimmed.lastIndexOf("/");
  const base = idx === -1 ? trimmed : trimmed.slice(idx + 1);
  if (ext && ext.length > 0 && base.endsWith(ext)) {
    return base.slice(0, base.length - ext.length);
  }
  return base;
}

/**
 * Pure string POSIX `path.posix.relative` equivalent.
 */
export function posixRelative(fromDir: string, toPath: string): string {
  const fromNorm = normalizePosixParts(fromDir);
  const toNorm = normalizePosixParts(toPath);

  if (fromNorm.isAbsolute !== toNorm.isAbsolute) {
    return posixJoin(toPath);
  }

  const fromParts = fromNorm.parts;
  const toParts = toNorm.parts;

  let common = 0;
  const maxCommon = Math.min(fromParts.length, toParts.length);
  while (common < maxCommon && fromParts[common] === toParts[common]) {
    common++;
  }

  const upCount = fromParts.length - common;
  const relParts: string[] = [];
  for (let i = 0; i < upCount; i++) {
    relParts.push("..");
  }
  for (let i = common; i < toParts.length; i++) {
    relParts.push(toParts[i]!);
  }

  return relParts.join("/");
}

export function isValidShareIdFormat(shareId: string): boolean {
  const trimmed = shareId.trim();
  if (!trimmed || RESERVED_SHARE_IDS.has(trimmed.toLowerCase())) {
    return false;
  }
  return SHARE_ID_REGEX.test(trimmed);
}

/**
 * Extracts a clean `shareId` from either a raw ID (`guide-v1`, `AbCdEfGhIjKlMnOp`)
 * or a full `/s/<shareId>/` share path.
 */
export function parseShareIdInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return "";
  }
  const match = /\/s\/([^/?#]+)/.exec(trimmed);
  if (match?.[1]) {
    try {
      return decodeURIComponent(match[1]).trim();
    } catch {
      return match[1].trim();
    }
  }
  return trimmed;
}

export function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function unescapeHtmlAttr(value: string): string {
  return value
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/**
 * Masks HTML comments and non-head raw text/code containers with equal-length spaces
 * so regex matches preserve exact 1:1 character indices with `rawHtml`.
 */
function maskNonMarkupRegions(rawHtml: string): string {
  return rawHtml
    .replace(/<!--[\s\S]*?-->/g, (m) => " ".repeat(m.length))
    .replace(
      /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi,
      (_m, open: string, body: string, close: string) =>
        `${open}${" ".repeat(body.length)}${close}`,
    )
    .replace(
      /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
      (_m, open: string, body: string, close: string) =>
        `${open}${" ".repeat(body.length)}${close}`,
    )
    .replace(
      /(<textarea\b[^>]*>)([\s\S]*?)(<\/textarea>)/gi,
      (_m, open: string, body: string, close: string) =>
        `${open}${" ".repeat(body.length)}${close}`,
    )
    .replace(
      /(<pre\b[^>]*>)([\s\S]*?)(<\/pre>)/gi,
      (_m, open: string, body: string, close: string) =>
        `${open}${" ".repeat(body.length)}${close}`,
    )
    .replace(
      /(<code\b[^>]*>)([\s\S]*?)(<\/code>)/gi,
      (_m, open: string, body: string, close: string) =>
        `${open}${" ".repeat(body.length)}${close}`,
    );
}

function parseTagAttributes(tagHtml: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const inner = tagHtml.replace(/^<[a-zA-Z0-9:-]+/, "").replace(/\/?>$/, "");
  const attrRegex =
    /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(inner)) !== null) {
    const attrName = (match[1] ?? "").toLowerCase();
    if (!attrName) {
      continue;
    }
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs.set(attrName, unescapeHtmlAttr(rawVal));
  }
  return attrs;
}

interface MatchedMetaSpan {
  start: number;
  end: number;
  content: string;
}

function findShareIdMetaSpans(rawHtml: string, masked: string): MatchedMetaSpan[] {
  const spans: MatchedMetaSpan[] = [];
  const metaRegex = /<meta\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(masked)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const actualTag = rawHtml.slice(start, end);
    const attrs = parseTagAttributes(actualTag);
    if ((attrs.get("name") ?? "").trim().toLowerCase() === "moonxi-share-id") {
      spans.push({
        start,
        end,
        content: (attrs.get("content") ?? "").trim(),
      });
    }
  }
  return spans;
}

/**
 * Extracts `<meta name="moonxi-share-id" content="...">` from HTML, ignoring HTML comments
 * and code blocks, supporting arbitrary attribute order, single/double quotes, and case variations.
 * Returns `null` if absent or invalid `shareId`.
 */
export function extractEmbeddedShareId(rawHtml: string): string | null {
  if (!rawHtml) {
    return null;
  }
  const masked = maskNonMarkupRegions(rawHtml);
  const spans = findShareIdMetaSpans(rawHtml, masked);
  for (const span of spans) {
    if (isValidShareIdFormat(span.content)) {
      return span.content;
    }
  }
  return null;
}

/**
 * Embeds or updates `<meta name="moonxi-share-id" content="...">` cleanly inside an HTML document:
 * - Idempotent: if already present with the exact same `shareId`, returns `rawHtml` untouched.
 * - Updates in place if an older `moonxi-share-id` meta tag exists.
 * - Inserts right after `<meta charset=...>` or `<head...>`, falling back safely if `<head>` is absent.
 */
export function embedShareIdIntoHtml(rawHtml: string, shareId: string): string {
  const cleanId = shareId.trim();
  if (!isValidShareIdFormat(cleanId)) {
    throw new Error(`Invalid shareId format: ${shareId}`);
  }

  const canonicalMeta = `<meta name="moonxi-share-id" content="${escapeHtmlAttr(cleanId)}">`;
  const masked = maskNonMarkupRegions(rawHtml);
  const existingSpans = findShareIdMetaSpans(rawHtml, masked);

  if (existingSpans.length > 0) {
    const first = existingSpans[0]!;
    if (existingSpans.length === 1 && first.content === cleanId) {
      return rawHtml;
    }
    let out = rawHtml;
    for (let i = existingSpans.length - 1; i >= 1; i--) {
      const dup = existingSpans[i]!;
      out = `${out.slice(0, dup.start)}${out.slice(dup.end)}`;
    }
    out = `${out.slice(0, first.start)}${canonicalMeta}${out.slice(first.end)}`;
    return out;
  }

  // 1. Prefer inserting immediately after `<meta charset=...>`
  const metaRegex = /<meta\b[^>]*>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(masked)) !== null) {
    const start = metaMatch.index;
    const end = start + metaMatch[0].length;
    const attrs = parseTagAttributes(rawHtml.slice(start, end));
    if (attrs.has("charset")) {
      const afterSlice = rawHtml.slice(end);
      const trailingNl = /^[ \t]*(\r?\n)/.exec(afterSlice);
      if (trailingNl) {
        const eol = trailingNl[1] ?? "\n";
        const prevNl = rawHtml.lastIndexOf("\n", start - 1);
        const linePrefix = rawHtml.slice(prevNl + 1, start);
        const indent = /^[ \t]*$/.test(linePrefix) ? linePrefix : "";
        return `${rawHtml.slice(0, end)}${eol}${indent}${canonicalMeta}${rawHtml.slice(end)}`;
      }
      return `${rawHtml.slice(0, end)}${canonicalMeta}${rawHtml.slice(end)}`;
    }
  }

  // 2. Otherwise insert right after `<head...>` opening tag
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(masked);
  if (headMatch) {
    const end = headMatch.index + headMatch[0].length;
    const afterSlice = rawHtml.slice(end);
    const nextLineMatch = /^[ \t]*(\r?\n)([ \t]*)/.exec(afterSlice);
    if (nextLineMatch) {
      const eol = nextLineMatch[1] ?? "\n";
      const nextIndent = nextLineMatch[2] ?? "";
      return `${rawHtml.slice(0, end)}${eol}${nextIndent}${canonicalMeta}${rawHtml.slice(end)}`;
    }
    return `${rawHtml.slice(0, end)}${canonicalMeta}${rawHtml.slice(end)}`;
  }

  // 3. Fallback: wrap `<head>...</head>` after `<html...>`
  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(masked);
  if (htmlMatch) {
    const end = htmlMatch.index + htmlMatch[0].length;
    const afterSlice = rawHtml.slice(end);
    const trailingNl = /^[ \t]*(\r?\n)/.exec(afterSlice);
    if (trailingNl) {
      const eol = trailingNl[1] ?? "\n";
      return `${rawHtml.slice(0, end)}${eol}<head>${eol}${canonicalMeta}${eol}</head>${rawHtml.slice(end)}`;
    }
    return `${rawHtml.slice(0, end)}<head>${canonicalMeta}</head>${rawHtml.slice(end)}`;
  }

  // 4. Fragment fallback
  return `${canonicalMeta}\n${rawHtml}`;
}

/**
 * Removes `<meta name="moonxi-share-id" ...>` when the user explicitly revokes a share.
 * Cleanly strips the whole line if the tag occupies its own line so no blank line residue remains.
 */
export function removeEmbeddedShareIdFromHtml(rawHtml: string): string {
  if (!rawHtml) {
    return rawHtml;
  }
  const masked = maskNonMarkupRegions(rawHtml);
  const spans = findShareIdMetaSpans(rawHtml, masked);
  if (spans.length === 0) {
    return rawHtml;
  }

  let out = rawHtml;
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i]!;
    const prevLf = out.lastIndexOf("\n", span.start - 1);
    const lineStart = prevLf + 1;
    const beforeOnLine = out.slice(lineStart, span.start);
    const afterSlice = out.slice(span.end);

    if (/^[ \t]*$/.test(beforeOnLine)) {
      const trailingBreak = /^[ \t]*\r?\n/.exec(afterSlice);
      if (trailingBreak) {
        out = `${out.slice(0, lineStart)}${out.slice(span.end + trailingBreak[0].length)}`;
        continue;
      }
      if (/^[ \t]*$/.test(afterSlice) && prevLf >= 0) {
        const breakStart = prevLf > 0 && out[prevLf - 1] === "\r" ? prevLf - 1 : prevLf;
        out = out.slice(0, breakStart);
        continue;
      }
    }

    out = `${out.slice(0, span.start)}${out.slice(span.end)}`;
  }

  return out;
}

/**
 * Derives the directory-level base URL (always ending with `/`) from an Obsidian
 * `vault.getResourcePath(file)` URL, stripping any `?query` or `#hash` suffix
 * and removing the trailing filename segment.
 */
export function deriveDirectoryBaseHref(resourceUrl: string): string {
  const trimmed = resourceUrl.trim();
  if (!trimmed) {
    return "";
  }

  const withoutHash = trimmed.split("#")[0] ?? "";
  const cleanUrl = (withoutHash.split("?")[0] ?? "").trim();
  if (!cleanUrl) {
    return "";
  }

  const schemeIdx = cleanUrl.indexOf("://");
  const authorityStart = schemeIdx >= 0 ? schemeIdx + 3 : 0;
  const lastSlash = cleanUrl.lastIndexOf("/");

  if (lastSlash < authorityStart) {
    return `${cleanUrl}/`;
  }

  return cleanUrl.slice(0, lastSlash + 1);
}

/**
 * Injects `<base href="...">` into an HTML document so relative CSS/JS/image/font
 * assets resolve against the Vault directory when rendered via same-origin `iframe.srcdoc`.
 */
export function injectBaseHrefIntoHtml(rawHtml: string, baseHref: string): string {
  const trimmedBase = baseHref.trim();
  if (!trimmedBase) {
    return rawHtml;
  }

  const masked = maskNonMarkupRegions(rawHtml);

  if (/<base\b/i.test(masked)) {
    return rawHtml;
  }

  const baseTag = `<base href="${escapeHtmlAttr(trimmedBase)}">`;

  const headMatch = /<head(?:\s[^>]*)?>/i.exec(masked);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${rawHtml.slice(0, insertAt)}${baseTag}${rawHtml.slice(insertAt)}`;
  }

  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(masked);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${rawHtml.slice(0, insertAt)}<head>${baseTag}</head>${rawHtml.slice(insertAt)}`;
  }

  return `${baseTag}\n${rawHtml}`;
}
