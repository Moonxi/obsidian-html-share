import { posixBasename, posixJoin } from "./htmlHelpers";

const STATIC_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif",
  ".svg",
  ".ico",
  ".css",
  ".js",
  ".mjs",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".json",
  ".pdf",
  ".mp4",
  ".webm",
  ".mp3",
  ".wav",
]);

const FORBIDDEN_EXTENSIONS = new Set([".md", ".html", ".htm"]);

const ASSET_MIME_MAP: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

const IGNORED_SCHEME_PREFIXES = [
  "http://",
  "https://",
  "//",
  "data:",
  "blob:",
  "javascript:",
  "mailto:",
  "tel:",
  "obsidian:",
  "app:",
  "file:",
  "about:",
];

function posixExtnameLower(relPath: string): string {
  const base = posixBasename(relPath);
  const dotIdx = base.lastIndexOf(".");
  return dotIdx > 0 ? base.slice(dotIdx).toLowerCase() : "";
}

export function getAssetMimeType(relPath: string): string {
  const ext = posixExtnameLower(relPath);
  return ASSET_MIME_MAP[ext] ?? "application/octet-stream";
}

/**
 * Normalizes a raw candidate reference relative to baseDir (relative to HTML folder, default "").
 * Returns null if external, anchor-only, escaping HTML folder (`..`), hidden dot-segment,
 * or not in the allowed static asset extension whitelist.
 */
export function normalizeRelativeAssetRef(rawRef: string, baseRelDir = ""): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("/")) {
    return null;
  }
  if (trimmed.includes("\0") || trimmed.includes("\\")) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  for (const prefix of IGNORED_SCHEME_PREFIXES) {
    if (lower.startsWith(prefix)) {
      return null;
    }
  }
  // Reject any `<scheme>:` URI
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    return null;
  }

  // Strip query string and hash fragment
  const withoutHash = trimmed.split("#")[0] ?? "";
  const cleanPart = (withoutHash.split("?")[0] ?? "").trim();
  if (!cleanPart) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(cleanPart);
  } catch {
    return null;
  }

  if (
    !decoded ||
    decoded.includes("\0") ||
    decoded.includes("\\") ||
    decoded.startsWith("/") ||
    decoded.endsWith("/") ||
    decoded.includes(":")
  ) {
    return null;
  }

  const normalized = baseRelDir ? posixJoin(baseRelDir, decoded) : posixJoin(decoded);
  if (
    !normalized ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return null;
  }

  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === ".." || seg.startsWith(".")) {
      return null;
    }
  }

  const ext = posixExtnameLower(normalized);
  if (!ext || FORBIDDEN_EXTENSIONS.has(ext) || !STATIC_EXTENSIONS.has(ext)) {
    return null;
  }

  return normalized;
}

export function extractCssUrls(cssText: string, cssRelDir = ""): string[] {
  const results = new Set<string>();
  const withoutComments = cssText.replace(/\/\*[\s\S]*?\*\//g, "");

  // Match url("..."), url('...'), url(...) and @import "..."
  const urlRegex = /url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"'\s]+))\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = urlRegex.exec(withoutComments)) !== null) {
    const raw = match[1] ?? match[2] ?? match[3] ?? "";
    const normalized = normalizeRelativeAssetRef(raw, cssRelDir);
    if (normalized) {
      results.add(normalized);
    }
  }

  const importRegex = /@import\s+(?:"([^"]+)"|'([^']+)')/gi;
  while ((match = importRegex.exec(withoutComments)) !== null) {
    const raw = match[1] ?? match[2] ?? "";
    const normalized = normalizeRelativeAssetRef(raw, cssRelDir);
    if (normalized) {
      results.add(normalized);
    }
  }

  return Array.from(results).sort();
}

function parseSrcsetCandidates(srcset: string): string[] {
  const out: string[] = [];
  for (const entry of srcset.split(",")) {
    const firstToken = entry.trim().split(/\s+/)[0];
    if (firstToken) {
      out.push(firstToken);
    }
  }
  return out;
}

/**
 * Extracts all safe, normalized relative static asset paths referenced by an HTML document.
 * Covers <img src/srcset>, <script src>, <link href>, <source src/srcset>, <video src/poster>,
 * <audio src>, <object data>, <embed src>, <style> blocks, and inline style="...url(...)...".
 */
export function extractRelativeAssetsFromHtml(html: string): string[] {
  const found = new Set<string>();

  // 1. Strip HTML comments so commented-out tags are ignored
  const uncommented = html.replace(/<!--[\s\S]*?-->/g, "");

  // 2. Extract CSS urls from <style>...</style> blocks before stripping script/style/code content
  const styleBlockRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null;
  while ((match = styleBlockRegex.exec(uncommented)) !== null) {
    const cssBody = match[1] ?? "";
    for (const asset of extractCssUrls(cssBody, "")) {
      found.add(asset);
    }
  }

  // 3. Neutralize <script>...</script>, <style>...</style>, <pre>...</pre>, <code>...</code>, <textarea>...</textarea>
  //    inner text while preserving <script src="..."> opening tags!
  const neutralized = uncommented
    .replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, "$1</script>")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, "")
    .replace(/<pre\b[^>]*>[\s\S]*?<\/pre>/gi, "")
    .replace(/<code\b[^>]*>[\s\S]*?<\/code>/gi, "");

  // 4. Match target HTML tags and inspect relevant attributes
  const tagRegex = /<(img|script|link|source|video|audio|object|embed)\b([^>]*?)>/gi;
  const attrRegex = /\b(src|href|poster|data|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

  while ((match = tagRegex.exec(neutralized)) !== null) {
    const tagName = (match[1] ?? "").toLowerCase();
    const attrsChunk = match[2] ?? "";

    attrRegex.lastIndex = 0;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRegex.exec(attrsChunk)) !== null) {
      const attrName = (attrMatch[1] ?? "").toLowerCase();
      const rawValue = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "";

      if (tagName === "link" && attrName !== "href") {
        continue;
      }

      if (attrName === "srcset") {
        for (const candidate of parseSrcsetCandidates(rawValue)) {
          const normalized = normalizeRelativeAssetRef(candidate);
          if (normalized) {
            found.add(normalized);
          }
        }
      } else {
        const normalized = normalizeRelativeAssetRef(rawValue);
        if (normalized) {
          found.add(normalized);
        }
      }
    }
  }

  // 5. Inline style="..." attributes containing url(...)
  const inlineStyleRegex = /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  while ((match = inlineStyleRegex.exec(neutralized)) !== null) {
    const styleVal = match[1] ?? match[2] ?? "";
    if (styleVal.includes("url(")) {
      for (const asset of extractCssUrls(styleVal, "")) {
        found.add(asset);
      }
    }
  }

  return Array.from(found).sort();
}

export function extractHtmlTitle(html: string, fallbackName: string): string {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch?.[1]) {
    const cleaned = titleMatch[1]
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length > 0) {
      return decodeBasicEntities(cleaned);
    }
  }
  return fallbackName;
}

function decodeBasicEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ");
}
