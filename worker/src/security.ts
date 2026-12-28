import { sha256Hex } from "./auth";
import { isAllowedStaticAssetExtension } from "./mime";

const SHARE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const RESERVED_SHARE_IDS = new Set(["_auth", "_api", "_health", "robots.txt"]);

export const PUBLIC_OG_INJECT_MAX_BYTES = 2_097_152; // 2 MiB

export const DOCUMENT_CSP =
  "default-src 'self' data: blob:; " +
  "style-src 'self' 'unsafe-inline'; " +
  "script-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https:; " +
  "font-src 'self' data: https:; " +
  "media-src 'self' data: blob:; " +
  "connect-src 'self'; " +
  "frame-ancestors 'self';";

export const PASSWORD_PAGE_CSP =
  "default-src 'none'; " +
  "style-src 'unsafe-inline'; " +
  "img-src 'self' data:; " +
  "form-action 'self'; " +
  "base-uri 'none'; " +
  "frame-ancestors 'none';";

export function isValidShareId(shareId: string): boolean {
  if (!shareId || RESERVED_SHARE_IDS.has(shareId.toLowerCase())) {
    return false;
  }
  return SHARE_ID_PATTERN.test(shareId);
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function maskHtmlCommentsAndRawBlocks(rawHtml: string): string {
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
    );
}

/**
 * Gently injects `<meta property="og:title">` and `<meta property="og:type" content="article">`
 * into `<head>` for public (non-password-protected) HTML documents <= 2 MiB when `<head>` exists
 * and does not already define `property="og:title"`.
 * Leaves `htmlBytes` 100% untouched if `og:title` already exists, `<head>` is absent, or title is empty.
 */
export function injectPublicOpenGraphTags(
  htmlBytes: Uint8Array,
  rawTitle: string,
): Uint8Array {
  const cleanTitle = rawTitle.trim();
  if (
    !cleanTitle ||
    htmlBytes.byteLength === 0 ||
    htmlBytes.byteLength > PUBLIC_OG_INJECT_MAX_BYTES
  ) {
    return htmlBytes;
  }

  let html: string;
  try {
    html = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(htmlBytes);
  } catch {
    return htmlBytes;
  }

  const masked = maskHtmlCommentsAndRawBlocks(html);
  const headOpenMatch = /<head(?:\s[^>]*)?>/i.exec(masked);
  if (!headOpenMatch) {
    return htmlBytes;
  }

  const headInnerStart = headOpenMatch.index + headOpenMatch[0].length;
  const afterHeadOpen = masked.slice(headInnerStart);
  const headCloseRel = /<\/head\s*>/i.exec(afterHeadOpen);
  if (!headCloseRel) {
    return htmlBytes;
  }

  const headInnerEnd = headInnerStart + headCloseRel.index;
  const maskedHead = masked.slice(headInnerStart, headInnerEnd);
  const actualHead = html.slice(headInnerStart, headInnerEnd);

  const metaRegex = /<meta\b[^>]*>/gi;
  let hasOgTitle = false;
  let hasOgType = false;
  let match: RegExpExecArray | null;
  while ((match = metaRegex.exec(maskedHead)) !== null) {
    const tag = actualHead.slice(match.index, match.index + match[0].length);
    if (/\bproperty\s*=\s*(?:"og:title"|'og:title'|og:title)(?=[\s/>])/i.test(tag)) {
      hasOgTitle = true;
      break;
    }
    if (/\bproperty\s*=\s*(?:"og:type"|'og:type'|og:type)(?=[\s/>])/i.test(tag)) {
      hasOgType = true;
    }
  }

  if (hasOgTitle) {
    return htmlBytes;
  }

  const escapedTitle = escapeHtmlAttr(cleanTitle);
  const tagsToInject = hasOgType
    ? `<meta property="og:title" content="${escapedTitle}">`
    : `<meta property="og:title" content="${escapedTitle}"><meta property="og:type" content="article">`;

  const updatedHtml = `${html.slice(0, headInnerEnd)}${tagsToInject}${html.slice(headInnerEnd)}`;
  return new TextEncoder().encode(updatedHtml);
}

/**
 * Strictly validates and normalizes a relative static asset path.
 * Returns null if the path contains traversal, hidden segments, backslashes,
 * null bytes, absolute prefixes, or disallowed extensions.
 */
export function sanitizeAssetPath(rawInput: string): string | null {
  if (!rawInput || rawInput.length > 512) {
    return null;
  }
  if (rawInput.includes("\0") || rawInput.includes("\\")) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawInput);
  } catch {
    return null;
  }

  if (
    !decoded ||
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    decoded.startsWith("/") ||
    decoded.endsWith("/")
  ) {
    return null;
  }

  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return null;
    }
  }

  // Reject Windows drive or URI scheme prefixes like C:... or http:...
  if (decoded.includes(":")) {
    return null;
  }

  const segments = decoded.split("/");
  if (segments.length === 0) {
    return null;
  }

  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
      return null;
    }
  }

  const normalized = segments.join("/");
  if (!isAllowedStaticAssetExtension(normalized)) {
    return null;
  }

  return normalized;
}

export function applyBaseSecurityHeaders(headers: Headers, isHtmlDocument: boolean): void {
  headers.set("Cache-Control", "no-cache, must-revalidate");
  headers.set("Cloudflare-CDN-Cache-Control", "no-store");
  headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Frame-Options", "SAMEORIGIN");
  if (isHtmlDocument) {
    headers.set("Content-Security-Policy", DOCUMENT_CSP);
  }
}

export function buildNotFoundResponse(message = "Not Found"): Response {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  return new Response(message, { status: 404, headers });
}

export function buildAliasRedirectResponse(location: string): Response {
  const headers = new Headers({
    Location: location,
    "Cache-Control": "no-store",
    "Cloudflare-CDN-Cache-Control": "no-store",
    "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  return new Response(null, { status: 302, headers });
}

export async function derivePublicHtmlResponseEtag(
  rawEtag: string,
  rawTitle: string | null | undefined,
  eligibleForPublicOg: boolean,
): Promise<string> {
  if (!eligibleForPublicOg) {
    return rawEtag;
  }
  const cleanTitle = (rawTitle ?? "").trim();
  if (!cleanTitle) {
    return rawEtag;
  }
  return sha256Hex(new TextEncoder().encode(`${rawEtag}\0${cleanTitle}`));
}

export function matchesIfNoneMatch(ifNoneMatchHeader: string | null, etag: string): boolean {
  if (!ifNoneMatchHeader) {
    return false;
  }
  const trimmed = ifNoneMatchHeader.trim();
  if (trimmed === "*") {
    return true;
  }
  const quoted = `"${etag}"`;
  const weakQuoted = `W/"${etag}"`;
  const candidates = trimmed.split(",").map((part) => part.trim());
  return candidates.some((c) => c === quoted || c === weakQuoted || c === etag);
}

export function toRfc7231Date(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toUTCString();
  }
  return parsed.toUTCString();
}

export function resolveCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("Origin") ?? "";
  const allowedOrigin =
    origin === "app://obsidian.md" ||
    origin.startsWith("obsidian://") ||
    origin.startsWith("capacitor://")
      ? origin
      : "app://obsidian.md";

  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, HEAD, PUT, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers":
      "Authorization, Content-Type, X-Share-Title, X-Share-Content-Type, X-Share-Password-Action, X-Share-Password",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
